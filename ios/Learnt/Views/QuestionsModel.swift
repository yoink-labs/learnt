import Foundation
import Observation

/// The lesson's questions (S10/S11): loaded from GET …/questions and refreshed when a question, attempt or evidence
/// event arrives. Learner actions go through retry-safe intents: Hint, Show answer, Skip and Check my answer.
@MainActor
@Observable
final class QuestionsModel {
    let lessonId: String
    let api: HostAPI
    let canvas: CanvasModel

    private(set) var questions: [QuestionState] = []
    private(set) var busy: String?
    var error: String?
    /// The numeric answer being typed, per question.
    var answers: [String: String] = [:]

    @ObservationIgnored private var seenEvents = -1
    @ObservationIgnored private var generation = -1
    @ObservationIgnored let intents = Intents()

    init(lessonId: String, api: HostAPI, canvas: CanvasModel) {
        self.lessonId = lessonId
        self.api = api
        self.canvas = canvas
    }

    /// A submitted attempt reopened read-only.
    var reopened: Attempt?

    /// The question just answered stays on the card (with its result) until the learner moves on.
    var answeredId: String?

    /// The question the card shows: the one just answered, else the first open one (a tutor's steps are asked in
    /// order), else the latest.
    var current: QuestionState? {
        if let answeredId, let q = questions.first(where: { $0.id == answeredId }) { return q }
        return questions.first { $0.isOpen } ?? questions.last
    }

    /// Another question is waiting after the one on the card.
    var hasNext: Bool { answeredId != nil && questions.contains { $0.isOpen && $0.id != answeredId } }

    /// Refetch when the feed has new question events (or a new snapshot).
    func sync(_ feed: LessonFeed) async {
        let others = feed.state?.otherEvents ?? []
        let count = others.filter { questionEventTypes.contains($0.type) }.count
        guard count != seenEvents || feed.snapshotGeneration != generation else { return }
        seenEvents = count
        generation = feed.snapshotGeneration
        await reload()
    }

    func reload() async {
        guard let list = try? await api.call("GET", "/lessons/\(lessonId)/questions", as: LessonQuestions.self) else { return }
        questions = list.questions
        updateGrades()
    }

    private func updateGrades() {
        let latest = questions.filter(\.question.isDiagram).compactMap(\.attempts.last).max { $0.sequence < $1.sequence }
        guard let a = latest, let marks = a.result.marks else {
            canvas.gradedMarks = [:]
            return
        }
        canvas.gradedMarks = Dictionary(zip(a.selected.map(\.objectId), marks).map { ($0, $1) }, uniquingKeysWith: { a, _ in a })
    }

    // MARK: actions

    func hint(_ q: Question) async { await record(q, kind: "hint") }
    func reveal(_ q: Question) async { await record(q, kind: "reveal") }
    func skip(_ q: Question) async { await record(q, kind: "skip") }

    private func record(_ q: Question, kind: String) async {
        await run("\(kind):\(q.id):\(q.version):\(questions.first { $0.id == q.id }?.evidence.count ?? 0)") { [api, lessonId] id in
            _ = try await api.command(lessonId: lessonId, .recordEvidence(commandId: id, questionId: q.id, version: q.version, kind: kind),
                                      result: RecordEvidenceResult.self)
        }
    }

    /// Check my answer: the live marks (diagram) or the typed answer (numeric), on the canvas as the learner sees it.
    func check(_ q: Question) async {
        if q.isNumeric {
            let answer = (answers[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !answer.isEmpty else { error = "Type an answer first."; return }
            answeredId = q.id
            await run("submit:\(q.id):\(q.version):\(answer)") { [api, lessonId] id in
                _ = try await api.command(lessonId: lessonId, .submitAnswer(commandId: id, questionId: q.id, version: q.version, answer: answer),
                                          result: SubmitAnswerResult.self)
            }
        } else {
            answeredId = q.id
            let marks = canvas.committedMarks.map(\.id).sorted()
            let revisions = canvas.liveRevisions
            await run("submit:\(q.id):\(q.version):\(marks.joined(separator: ",")):\(revisions.values.reduce(0, +))") { [api, lessonId] id in
                _ = try await api.command(lessonId: lessonId, .submitAnswer(commandId: id, questionId: q.id, version: q.version,
                                                                            markIds: marks, expectedRevisions: revisions),
                                          result: SubmitAnswerResult.self)
            }
        }
    }

    private func run(_ key: String, _ body: @escaping (String) async throws -> Void) async {
        guard busy == nil else { return }
        busy = key
        error = nil
        defer { busy = nil }
        do {
            try await intents.once(key, body)
            await reload()
        } catch {
            self.error = errorText(error)
        }
    }

    /// The canvas exactly as an attempt was graded on (read-only).
    func canvasAt(_ attempt: Attempt) async throws -> [CanvasObject] {
        try await api.call("GET", "/lessons/\(lessonId)/canvas?atSequence=\(attempt.canvasSequence)", as: CanvasAtSequence.self).objects
    }
}
