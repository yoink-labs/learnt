import SwiftUI

/// The classroom chat (S04/S05/S26): committed messages, the streaming preview replaced by the committed reply,
/// Stop, interrupted and failed notices with Retry, and the draft and reading position restored per client.
struct ClassroomView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    let lessonId: String
    @State private var model: ClassroomModel?

    var body: some View {
        Group {
            if let model {
                ClassroomContent(model: model)
            } else {
                ProgressView()
            }
        }
        .task {
            guard model == nil, let api = app.api else { return }
            let m = ClassroomModel(lessonId: lessonId, api: api, clientId: app.clientId)
            model = m
            await m.open()
        }
        .onDisappear {
            guard let model else { return }
            Task {
                await model.close()
                app.lessonClosed()
            }
        }
        .onChange(of: model?.feed.signedOut ?? false) { _, out in if out { app.revoked() } }
        .task(id: "\(model?.feed.state?.sequence ?? -1) \(model?.feed.snapshotGeneration ?? -1)") {
            if let model { await model.questions.sync(model.feed) }
        }
        .onChange(of: scenePhase) { _, phase in
            guard let model else { return }
            if phase == .background { Task { await model.keeper.flush() } }
            if phase == .active, model.feed.connection != .live { model.feed.reconnectNow() }
        }
    }
}

/// Chat and Canvas: full-width views behind a switch on a phone, side by side when there is room (S26 mockup).
private struct ClassroomContent: View {
    @Environment(AppModel.self) private var app
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Bindable var model: ClassroomModel
    @SceneStorage("classroom.pane") private var pane = Pane.chat

    enum Pane: String, CaseIterable { case chat = "Chat", canvas = "Canvas" }

    var body: some View {
        Group {
            if sizeClass == .regular {
                HStack(spacing: 0) {
                    chat.frame(width: 380)
                    Divider()
                    canvasPane
                }
            } else {
                VStack(spacing: 0) {
                    Picker("View", selection: $pane) {
                        ForEach(Pane.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal).padding(.bottom, 6)
                    .accessibilityIdentifier("pane-picker")
                    switch pane {
                    case .chat: chat
                    case .canvas: canvasPane
                    }
                }
            }
        }
        .sheet(item: Bindable(model.questions).reopened) { a in AttemptCanvasSheet(model: model.questions, attempt: a) }
        .navigationTitle(model.state?.title ?? "Lesson")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(model.state?.title ?? "Lesson").font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(tutorLabel(demo: app.demo, readiness: app.tutor?.readiness)).font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// The canvas, with the pending diagram question docked under it (S26 mockup).
    private var canvasPane: some View {
        CanvasView(model: model.canvas)
            .safeAreaInset(edge: .bottom) {
                if let q = model.questions.current, q.question.isDiagram, q.isOpen || !q.attempts.isEmpty {
                    QuestionCardView(model: model.questions, state: q, compact: true)
                        .padding(.horizontal).padding(.bottom, 6)
                }
            }
    }

    private var chat: some View {
        VStack(spacing: 0) {
            if let q = model.questions.current {
                QuestionCardView(model: model.questions, state: q, onMarkOnCanvas: q.question.isDiagram ? {
                    pane = .canvas
                    model.canvas.marking = true
                } : nil)
                .padding(.horizontal).padding(.top, 4)
            }
            if model.feed.connection == .reconnecting {
                Label("Reconnecting to learnt… your draft is kept.", systemImage: "arrow.triangle.2.circlepath")
                    .font(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(6).background(.bar)
                    .accessibilityIdentifier("reconnecting")
            }
            if let error = model.feed.error {
                ContentUnavailableView("Can't open this lesson", systemImage: "exclamationmark.triangle", description: Text(error))
            } else if let state = model.state {
                Transcript(model: model, state: state)
            } else {
                ProgressView().frame(maxHeight: .infinity)
            }
            Composer(model: model)
        }
    }
}

private struct Transcript: View {
    @Bindable var model: ClassroomModel
    let state: LessonState
    @State private var topId: String?
    @State private var atEnd = true

    var body: some View {
        let items = state.timeline
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(items) { item in
                        TimelineRow(item: item, model: model, retryable: state.retryableTurn)
                            .id(item.id)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .scrollTargetLayout()
                .padding()
            }
            .scrollPosition(id: $topId, anchor: .top)
            .defaultScrollAnchor(.bottom)
            .onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 40
            } action: { _, end in
                atEnd = end
                save()
            }
            .onChange(of: topId) { _, _ in save() }
            .onChange(of: items.last) { _, _ in
                // Follow the conversation while the learner is at the end.
                if atEnd, model.restoreAnchor == nil { proxy.scrollTo("end", anchor: .bottom) }
            }
            .task(id: model.readingLoaded) {
                guard model.readingLoaded, let anchor = model.restoreAnchor else { return }
                try? await Task.sleep(for: .milliseconds(50))
                if !anchor.atEnd, let id = anchor.messageId, state.messages.contains(where: { $0.id == id }) {
                    proxy.scrollTo("m:\(id)", anchor: .top)
                } else {
                    proxy.scrollTo("end", anchor: .bottom)
                }
                try? await Task.sleep(for: .milliseconds(300))
                model.anchorRestored()
            }
        }
    }

    private func save() {
        if atEnd {
            model.readingMoved(to: TranscriptAnchor(messageId: nil, offset: 0, atEnd: true))
        } else if let topId, topId.hasPrefix("m:") {
            model.readingMoved(to: TranscriptAnchor(messageId: String(topId.dropFirst(2)), offset: 0, atEnd: false))
        }
    }
}

private struct TimelineRow: View {
    let item: LessonState.TimelineItem
    let model: ClassroomModel
    let retryable: Turn?

    var body: some View {
        switch item {
        case .message(let m):
            MessageBubble(author: m.author, text: m.text, provisional: false)
                .accessibilityIdentifier(m.author == .tutor ? "tutor-message" : "learner-message")
        case .provisional(_, let text):
            MessageBubble(author: .tutor, text: text.isEmpty ? "…" : text, provisional: true)
                .accessibilityIdentifier("tutor-provisional")
        case .status(let turn):
            NoticeView(notice: turnNotice(turn), canRetry: retryable?.id == turn.id) {
                Task { await model.retry(turn) }
            }
        }
    }
}

struct MessageBubble: View {
    let author: MessageAuthor
    let text: String
    let provisional: Bool

    var body: some View {
        HStack {
            if author == .learner { Spacer(minLength: 40) }
            VStack(alignment: .leading, spacing: 4) {
                if author == .tutor {
                    Text(provisional ? "Tutor · replying…" : "Tutor").font(.caption).foregroundStyle(.secondary)
                }
                MathText(text)
                    .textSelection(.enabled)
                    .foregroundStyle(provisional ? .secondary : .primary)
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(author == .learner ? Color(.secondarySystemBackground) : .clear, in: .rect(cornerRadius: 14))
            if author == .tutor { Spacer(minLength: 0) }
        }
    }
}

private struct NoticeView: View {
    let notice: TurnNotice
    let canRetry: Bool
    var retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(notice.title, systemImage: notice.tone == .failed ? "exclamationmark.triangle" : "pause.circle")
                .font(.subheadline)
                .foregroundStyle(notice.tone == .failed ? .red : .secondary)
            if let detail = notice.detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
            if canRetry, notice.recovery != RecoveryAction.none {
                Button("Retry", action: retry).buttonStyle(.bordered).accessibilityIdentifier("retry-turn")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.tertiarySystemBackground), in: .rect(cornerRadius: 10))
        .accessibilityIdentifier("turn-notice")
    }
}

private struct Composer: View {
    @Bindable var model: ClassroomModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let error = model.commandError {
                Text(error).font(.caption).foregroundStyle(.red).accessibilityIdentifier("command-error")
            } else if model.streaming {
                Text("Tutor is replying. Keep writing; Stop to send sooner.").font(.caption).foregroundStyle(.secondary)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Reply to the tutor…", text: $model.draft, axis: .vertical)
                    .lineLimit(1...6)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 18))
                    .accessibilityIdentifier("composer")
                    .mathKeyboardRow(text: $model.draft, delimiters: true)
                if model.streaming {
                    Button { Task { await model.stop() } } label: {
                        Image(systemName: "stop.circle.fill").font(.title)
                    }
                    .accessibilityLabel("Stop")
                    .accessibilityIdentifier("stop")
                } else {
                    Button { Task { await model.send() } } label: {
                        Image(systemName: model.sending ? "ellipsis.circle.fill" : "arrow.up.circle.fill").font(.title)
                    }
                    .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.sending)
                    .accessibilityLabel("Send")
                    .accessibilityIdentifier("send")
                }
            }
        }
        .padding(.horizontal).padding(.vertical, 8)
        .background(.bar)
    }
}

/// Inline Markdown (bold, italics, code, links) as the tutor writes it; plain text when it doesn't parse.
func markdownText(_ text: String) -> AttributedString {
    (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
}
