import type { TutorToolCall, TutorToolOutcome } from "@learnt/bridge";
import { LABEL_MAX, type CanvasObject, type LessonEvent } from "@learnt/protocol";
import { resolveSelection, type CanvasStore } from "./canvas.ts";
import { InvalidPayload, parseAssessmentDefinition, parseExplorationTopic, parseLessonCommand, parseTutorComposition, parseTutorCorrection, parseTutorEvidence, parseTutorObservation, parseTutorSave, parseTutorTarget } from "./protocol.ts";
import type { AssessmentStore } from "./assessment.ts";
import type { BankStore } from "./bank.ts";
import type { ExplorationStore } from "./explorations.ts";
import type { NotebookStore } from "./notebook.ts";
import type { ObservationStore } from "./observations.ts";
import type { QuestionStore } from "./questions.ts";
import type { LibrarySettings } from "./settings.ts";
import type { StudyStore } from "./study.ts";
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
 * Observations (S12):
 *  - read_learner_context: what the next turn gets — skill status, relevant
 *    observations (this lesson and same-topic lessons, bounded) and the latest
 *    corrections;
 *  - record_observation: an interpretation citing exact attempt, evidence
 *    and message IDs of this lesson;
 *  - correct_observation: the learner's plain-language correction, which
 *    supersedes the interpretation and keeps the original.
 * Question bank (S13):
 *  - save_to_bank: keep an exchange worth revisiting as a card, with why and
 *    (optionally) the tutor's correction. Saving a saved question returns its
 *    card with created: false. read_learner_context also carries the card a
 *    Practice turn is for.
 */
export function runClassroomTool(
  canvas: CanvasStore,
  lessonId: string,
  turnId: string,
  call: TutorToolCall,
  questions: QuestionStore | null = null,
  observations: ObservationStore | null = null,
  attemptId = turnId,
  study?: StudyStore,
  bank: BankStore | null = null,
  notebook: NotebookStore | null = null,
  settings: LibrarySettings | null = null,
  assessments?: AssessmentStore,
  explorations?: ExplorationStore,
  openingQuestion?: string,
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
    // Assistance, transcription and observations must also reuse the original receipt on retry.
    const publishesEvent = editKind || call.name === "highlight" || call.name === "move_view"
      || call.name === "record_evidence" || call.name === "write_transcription"
      || call.name === "place_photo" || call.name === "propose_study_plan" || call.name === "ask_question" || call.name === "record_observation" || call.name === "correct_observation"
      || call.name === "save_to_bank" || call.name === "compose_notebook" || call.name === "save_questionnaire"
      || call.name === "create_exploration" || call.name === "propose_study_change";
    const actionScope = publishesEvent ? String(turn.learner_message_id) : turnId;
    const digest = payloadHash(`tool:${lessonId}:${actionScope}`, { name: call.name, args });
    const commandId = `tool_${payloadHash(attemptId, { actionId: call.actionId })}`;
    const previous = store.existingReceipt(commandId, digest);
    if (previous) return { result: previous.result as TutorToolOutcome, events: [] };
    if (turn.status !== "streaming") throw new CommandRejected("turn_ended", "This turn has ended.", 409);

    const kind = `tool.${call.name}`;
    // A notebook composition already describes the entire page edit. Replayed
    // deliveries can use fresh action IDs even within the same provider attempt.
    const committedEdit = publishesEvent && db.get(
      `SELECT prior.receipt_json FROM command_receipts prior
       WHERE prior.kind GLOB 'tool.*' AND prior.kind = ? AND prior.payload_hash = ?
         AND json_extract(prior.receipt_json, '$.result.ok') = 1
         AND (? = 'tool.compose_notebook' OR NOT EXISTS (
           SELECT 1 FROM command_receipts used
           WHERE used.kind GLOB 'tool.*' AND used.kind = prior.kind AND used.payload_hash = prior.payload_hash
             AND COALESCE(json_extract(used.receipt_json, '$.attemptId'), json_extract(used.receipt_json, '$.turnId')) = ?
             AND json_extract(used.receipt_json, '$.sequence') = json_extract(prior.receipt_json, '$.sequence')
             AND json_extract(used.receipt_json, '$.result.ok') = 1
         ))
       ORDER BY json_extract(prior.receipt_json, '$.sequence') LIMIT 1`,
      kind, digest, kind, attemptId,
    );
    if (committedEdit) {
      const original = JSON.parse(String(committedEdit.receipt_json));
      const receipt = { ...original, commandId, turnId, attemptId };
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
        if (call.name === "create_object" && args.object && typeof args.object === "object" && "transcription" in args.object) {
          throw new InvalidPayload("Use write_transcription for the selected photo.");
        }
        const edit = canvas.applyObject(lessonId, { ...args, commandId, kind: editKind }, { author: "tutor", turnId });
        value = edit.object;
        events.push(edit.event);
      } else if (call.name === "read_selection" || call.name === "read_current_objects") {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        if (call.name === "read_current_objects") value = canvas.classroomObjects(lessonId);
        else {
          const selection = store.learnerMessage(turnId).selection;
          value = selection ? resolveSelection(store, lessonId, selection) : null;
        }
      } else if (call.name === "read_photo" || call.name === "place_photo" || call.name === "write_transcription") {
        const message = store.learnerMessage(turnId);
        const allowed = call.name === "write_transcription" ? ["lines", "attachment"] : ["attachment"];
        if (Object.keys(args).some((key) => !allowed.includes(key))) throw new InvalidPayload("Unexpected photo argument.");
        const index = args.attachment ?? 1;
        if (typeof index !== "number" || !Number.isInteger(index) || index < 1) {
          throw new InvalidPayload("Choose an attachment number starting at 1.");
        }
        const attached = message.attachments?.[index - 1];
        if ((args.attachment !== undefined || message.attachments?.length) && !attached) {
          throw new InvalidPayload("This message has no attachment at that number.");
        }
        let photo = attached ? null : selectedPhoto(canvas, lessonId, turnId);
        if (call.name === "read_photo") {
          const hash = attached?.hash ?? photo?.assetHash;
          if (!hash) throw new InvalidPayload("Attach a photo or transcription line first.");
          value = { assetHash: hash };
        } else {
          if (attached) {
            const existing = db.get(`SELECT c.id, c.revision FROM canvas_objects c JOIN object_revisions r ON r.object_id = c.id AND r.revision = 1
              WHERE c.lesson_id = ? AND c.deleted = 0 AND r.asset_hash = ?
                AND json_extract(c.state_json, '$.sourceMessageId') = ?
                AND COALESCE(json_extract(r.payload_json, '$.importSource.page'), 0) = ?
              ORDER BY c.created_at LIMIT 1`, lessonId, attached.hash, message.id, attached.page ?? 0);
            if (existing) photo = canvas.atCurrentRevision(lessonId, String(existing.id), Number(existing.revision));
            else {
              const edit = canvas.placeAsset(lessonId, {
                kind: "asset.place", commandId, hash: attached.hash, page: attached.page, x: 40 + (index - 1) * 36, y: 80 + (index - 1) * 36,
              }, { author: "tutor", turnId }, message.id);
              photo = edit.object;
              events.push(edit.event);
            }
          } else if (call.name === "place_photo" || message.selection?.kind !== "object" || message.selection.intent !== "transcribe" || !photo) {
            throw new InvalidPayload("Share a photo in this message or request transcription of a selected photo.");
          }
          if (!photo) throw new InvalidPayload("Share a photo in this message.");
          if (call.name === "place_photo") value = photo;
          else value = transcribePhoto(canvas, lessonId, turnId, commandId, photo, args.lines, events);
        }
      } else if (call.name === "highlight" || call.name === "move_view") {
        const { objectId, expectedRevision } = parseTutorTarget(args);
        const object = canvas.atCurrentRevision(lessonId, objectId, expectedRevision);
        if (object.deleted) throw new CommandRejected("object_deleted", "This object was deleted.", 409, { current: object });
        value = { objectId, revision: object.revision };
        events.push(store.appendEvent(lessonId, call.name === "highlight" ? "canvas.highlight" : "canvas.focus", commandId, {
          objectId, revision: object.revision, turnId,
        }));
      } else if (explorations && call.name === "create_exploration") {
        const { topic } = parseExplorationTopic(args);
        const started = explorations.startIn(lessonId, String(turn.learner_message_id), commandId, { topic: topic.trim() });
        value = { lessonId: started.branch.lessonId, title: started.branch.title };
        events.push(...started.events);
      } else if (call.name === "suggest_exploration") {
        if (store.explorationOrigin(lessonId)) throw new InvalidPayload("This lesson is already an exploration.");
        const { topic } = parseExplorationTopic(args);
        const suggestion = { messageId: String(turn.learner_message_id), topic: topic.trim() };
        value = suggestion;
        events.push(store.appendEvent(lessonId, "exploration.suggested", commandId, suggestion));
      } else if (settings && call.name === "set_teaching_guidance") {
        const learner = store.learnerMessage(turnId);
        if (bank?.practiceForIn(turnId) || study?.turnContext(lessonId, learner.id)) {
          throw new InvalidPayload("Wait for a teaching preference from the learner.");
        }
        value = settings.captureGuidanceIn(lessonId, learner, args);
      } else if (study && call.name === "propose_study_plan") {
        const proposed = study.proposeIn(lessonId, String(turn.learner_message_id), args, commandId);
        value = proposed.proposal;
        events.push(proposed.event);
      } else if (study && call.name === "propose_study_change") {
        const proposed = study.suggestChangeIn(lessonId, String(turn.learner_message_id), args, commandId);
        value = proposed.proposal;
        events.push(proposed.event);
      } else if (questions && call.name === "ask_question") {
        const cmd = parseLessonCommand({ ...args, kind: "question.open", commandId: `q_${commandId}` });
        if (cmd.kind !== "question.open") throw new InvalidPayload("Expected a question.");
        study?.validateReviewQuestion(lessonId, String(turn.learner_message_id), cmd);
        const opened = questions.openIn(lessonId, cmd, { author: "tutor", turnId });
        value = opened.receipt.result.question;
        events.push(...opened.events);
      } else if (questions && (call.name === "read_questions" || call.name === "read_skills")) {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        if (call.name === "read_questions") {
          const lesson = questions.listIn(lessonId);
          value = { ...lesson, questions: lesson.questions.map(({ draft, answerDraft, ...state }) => ({
            ...state, gradingCriteria: questions.gradingCriteriaIn(state.question),
          })) };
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
      } else if (notebook && call.name === "read_notebook") {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        value = notebook.pages(lessonId);
      } else if (notebook && call.name === "compose_notebook") {
        const event = notebook.compose(lessonId, parseTutorComposition(args, commandId), { author: "tutor", turnId });
        value = event.result.page;
        events.push(event);
      } else if (observations && call.name === "read_learner_context") {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        const practice = bank?.practiceForIn(turnId) ?? null;
        const context = observations.contextIn(lessonId, practice ? undefined : openingQuestion);
        value = practice ? { ...context, practice } : context;
      } else if (observations && call.name === "record_observation") {
        const recorded = observations.recordIn(lessonId, parseTutorObservation(args), { author: "tutor", turnId }, commandId);
        value = recorded.observation;
        events.push(recorded.event);
      } else if (observations && call.name === "correct_observation") {
        const recorded = observations.correctIn(lessonId, parseTutorCorrection(args), { author: "tutor", turnId }, commandId);
        value = recorded.observation;
        events.push(recorded.event);
      } else if (assessments && call.name === "list_saved_questions") {
        if (Object.keys(args).length) throw new InvalidPayload("This tool takes no arguments.");
        value = db.all(
          `SELECT c.id AS cardId, q.prompt, q.skill_id AS skillId, q.kind, q.version FROM bank_cards c
             JOIN questions q ON q.id = c.question_id AND q.version = c.question_version
             WHERE c.lesson_id = ? ORDER BY c.sequence DESC LIMIT 40`, lessonId,
        );
      } else if (assessments && call.name === "save_questionnaire") {
        const draft = parseAssessmentDefinition(args);
        const visibleCards = new Set(db.all("SELECT id FROM bank_cards WHERE lesson_id = ?", lessonId).map((row) => row.id));
        if (draft.items.some((item) => item.kind === "bank" && !visibleCards.has(item.cardId))) {
          throw new CommandRejected("card_not_found", "Use a saved question in the current lesson.", 404);
        }
        if (draft.goalId && draft.goalId !== lessonId &&
          !db.get("SELECT 1 FROM study_sessions WHERE goal_id = ? AND lesson_id = ?", draft.goalId, lessonId)) {
          throw new CommandRejected("forbidden", "Only link this lesson's study goal.", 403);
        }
        value = assessments.saveIn(draft);
      } else if (bank && call.name === "save_to_bank") {
        const input = parseTutorSave(args);
        const saved = bank.saveIn(lessonId, input, { author: "tutor", turnId }, commandId);
        value = { card: saved.card, created: saved.created, ...(!saved.created && input.note && { note: input.note }) };
        if (saved.event) events.push(saved.event);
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
      turnId, attemptId, commandId, lessonId, sequence: Number(store.lessonRow(lessonId).last_sequence), result,
    });
    return { result, events };
  });
}

/** Only the photo explicitly shared in this turn can leave the library. */
function selectedPhoto(canvas: CanvasStore, lessonId: string, turnId: string): CanvasObject | null {
  const selection = canvas.store.learnerMessage(turnId).selection;
  if (selection?.kind !== "object") return null;
  const { selectedObject } = resolveSelection(canvas.store, lessonId, selection);
  if (selectedObject?.kind === "image") return selectedObject;
  if (!selectedObject?.transcription || !selectedObject.anchorId) return null;
  const { selectedObject: source } = resolveSelection(canvas.store, lessonId, {
    kind: "object", objectId: selectedObject.anchorId, revision: selectedObject.transcription.photoRevision,
  });
  return source;
}

function transcribePhoto(
  canvas: CanvasStore, lessonId: string, turnId: string, commandId: string, photo: CanvasObject,
  linesInput: unknown, events: LessonEvent[],
) {
  const current = canvas.atCurrentRevision(lessonId, photo.id, photo.revision);
  if (current.deleted) throw new CommandRejected("object_deleted", "The photo was deleted.", 409);
  const existing = canvas.store.db.get(
    `SELECT 1 FROM canvas_objects WHERE lesson_id = ? AND deleted = 0
     AND json_extract(state_json, '$.anchorId') = ? AND json_type(state_json, '$.transcription') IS NOT NULL`,
    lessonId, photo.id,
  );
  if (existing) throw new CommandRejected("already_transcribed", "This photo already has editable transcription lines.", 409);
  const lines = parseTranscription(linesInput);
  return lines.map(({ text, format, uncertainty }, index) => {
    const edit = canvas.applyObject(lessonId, {
      commandId, kind: "object.create",
      object: { kind: "text", x: photo.width + 26, y: index * 79, width: 316, height: 70,
        anchorId: photo.id, text,
        transcription: { photoRevision: photo.revision, line: index + 1,
          ...(format ? { format } : {}), ...(uncertainty ? { uncertainty } : {}) } },
    }, { author: "tutor", turnId });
    events.push(edit.event);
    return edit.object;
  });
}

function parseTranscription(lines: unknown): { text: string; format?: "text"; uncertainty?: string }[] {
  if (!Array.isArray(lines) || !lines.length || lines.length > 24) {
    throw new InvalidPayload("Supply between 1 and 24 transcription lines.");
  }
  return lines.map((line: unknown) => {
    if (!line || typeof line !== "object" || Array.isArray(line)
      || Object.keys(line).some((key) => key !== "latex" && key !== "text" && key !== "uncertainty")) {
      throw new InvalidPayload("Each line needs either literal text or LaTeX and may include an uncertainty note.");
    }
    const { latex, text, uncertainty } = line as Record<string, unknown>;
    if (uncertainty !== undefined && (typeof uncertainty !== "string" || uncertainty.length > 200)) {
      throw new InvalidPayload("Use an uncertainty note up to 200 characters.");
    }
    if ("text" in line && !("latex" in line) && typeof text === "string" && text.length <= LABEL_MAX && text.trim()) {
      return { text, format: "text", uncertainty: uncertainty?.trim() };
    }
    if ("latex" in line && !("text" in line) && typeof latex === "string" && latex.trim()
      && latex.length <= LABEL_MAX - 4 && !latex.includes("$$")) {
      return { text: "$$" + latex.trim() + "$$", uncertainty: uncertainty?.trim() };
    }
    throw new InvalidPayload("Use either non-empty literal text or non-empty LaTeX without delimiters for each line.");
  });
}
