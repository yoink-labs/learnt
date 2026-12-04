import type { TutorToolCall, TutorToolOutcome } from "@learnt/bridge";
import type { LessonEvent } from "@learnt/protocol";
import { resolveSelection, type CanvasStore } from "./canvas.ts";
import { InvalidPayload, parseTutorEvidence, parseTutorTarget } from "./protocol.ts";
import type { QuestionStore } from "./questions.ts";
import { CommandRejected, payloadHash } from "./store.ts";

const editKinds = {
  create_object: "object.create",
  update_object: "object.update",
  add_label: "object.label",
} as const;

/**
 * One tutor tool call, in one write transaction with its receipt. Canvas tools
 * (S09) and learner-evidence tools (S11):
 *  - read_questions: the lesson's questions with attempts, evidence and status
 *    (hint text only once shown; solutions never);
 *  - read_skills: each skill's status, "unknown" until tested;
 *  - record_evidence: what the learner asked for or said in chat (hint,
 *    reveal, skip, clarification, thought, correction), linked to this turn's
 *    learner message. Without questionId it applies to the question the learner
 *    is on. Hint and reveal text comes back in the result, already recorded.
 */
export function runClassroomTool(
  canvas: CanvasStore,
  lessonId: string,
  turnId: string,
  call: TutorToolCall,
  questions: QuestionStore | null = null,
): { result: TutorToolOutcome; events: LessonEvent[] } {
  const { store } = canvas;
  const { db } = store;
  const editKind = Object.hasOwn(editKinds, call.name) ? editKinds[call.name as keyof typeof editKinds] : undefined;

  return db.write(() => {
    const turn = db.get("SELECT status, learner_message_id FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId);
    if (!turn) throw new CommandRejected("not_found", "Turn not found in this lesson.", 404);
    const args = call.args;
    // A retried learner message can run on a new provider turn. An identical
    // edit reuses the original command receipt even when the transport ID changes.
    // A retried learner message must not record the same hint or skip twice either.
    const publishesEvent = editKind || call.name === "highlight" || call.name === "move_view" || call.name === "record_evidence";
    const actionScope = publishesEvent ? String(turn.learner_message_id) : turnId;
    const digest = payloadHash(`tool:${lessonId}:${actionScope}`, { name: call.name, args });
    const commandId = `tool_${payloadHash(turnId, { actionId: call.actionId })}`;
    const previous = store.existingReceipt(commandId, digest);
    if (previous) return { result: previous.result as TutorToolOutcome, events: [] };
    if (turn.status !== "streaming") throw new CommandRejected("turn_ended", "This turn has ended.", 409);

    const kind = `tool.${call.name}`;
    const committedEdit = publishesEvent && db.get(
      `SELECT prior.receipt_json FROM command_receipts prior
       WHERE prior.kind GLOB 'tool.*' AND prior.kind = ? AND prior.payload_hash = ?
         AND json_extract(prior.receipt_json, '$.result.ok') = 1
         AND NOT EXISTS (
           SELECT 1 FROM command_receipts used
           WHERE used.kind GLOB 'tool.*' AND used.kind = prior.kind AND used.payload_hash = prior.payload_hash
             AND json_extract(used.receipt_json, '$.turnId') = ?
             AND json_extract(used.receipt_json, '$.sequence') = json_extract(prior.receipt_json, '$.sequence')
             AND json_extract(used.receipt_json, '$.result.ok') = 1
         )
       ORDER BY json_extract(prior.receipt_json, '$.sequence') LIMIT 1`,
      kind, digest, turnId,
    );
    if (committedEdit) {
      const original = JSON.parse(String(committedEdit.receipt_json));
      const receipt = { ...original, commandId, turnId };
      store.saveReceipt(commandId, lessonId, kind, digest, receipt);
      return { result: receipt.result as TutorToolOutcome, events: [] };
    }

    let result: TutorToolOutcome;
    const events: LessonEvent[] = [];
    db.conn.exec("SAVEPOINT classroom_tool");
    try {
      let value: unknown;
      if (editKind) {
        if (["gestureId", "commandId", "kind"].some((key) => Object.hasOwn(args, key))) {
          throw new InvalidPayload("Unexpected classroom tool argument.");
        }
        const edit = canvas.applyObject(lessonId, { ...args, commandId, kind: editKind }, { author: "tutor", turnId });
        value = edit.object;
        events.push(edit.event);
      } else if (call.name === "read_selection" || call.name === "read_current_objects") {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        if (call.name === "read_current_objects") value = canvas.objects(lessonId);
        else {
          const selection = store.learnerMessage(turnId).selection;
          value = selection ? resolveSelection(store, lessonId, selection) : null;
        }
      } else if (call.name === "highlight" || call.name === "move_view") {
        const { objectId, expectedRevision } = parseTutorTarget(args);
        const object = canvas.atCurrentRevision(lessonId, objectId, expectedRevision);
        if (object.deleted) throw new CommandRejected("object_deleted", "This object was deleted.", 409, { current: object });
        value = { objectId, revision: object.revision };
        events.push(store.appendEvent(lessonId, call.name === "highlight" ? "canvas.highlight" : "canvas.focus", commandId, {
          objectId, revision: object.revision, turnId,
        }));
      } else if (questions && (call.name === "read_questions" || call.name === "read_skills")) {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        if (call.name === "read_questions") {
          const lesson = questions.listIn(lessonId);
          value = { ...lesson, questions: lesson.questions.map(({ draft, ...question }) => question) };
        } else {
          value = questions.skillsIn(lessonId);
        }
      } else if (questions && call.name === "record_evidence") {
        const input = parseTutorEvidence(args);
        const questionId = input.questionId ?? questions.activeQuestionIdIn(lessonId);
        if (!questionId) throw new CommandRejected("question_not_found", "There is no question in this lesson yet.", 404);
        const recorded = questions.recordIn(lessonId, questionId, input.evidence, { author: "tutor", turnId }, commandId);
        value = recorded.evidence;
        events.push(recorded.event);
      } else {
        throw new InvalidPayload("Unknown classroom tool.");
      }
      result = { ok: true, value };
    } catch (error) {
      if (!(error instanceof InvalidPayload || error instanceof CommandRejected)) throw error;
      db.conn.exec("ROLLBACK TO classroom_tool");
      events.length = 0;
      result = error instanceof InvalidPayload
        ? { ok: false, code: "bad_request", message: error.message }
        : { ok: false, code: error.code, message: error.message, ...error.details };
    }
    db.conn.exec("RELEASE classroom_tool");
    // Remember rejected calls for redelivery on this turn. An explicit user
    // retry can try the same edit again if the earlier edit never committed.
    store.saveReceipt(commandId, lessonId, kind, digest, {
      turnId, commandId, lessonId, sequence: Number(store.lessonRow(lessonId).last_sequence), result,
    });
    return { result, events };
  });
}
