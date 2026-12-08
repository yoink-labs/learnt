import type { Exploration, ExplorationCommand, LessonEvent, LessonExplorations, SaveViewStateRequest } from "@learnt/protocol";
import type { CanvasStore } from "./canvas.ts";
import type { StudyStore } from "./study.ts";
import { CommandRejected, newId, payloadHash, toMessage, type Outcome, type Store } from "./store.ts";

function readExploration(json: unknown): Exploration {
  return JSON.parse(String(json)) as Exploration;
}

export class ExplorationStore {
  constructor(readonly store: Store, readonly canvas: CanvasStore, readonly study: StudyStore) {}

  private get db() { return this.store.db; }

  list(lessonId: string): LessonExplorations {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      const ancestors = [...this.store.explorationAncestors(lessonId)];
      const origin = ancestors[0] ?? null;
      const mainLessonId = ancestors.at(-1)?.parentId;
      const branches = this.branchesIn(lessonId);
      const current = origin && (this.branchesIn(origin.parentId).get(lessonId) ?? origin);
      const suggestions = this.db.all(
        "SELECT result_json FROM events WHERE lesson_id = ? AND type = 'exploration.suggested' ORDER BY sequence", lessonId,
      ).map((row) => JSON.parse(String(row.result_json)) as { messageId: string; topic: string });
      return {
        origin: current,
        ...(ancestors.length > 1 && mainLessonId ? { mainLessonId } : {}),
        branches: [...branches.values()].reverse(),
        suggestions: Object.fromEntries(suggestions.map(({ messageId, topic }) => [messageId, topic])),
        pending: origin || [...branches.values()].some((branch) => !branch.offeredByTutor || branch.saved)
          ? this.study.pendingSlotIn(mainLessonId ?? lessonId) : null,
      };
    });
  }

  private branchesIn(lessonId: string): Map<string, Exploration> {
    const rows = this.db.all(
      "SELECT result_json FROM events WHERE lesson_id = ? AND type = 'exploration.changed' ORDER BY sequence", lessonId,
    );
    const branches = new Map<string, Exploration>();
    for (const row of rows) {
      const branch = readExploration(row.result_json);
      branches.set(branch.lessonId, branch);
    }
    return branches;
  }

  /** Fork the committed message and its canvas within the caller's write transaction. */
  startIn(
    lessonId: string, messageId: string, commandId: string,
    options: { topic?: string; clientId?: string; view?: SaveViewStateRequest } = {},
  ): { branch: Exploration; events: LessonEvent[] } {
    const lesson = this.store.lessonRow(lessonId);
    const row = this.db.get("SELECT * FROM messages WHERE lesson_id = ? AND id = ?", lessonId, messageId);
    if (!row) throw new CommandRejected("not_found", "Message not found in this lesson.", 404);
    const anchor = toMessage(row);
    const learnerMessageId = anchor.author === "learner" ? anchor.id
      : this.db.get("SELECT learner_message_id FROM turns WHERE id = ?", anchor.turnId)?.learner_message_id;
    const existing = [...this.branchesIn(lessonId).values()].find((branch) =>
      branch.anchor.id === anchor.id || (branch.offeredByTutor && branch.anchor.id === learnerMessageId),
    );
    const { clientId, view, topic } = options;
    if (clientId && view) this.canvas.saveViewIn(lessonId, clientId, view);
    if (existing) return { branch: existing, events: [] };

    const committed = this.db.get(
      `SELECT sequence FROM events WHERE lesson_id = ? AND type IN ('message.committed', 'turn.completed')
         AND json_extract(result_json, '$.message.id') = ?`, lessonId, anchor.id,
    );
    if (!committed) throw new CommandRejected("not_found", "The message has no saved revision.", 404);
    const canvasSequence = Number(committed.sequence);
    const suggestion = topic === undefined ? this.db.get(
      `SELECT json_extract(result_json, '$.topic') AS topic FROM events
       WHERE lesson_id = ? AND type = 'exploration.suggested' AND sequence <= ?
         AND json_extract(result_json, '$.messageId') = (SELECT learner_message_id FROM turns WHERE id = ?)
       ORDER BY sequence DESC LIMIT 1`, lessonId, canvasSequence, anchor.turnId,
    ) : undefined;
    const excerpt = String(topic ?? suggestion?.topic ?? anchor.text).replace(/\s+/g, " ").trim();
    const title = excerpt.length > 78 ? `${excerpt.slice(0, 77)}…` : excerpt || String(lesson.title);
    const child = this.store.createLessonIn(newId("exploration_lesson"), title);
    const branch: Exploration = {
      lessonId: child.receipt.lessonId, parentId: lessonId, anchor, canvasSequence, title, saved: false,
      ...(topic !== undefined && { offeredByTutor: true }),
    };
    const event = this.store.appendEvent(branch.lessonId, "exploration.origin", commandId, { ...branch });
    const visible = this.canvas.forkIn(lessonId, canvasSequence, branch.lessonId, event.sequence);
    if (clientId && view) {
      this.canvas.saveViewIn(branch.lessonId, clientId, {
        ...view, selectedObjectId: view.selectedObjectId ? visible.get(view.selectedObjectId) ?? null : null,
        selectedQuestionId: null,
      });
    }
    return {
      branch,
      events: [...child.events, event, this.store.appendEvent(lessonId, "exploration.changed", commandId, { ...branch })],
    };
  }

  apply(lessonId: string, command: ExplorationCommand): Outcome {
    const digest = payloadHash(`exploration:${lessonId}`, {
      kind: command.kind, ...(command.kind === "exploration.start" ? { messageId: command.messageId } : {}),
    });
    return this.db.write(() => {
      const previous = this.store.existingReceipt(command.commandId, digest);
      if (previous) return { receipt: previous, events: [], fresh: false };
      let branch: Exploration;
      const events: Outcome["events"] = [];
      if (command.kind === "exploration.start") {
        const started = this.startIn(lessonId, command.messageId, command.commandId, command);
        branch = started.branch;
        events.push(...started.events);
      } else {
        this.store.lessonRow(lessonId);
        const origin = this.store.explorationOrigin(lessonId);
        if (!origin) throw new CommandRejected("not_found", "Exploration not found.", 404);
        branch = { ...origin, saved: true };
        if (!this.branchesIn(origin.parentId).get(lessonId)?.saved) {
          events.push(this.store.appendEvent(origin.parentId, "exploration.changed", command.commandId, { ...branch }));
        }
      }
      const receipt = {
        commandId: command.commandId, lessonId, sequence: Number(this.store.lessonRow(lessonId).last_sequence),
        result: { lessonId: branch.lessonId, parentId: branch.parentId },
      };
      this.store.saveReceipt(command.commandId, lessonId, command.kind, digest, receipt);
      return { receipt, events, fresh: true };
    });
  }
}
