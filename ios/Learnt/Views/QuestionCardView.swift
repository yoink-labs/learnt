import SwiftUI

/// The pending question card (S10/S11), answerable from Chat; Canvas shows a compact dock with Check my answer.
struct QuestionCardView: View {
    @Bindable var model: QuestionsModel
    let state: QuestionState
    var compact = false
    var onMarkOnCanvas: (() -> Void)?
    @State private var expanded = true

    private var q: Question { state.question }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(q.target == nil ? "Question" : "Fresh exercise", systemImage: "questionmark.bubble")
                    .font(.caption.weight(.semibold)).foregroundStyle(Color.tutorInk)
                Spacer()
                Text(state.status.status.label)
                    .font(.caption2.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 2)
                    .background(statusColor.opacity(0.15), in: .capsule).foregroundStyle(statusColor)
                    .accessibilityIdentifier("question-status")
                if !compact {
                    Button { withAnimation { expanded.toggle() } } label: { Image(systemName: expanded ? "chevron.up" : "chevron.down") }
                        .accessibilityLabel(expanded ? "Collapse question" : "Expand question")
                }
            }
            RichText(q.prompt)
                .font(compact ? .subheadline : .body)
                .lineLimit(compact ? 3 : nil)
                .fixedSize(horizontal: false, vertical: !compact)
                .accessibilityIdentifier("question-prompt")
            if let step = q.target?.step { Text("Practises: \(step)").font(.caption).foregroundStyle(.secondary) }

            if expanded || compact {
                if q.isDiagram { diagramControls } else { numericControls }
                if !compact { assistance }
                if let error = model.error { Text(error).font(.caption).foregroundStyle(.red).accessibilityIdentifier("question-error") }
                if let last = state.attempts.last { AttemptRow(attempt: last, latest: true) { model.reopened = last } }
                if model.hasNext, model.answeredId == q.id {
                    Button("Next question", systemImage: "arrow.right") { model.answeredId = nil }
                        .buttonStyle(.bordered).controlSize(.small)
                        .accessibilityIdentifier("next-question")
                }
                if !compact, state.attempts.count > 1 {
                    DisclosureGroup("Earlier attempts (\(state.attempts.count - 1))") {
                        ForEach(state.attempts.dropLast().reversed()) { a in AttemptRow(attempt: a, latest: false) { model.reopened = a } }
                    }
                    .font(.caption)
                    .accessibilityIdentifier("attempt-history")
                }
            }
        }
        .padding(12)
        .background(Color.tutorBadge.opacity(0.6), in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.tutorInk.opacity(0.25)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("question-card")
    }

    private var statusColor: Color {
        switch state.status.status {
        case .independent: .green
        case .with_help: .tutorInk
        case .difficulty: .orange
        case .unknown: .secondary
        }
    }

    @ViewBuilder private var diagramControls: some View {
        let marks = model.canvas.committedMarks.count
        HStack {
            if let onMarkOnCanvas, !compact {
                Button("Mark on the canvas", systemImage: "scope", action: onMarkOnCanvas).buttonStyle(.bordered)
            } else {
                Toggle(isOn: Bindable(model.canvas).marking) { Label("Mark", systemImage: "scope") }
                    .toggleStyle(.button).buttonStyle(.bordered)
                    .accessibilityIdentifier("mark-tool")
            }
            Text(marks == 1 ? "1 mark" : "\(marks) marks").font(.caption).foregroundStyle(.secondary)
            Spacer()
            checkButton
        }
        .controlSize(.small)
    }

    @ViewBuilder private var numericControls: some View {
        HStack {
            TextField("Your answer", text: Binding(get: { model.answers[q.id] ?? "" }, set: { model.answers[q.id] = $0 }))
                .textFieldStyle(.roundedBorder)
                .keyboardType(.numbersAndPunctuation)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .mathKeyboardRow(text: Binding(get: { model.answers[q.id] ?? "" }, set: { model.answers[q.id] = $0 }))
                .accessibilityIdentifier("numeric-answer")
            if let unit = q.criteria.unit { Text(unit).foregroundStyle(.secondary) }
            checkButton
        }
        .controlSize(.small)
    }

    private var checkButton: some View {
        Button(model.busy?.hasPrefix("submit:") == true ? "Checking…" : "Check my answer") { Task { await model.check(q) } }
            .buttonStyle(.borderedProminent)
            .disabled(model.busy != nil || !state.isOpen)
            .accessibilityIdentifier("check-answer")
    }

    @ViewBuilder private var assistance: some View {
        ForEach(state.hintsSeen) { h in
            Label { RichText(h.text ?? "") } icon: { Text("Hint \(h.level ?? 0)").font(.caption2.weight(.bold)) }
                .font(.callout).foregroundStyle(.secondary)
        }
        if let reveal = state.reveal {
            Label { RichText(reveal.text ?? "") } icon: { Image(systemName: "eye") }.font(.callout)
                .accessibilityIdentifier("revealed-answer")
        }
        if state.evidence.contains(where: { $0.kind == "skip" }) {
            Text("Skipped. You can come back to it.").font(.caption).foregroundStyle(.secondary)
        }
        if state.isOpen {
            HStack {
                Button("Hint") { Task { await model.hint(q) } }
                    .disabled(model.busy != nil || state.hintsSeen.count >= q.hintCount)
                    .accessibilityIdentifier("question-hint")
                Button("Show answer") { Task { await model.reveal(q) } }
                    .disabled(model.busy != nil || state.reveal != nil)
                    .accessibilityIdentifier("question-reveal")
                Button("Skip") { Task { await model.skip(q) } }
                    .disabled(model.busy != nil)
                    .accessibilityIdentifier("question-skip")
            }
            .buttonStyle(.bordered).controlSize(.small)
        }
    }
}

private struct AttemptRow: View {
    let attempt: Attempt
    let latest: Bool
    var onOpen: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: attempt.result.correct ? "checkmark.circle.fill" : attempt.result.status == "partial" ? "circle.lefthalf.filled" : "xmark.circle")
                .foregroundStyle(attempt.result.correct ? .green : .orange)
            VStack(alignment: .leading, spacing: 2) {
                Text("Attempt \(attempt.number)\(attempt.revisionOf == nil ? "" : " · revision")\(attempt.answer.map { " · “\($0)”" } ?? "") · \(relativeTime(attempt.submittedAt))")
                    .font(.caption.weight(.semibold))
                Text(attempt.result.feedback).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if attempt.answer == nil {
                Button("View", action: onOpen).font(.caption).accessibilityIdentifier("attempt-view-\(attempt.number)")
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(latest ? "attempt-latest" : "attempt-\(attempt.number)")
    }
}

/// A submitted attempt's canvas version, read-only: exactly the objects and revisions it was graded on.
struct AttemptCanvasSheet: View {
    let model: QuestionsModel
    let attempt: Attempt
    @State private var objects: [CanvasObject]?
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let objects {
                    GeometryReader { geo in
                        let placed = CanvasGeometry.layout(objects.filter { !$0.deleted })
                        let viewport = CanvasGeometry.contentBounds(placed).map { ViewportMath.fit($0, screen: geo.size) } ?? .default
                        let graded = Dictionary(zip(attempt.selected.map(\.objectId), attempt.result.marks ?? []).map { ($0, $1) }, uniquingKeysWith: { a, _ in a })
                        Canvas { ctx, _ in CanvasPainter(placed: placed, viewport: viewport, graded: graded).draw(&ctx) }
                            .accessibilityLabel("Canvas as submitted in attempt \(attempt.number): \(objects.count) objects, \(attempt.selected.count) marks")
                            .accessibilityIdentifier("attempt-canvas")
                    }
                } else if let error {
                    ContentUnavailableView("Can't load this version", systemImage: "exclamationmark.triangle", description: Text(error))
                } else {
                    ProgressView()
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Read-only: the canvas as it was when you submitted.").font(.footnote.weight(.semibold))
                    Text(attempt.result.feedback).font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding().background(.bar)
            }
            .navigationTitle("Attempt \(attempt.number)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .task {
            do { objects = try await model.canvasAt(attempt) } catch { self.error = errorText(error) }
        }
    }
}

/// Text with inline Markdown; replaced by math-aware rendering where math is supported.
struct RichText: View {
    let source: String
    init(_ source: String) { self.source = source }
    var body: some View { MathText(source) }
}
