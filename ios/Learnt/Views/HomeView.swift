import SwiftUI

/// Home (S05): the curiosity prompt first, then Continue for the most recent lesson, then every lesson.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var path: [String] = []
    @State private var lessons: [Lesson]?
    @State private var resume: ContinueCard?
    @State private var loadError: String?
    @State private var showSettings = false

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    CuriosityPrompt { lessonId in path.append(lessonId) }
                } header: {
                    Text("What are you curious about?")
                        .font(.title2.weight(.semibold))
                        .foregroundStyle(.primary)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                } footer: {
                    Text(model.tutorText).accessibilityIdentifier("home-tutor")
                }

                if let resume {
                    Section("Continue") { ContinueCardView(card: resume, demo: model.demo) { path.append(resume.lessonId) } }
                }

                if let lessons, !lessons.isEmpty {
                    Section("Lessons") {
                        ForEach(lessons) { lesson in
                            NavigationLink(value: lesson.id) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(lesson.title).lineLimit(2)
                                    Text(relativeTime(lesson.updatedAt)).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .accessibilityIdentifier("lesson-\(lesson.id)")
                        }
                    }
                } else if lessons != nil {
                    Section { Text("No lessons yet. Ask a question to start one.").foregroundStyle(.secondary) }
                }
                if let loadError {
                    Section { Text(loadError).foregroundStyle(.red) }
                }
            }
            .navigationTitle("learnt")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                }
            }
            .refreshable { await load() }
            .navigationDestination(for: String.self) { lessonId in
                ClassroomView(lessonId: lessonId)
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
        }
        .task(id: "\(path.isEmpty) \(model.homeRefresh)") { if path.isEmpty { await load() } }
    }

    private func load() async {
        guard let api = model.api else { return }
        do {
            lessons = try await api.lessons()
            loadError = nil
        } catch let e as HostError where e.status == 401 {
            model.revoked()
        } catch {
            loadError = errorText(error)
        }
        if let preview = try? await api.continuePreview(client: model.clientId) { resume = continueCard(preview) }
    }
}

/// The question box. A question typed here survives a closed app (it has no lesson yet, so it stays on the phone).
struct CuriosityPrompt: View {
    @Environment(AppModel.self) private var model
    var onStart: (String) -> Void

    @AppStorage("learnt.draft.home") private var question = ""
    @State private var ids = (lesson: newCommandId(), message: newCommandId())
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Ask a question, paste a passage, or enter a topic to start a lesson…", text: $question, axis: .vertical)
                .lineLimit(2...6)
                .accessibilityLabel("Your question")
                .accessibilityIdentifier("home-question")
                .onChange(of: question) { _, _ in ids = (newCommandId(), newCommandId()) }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button(busy ? "Starting…" : "Start lesson") { Task { await start() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                    .accessibilityIdentifier("home-start")
            }
        }
        .padding(.vertical, 4)
    }

    /// Stable IDs per attempt, so a retried start never creates two lessons or two messages.
    private func start() async {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let api = model.api, !text.isEmpty, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let created = try await api.createLesson(title: titleFromQuestion(text), commandId: ids.lesson)
            _ = try await api.command(lessonId: created.lessonId, .sendMessage(.init(commandId: ids.message, text: text)))
            if question.trimmingCharacters(in: .whitespacesAndNewlines) == text { question = "" }
            ids = (newCommandId(), newCommandId())
            onStart(created.lessonId)
        } catch {
            self.error = "\(errorText(error)) Your question is still here — try again."
        }
    }
}

struct ContinueCardView: View {
    let card: ContinueCard
    let demo: Bool
    var onContinue: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text([demo ? "Demo lesson" : "Curiosity lesson", card.lastActivityAt.map { "Last activity \(relativeTime($0))" }]
                .compactMap { $0 }.joined(separator: " · "))
                .font(.caption).foregroundStyle(.secondary)
            Text(card.title).font(.headline)
            if let asked = card.asked {
                (Text("You asked ").fontWeight(.semibold) + Text("“\(asked)”")).font(.subheadline)
                if let answer = card.answer {
                    (Text("Tutor ").fontWeight(.semibold) + Text(answer)).font(.subheadline).foregroundStyle(.secondary).lineLimit(4)
                }
            }
            HStack {
                if let draft = card.draft {
                    Label("Unsent draft: “\(draft)”", systemImage: "circle.fill")
                        .labelStyle(DotLabel()).font(.caption).foregroundStyle(.secondary)
                        .accessibilityIdentifier("continue-draft")
                } else if let note = card.note {
                    Text(note).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Continue", action: onContinue)
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("continue-button")
            }
        }
        .padding(.vertical, 4)
    }
}

private struct DotLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) {
            Circle().fill(Color.accentColor).frame(width: 6, height: 6)
            configuration.title
        }
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Paired Mac") {
                    LabeledContent("Mac", value: model.paired?.hostName ?? "—")
                    LabeledContent("Address", value: model.paired?.baseURL.absoluteString ?? "—")
                    LabeledContent("Fingerprint") {
                        Text(model.paired?.fingerprint ?? "—").font(.system(.footnote, design: .monospaced))
                    }
                    LabeledContent("Tutor", value: model.tutorText.replacingOccurrences(of: "Tutor: ", with: ""))
                }
                Section {
                    Button("Unpair this phone", role: .destructive) {
                        dismiss()
                        model.unpair(message: "Unpaired. To remove this phone from the Mac's list too, revoke it under Devices on the Mac.")
                    }
                } footer: {
                    Text("Revoking this phone on the Mac also signs it out here.")
                }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
