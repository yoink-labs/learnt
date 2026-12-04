import Foundation

// Learner-facing text rules shared with web (shared/src/chat.ts, web/src/api.ts, web/src/resume.ts).

struct TurnNotice: Equatable {
    enum Tone { case stopped, interrupted, failed }
    var tone: Tone
    var title: String
    var detail: String?
    var recovery: RecoveryAction?
}

private func recoveryHint(_ action: RecoveryAction) -> String? {
    switch action {
    case .retry: "Try again."
    case .choose_model: "This model can't answer right now (for example, a usage limit). Retry later, or start learnt with another model."
    case .sign_in: "The provider needs you to sign in again on the Mac, then retry."
    case .install: "The tutor runtime isn't installed on the Mac. Install it, then retry."
    case .wait_for_turn: "Another reply is still finishing. Try again in a moment."
    case .none: nil
    }
}

/// What an interrupted or failed turn shows under the learner's (always kept) message.
func turnNotice(_ turn: Turn) -> TurnNotice {
    if turn.status == .failed {
        let recovery = turn.error?.recovery ?? (turn.error?.recoverable == false ? RecoveryAction.none : .retry)
        let message = turn.error?.message.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return TurnNotice(
            tone: .failed,
            title: message.isEmpty ? "The tutor couldn't reply." : "The tutor couldn't reply: \(message)",
            detail: recoveryHint(recovery),
            recovery: recovery
        )
    }
    if turn.reason == "cancelled" {
        return TurnNotice(tone: .stopped, title: "You stopped this reply.", detail: "The partial reply was discarded.", recovery: .retry)
    }
    if turn.reason == "host_restart" {
        return TurnNotice(tone: .interrupted, title: "Interrupted: learnt restarted before the tutor finished.", detail: nil, recovery: .retry)
    }
    return TurnNotice(tone: .interrupted, title: "Interrupted before the tutor finished.", detail: nil, recovery: .retry)
}

func tutorLabel(demo: Bool, readiness: Readiness?) -> String {
    if demo { return "Demo tutor" }
    return readiness?.model?.label ?? readiness?.provider ?? "Tutor"
}

private func shorten(_ text: String, max: Int) -> String {
    if text.count <= max { return text }
    let cut = String(text.prefix(max - 1))
    if let space = cut.lastIndex(of: " "), cut.distance(from: cut.startIndex, to: space) > Int(Double(max) * 0.6) {
        return String(cut[..<space]) + "…"
    }
    return cut + "…"
}

private func collapseWhitespace(_ s: String) -> String {
    s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

func titleFromQuestion(_ question: String, max: Int = 80) -> String {
    let first = question.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""
    let line = collapseWhitespace(first)
    if line.isEmpty { return "Untitled lesson" }
    return shorten(line, max: max)
}

func snippet(_ text: String, max: Int = 160) -> String { shorten(collapseWhitespace(text), max: max) }

func relativeTime(_ iso: String, now: Date = Date()) -> String {
    guard let date = parseISODate(iso) else { return "" }
    let s = max(0, Int((now.timeIntervalSince(date)).rounded()))
    if s < 45 { return "just now" }
    let m = Int((Double(s) / 60).rounded())
    if m < 60 { return "\(m) min ago" }
    let h = Int((Double(m) / 60).rounded())
    if h < 24 { return "\(h) h ago" }
    let d = Int((Double(h) / 24).rounded())
    return d == 1 ? "yesterday" : "\(d) days ago"
}

func parseISODate(_ iso: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: iso) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: iso)
}

struct ContinueCard: Equatable {
    var lessonId: String
    var title: String
    var asked: String?
    var answer: String?
    var note: String?
    var draft: String?
    var lastActivityAt: String?
}

func continueCard(_ p: ContinuePreview) -> ContinueCard? {
    guard let lesson = p.lesson else { return nil }
    let note: String? = switch p.lastTurnStatus {
    case .interrupted: "The last reply was cut off — Retry is waiting."
    case .failed: "The last reply failed — Retry is waiting."
    case .streaming: "The tutor is replying."
    default: nil
    }
    return ContinueCard(
        lessonId: lesson.id,
        title: lesson.title,
        asked: p.lastLearner.map { snippet($0.text, max: 140) },
        answer: p.lastTutor.map { snippet($0.text, max: 220) },
        note: note,
        draft: p.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : snippet(p.draft, max: 120),
        lastActivityAt: p.lastActivityAt
    )
}
