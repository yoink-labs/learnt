/**
 * Leave and resume (S05): the per-client, per-lesson reading state — composer
 * draft, transcript anchor and last visit — plus the Continue preview for Home.
 *
 * This is view state, not teaching state: no command receipt, no sequenced
 * event, and other clients are not notified. Each part carries the writer's
 * clock and the newest write wins, so a delayed debounce or an unload-time
 * flush can never bring back older text.
 */
import type { ContinuePreview, ReadingState, ReadingUpdate, TranscriptAnchor, TurnStatus } from "@learnt/protocol";
import { type Database, type Row, utcnow } from "./db.ts";
import { bool, clientId, CLIENT_ID, type Check, InvalidPayload, int, MAX_MESSAGE, nullable, obj, optional, str } from "./protocol.ts";
import { CommandRejected } from "./store.ts";

// ---------------------------------------------------------------- validation

const clock = int({ min: 0 });
const transcriptAnchor = obj({ messageId: nullable(str({ min: 1, max: 128 })), offset: int({ min: 0 }), atEnd: bool });

export const readingUpdate: Check = (v, p) => {
  const err = obj({
    clientId,
    draft: optional(str({ max: MAX_MESSAGE })),
    draftAt: optional(clock),
    anchor: optional(nullable(transcriptAnchor)),
    anchorAt: optional(clock),
    opened: optional(bool),
  })(v, p);
  if (err) return err;
  const u = v as ReadingUpdate;
  if ((u.draft === undefined) !== (u.draftAt === undefined)) return `${p}: draft and draftAt go together`;
  if ((u.anchor === undefined) !== (u.anchorAt === undefined)) return `${p}: anchor and anchorAt go together`;
  return null;
};

export function parseReadingUpdate(v: unknown): ReadingUpdate {
  const err = readingUpdate(v, "body");
  if (err) throw new InvalidPayload(err);
  return v as ReadingUpdate;
}

export function parseClientId(v: string | null): string {
  if (!v || !CLIENT_ID.test(v)) throw new InvalidPayload("client: expected a client ID (letters, digits, _ -; up to 128)");
  return v;
}

// ---------------------------------------------------------------- store

const anchorOf = (row: Row | undefined): TranscriptAnchor | null =>
  row?.anchor_json != null ? (JSON.parse(String(row.anchor_json)) as TranscriptAnchor) : null;

export class ReadingStore {
  constructor(readonly db: Database) {}

  private requireLesson(lessonId: string): void {
    if (!this.db.get("SELECT 1 FROM lessons WHERE id = ?", lessonId)) throw new CommandRejected("not_found", "Lesson not found", 404);
  }

  private row(lessonId: string, clientId: string): Row | undefined {
    return this.db.get("SELECT * FROM reading_state WHERE client_id = ? AND lesson_id = ?", clientId, lessonId);
  }

  private state(lessonId: string, clientId: string): ReadingState {
    const own = this.row(lessonId, clientId);
    let anchor = anchorOf(own);
    let anchorFromOtherClient = false;
    if (!anchor) {
      // A client's first visit starts where the learner last read on any client.
      const other = this.db.get(
        "SELECT anchor_json FROM reading_state WHERE lesson_id = ? AND client_id <> ? AND anchor_json IS NOT NULL ORDER BY anchor_at DESC LIMIT 1",
        lessonId,
        clientId,
      );
      anchor = anchorOf(other);
      anchorFromOtherClient = anchor !== null;
    }
    return {
      lessonId,
      clientId,
      draft: own ? String(own.draft) : "",
      draftAt: own ? Number(own.draft_at) : 0,
      anchor,
      anchorAt: own ? Number(own.anchor_at) : 0,
      openedAt: own?.opened_at != null ? String(own.opened_at) : null,
      anchorFromOtherClient,
    };
  }

  get(lessonId: string, clientId: string): ReadingState {
    return this.db.read(() => {
      this.requireLesson(lessonId);
      return this.state(lessonId, clientId);
    });
  }

  /** Write the parts of `u` that are newer than what is stored. Returns the resulting state. */
  update(lessonId: string, u: ReadingUpdate): ReadingState {
    return this.db.write(() => {
      this.requireLesson(lessonId);
      const now = utcnow();
      this.db.run(
        "INSERT INTO reading_state (client_id, lesson_id, updated_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        u.clientId,
        lessonId,
        now,
      );
      if (u.draft !== undefined && u.draftAt !== undefined) {
        this.db.run(
          "UPDATE reading_state SET draft = ?, draft_at = ?, updated_at = ? WHERE client_id = ? AND lesson_id = ? AND draft_at <= ?",
          u.draft,
          u.draftAt,
          now,
          u.clientId,
          lessonId,
          u.draftAt,
        );
      }
      if (u.anchor !== undefined && u.anchorAt !== undefined) {
        this.db.run(
          "UPDATE reading_state SET anchor_json = ?, anchor_at = ?, updated_at = ? WHERE client_id = ? AND lesson_id = ? AND anchor_at <= ?",
          u.anchor === null ? null : JSON.stringify(u.anchor),
          u.anchorAt,
          now,
          u.clientId,
          lessonId,
          u.anchorAt,
        );
      }
      if (u.opened) {
        this.db.run("UPDATE reading_state SET opened_at = ?, updated_at = ? WHERE client_id = ? AND lesson_id = ?", now, now, u.clientId, lessonId);
      }
      return this.state(lessonId, u.clientId);
    });
  }

  /**
   * A message from this client committed: its saved draft is no longer a draft.
   * Cleared only if it still holds the sent text, and stamped no older than now,
   * so a save of that text still in flight can't restore it.
   */
  clearSentDraft(lessonId: string, clientId: string, text: string, at = Date.now()): void {
    this.db.write(() => {
      const row = this.row(lessonId, clientId);
      const current = row ? String(row.draft).trim() : "";
      if (current && current !== text.trim()) return;
      const now = utcnow();
      if (!row) {
        this.db.run(
          "INSERT INTO reading_state (client_id, lesson_id, draft, draft_at, updated_at) VALUES (?, ?, '', ?, ?)",
          clientId,
          lessonId,
          at,
          now,
        );
        return;
      }
      this.db.run(
        "UPDATE reading_state SET draft = '', draft_at = MAX(draft_at, ?), updated_at = ? WHERE client_id = ? AND lesson_id = ?",
        at,
        now,
        clientId,
        lessonId,
      );
    });
  }

  /** The lesson to offer on Home: the newest of each lesson's last change and this client's last visit. */
  continuePreview(clientId: string): ContinuePreview {
    return this.db.read(() => {
      const lesson = this.db.get(
        `SELECT l.*, r.draft AS draft, MAX(l.updated_at, COALESCE(r.opened_at, '')) AS activity
           FROM lessons l LEFT JOIN reading_state r ON r.lesson_id = l.id AND r.client_id = ?
          ORDER BY activity DESC, l.id LIMIT 1`,
        clientId,
      );
      if (!lesson) return { lesson: null, lastLearner: null, lastTutor: null, lastTurnStatus: null, lastActivityAt: null, draft: "" };
      const lessonId = String(lesson.id);
      const message = (r: Row | undefined) =>
        r
          ? {
              id: String(r.id),
              lessonId: String(r.lesson_id),
              turnId: String(r.turn_id),
              author: r.author as "learner" | "tutor",
              text: String(r.text),
              createdAt: String(r.created_at),
            }
          : null;
      const learner = this.db.get(
        "SELECT * FROM messages WHERE lesson_id = ? AND author = 'learner' ORDER BY position DESC LIMIT 1",
        lessonId,
      );
      const tutor = learner
        ? this.db.get(
            "SELECT * FROM messages WHERE lesson_id = ? AND author = 'tutor' AND position > ? ORDER BY position LIMIT 1",
            lessonId,
            Number(learner.position),
          )
        : undefined;
      const turn = this.db.get("SELECT status FROM turns WHERE lesson_id = ? ORDER BY rowid DESC LIMIT 1", lessonId);
      return {
        lesson: {
          id: lessonId,
          title: String(lesson.title),
          createdAt: String(lesson.created_at),
          updatedAt: String(lesson.updated_at),
          latestSequence: Number(lesson.last_sequence),
        },
        lastLearner: message(learner),
        lastTutor: message(tutor),
        lastTurnStatus: turn ? (String(turn.status) as TurnStatus) : null,
        lastActivityAt: String(lesson.activity),
        draft: lesson.draft != null ? String(lesson.draft) : "",
      };
    });
  }
}
