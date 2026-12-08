import {
  NOTEBOOK_PAGE_LIMIT,
  notebookBlockInput,
  type ComposeNotebookCommand,
  type NotebookBlock,
  type NotebookCommand,
  type NotebookPage,
  type NotebookPassageHistory,
  type NotebookOrderEvent,
  type NotebookPageEvent,
  type NotebookPosition,
  type NotebookSource,
} from "@learnt/protocol";
import type { Actor, RouteResult } from "./canvas.ts";
import { type Database, utcnow } from "./db.ts";
import { InvalidPayload, objectIdCheck, parseNotebookPosition, pyStrip } from "./protocol.ts";
import { parseClientId } from "./reading.ts";
import { canonicalJson, CommandRejected, payloadHash, type Outcome, type Receipt, type Store } from "./store.ts";

/** Called within the lesson snapshot's read transaction. */
export function notebookPages(db: Database, lessonId: string): NotebookPage[] {
  return db.all(
    `SELECT r.page_json FROM notebook_pages p
       JOIN notebook_revisions r ON r.lesson_id = p.lesson_id AND r.page_id = p.id AND r.revision = p.revision
      WHERE p.lesson_id = ? AND p.deleted = 0 ORDER BY p.position`,
    lessonId,
  ).map((row) => JSON.parse(String(row.page_json)) as NotebookPage);
}

export function notebookPageAt(db: Database, lessonId: string, pageId: string, revision?: number): NotebookPage | null {
  const row = revision === undefined
    ? db.get(`SELECT r.page_json FROM notebook_pages p
        JOIN notebook_revisions r ON r.lesson_id = p.lesson_id AND r.page_id = p.id AND r.revision = p.revision
        WHERE p.lesson_id = ? AND p.id = ? AND p.deleted = 0`, lessonId, pageId)
    : db.get("SELECT page_json FROM notebook_revisions WHERE lesson_id = ? AND page_id = ? AND revision = ?", lessonId, pageId, revision);
  return row?.page_json ? JSON.parse(String(row.page_json)) as NotebookPage : null;
}

export class NotebookStore {
  constructor(private readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  pages(lessonId: string): NotebookPage[] {
    return notebookPages(this.db, lessonId);
  }

  apply(lessonId: string, command: NotebookCommand): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, command as unknown as Record<string, unknown>);
    return this.db.write(() => {
      const previous = this.store.existingReceipt(command.commandId, digest);
      if (previous) return { receipt: previous, events: [], fresh: false };
      this.store.lessonRow(lessonId);
      const event = command.kind === "notebook.reorder"
        ? this.reorder(lessonId, command)
        : command.kind === "notebook.undo"
          ? this.undo(lessonId, command)
          : this.compose(lessonId, command, { author: "learner" });
      const receipt: Receipt = { commandId: command.commandId, lessonId, sequence: event.sequence, result: { ...event.result } };
      this.store.saveReceipt(command.commandId, lessonId, command.kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }

  /** Called inside the learner command or classroom tool transaction. */
  compose(lessonId: string, command: ComposeNotebookCommand, actor: Actor) {
    const { pageId, expectedRevision, blocks, title } = command;
    if (blocks === undefined && title === undefined) throw new InvalidPayload("Supply a page title or its passages and diagrams.");
    const row = this.db.get("SELECT revision, deleted FROM notebook_pages WHERE lesson_id = ? AND id = ?", lessonId, pageId);
    if (row && expectedRevision === undefined) throw new CommandRejected("page_exists", "This page ID is already in use.", 409);
    const previous = expectedRevision === undefined ? null : this.current(lessonId, pageId, expectedRevision);
    const source: NotebookSource | null = actor.author === "tutor" ? {
      turnId: actor.turnId,
      messageId: this.store.learnerMessage(actor.turnId).id,
      canvasSequence: Number(this.store.lessonRow(lessonId).last_sequence),
    } : null;
    const nextBlocks = blocks === undefined ? previous?.blocks ?? [] : this.attributeBlocks(lessonId, blocks, previous, actor, source);
    if (!previous) {
      if (source && this.db.get(
        `SELECT 1 FROM notebook_pages p
           JOIN notebook_revisions r ON r.lesson_id = p.lesson_id AND r.page_id = p.id AND r.revision = 1
          WHERE p.lesson_id = ? AND p.deleted = 1 AND json_extract(r.page_json, '$.source.messageId') = ?`,
        lessonId, source.messageId,
      )) throw new CommandRejected("composition_undone", "The learner undid a page from this exchange.", 409);
      const order = this.order(lessonId);
      if (order.length >= NOTEBOOK_PAGE_LIMIT) throw new InvalidPayload(`A lesson can have up to ${NOTEBOOK_PAGE_LIMIT} notebook pages.`);
      this.db.run(
        `INSERT INTO notebook_pages (lesson_id, id, position, revision, deleted)
         SELECT ?, ?, COALESCE(MAX(position), -1) + 1, 1, 0 FROM notebook_pages WHERE lesson_id = ? AND deleted = 0`,
        lessonId, pageId, lessonId,
      );
    }
    const page: NotebookPage = {
      id: pageId, title: title === undefined ? previous?.title ?? "Untitled page" : pyStrip(title),
      blocks: nextBlocks, revision: (previous?.revision ?? 0) + 1,
      createdBy: previous?.createdBy ?? actor.author, author: actor.author, source,
      updatedAt: utcnow(),
    };
    return this.commit(lessonId, command.commandId, pageId, page.revision, page);
  }

  private attributeBlocks(
    lessonId: string, blocks: NonNullable<ComposeNotebookCommand["blocks"]>, page: NotebookPage | null,
    actor: Actor, source: NotebookSource | null,
  ): NotebookBlock[] {
    if (new Set(blocks.map((block) => block.id)).size !== blocks.length) throw new InvalidPayload("Block IDs must be distinct.");
    const previous = new Map(page?.blocks.map((block) => [block.id, block]));
    return blocks.map((block) => {
      const existing = previous.get(block.id);
      if (existing && canonicalJson(notebookBlockInput(existing)) === canonicalJson(block)) return existing;
      if (existing && (existing.kind !== block.kind || existing.kind === "diagram")) {
        throw new InvalidPayload("Use a new block ID when replacing a diagram or changing the block type.");
      }
      if (block.kind === "diagram") {
        if (new Set(block.objectIds).size !== block.objectIds.length) throw new InvalidPayload("Diagram objects must be distinct.");
        for (const id of block.objectIds) {
          if (!this.db.get("SELECT id FROM canvas_objects WHERE id = ? AND lesson_id = ? AND deleted = 0", id, lessonId)) {
            throw new CommandRejected("not_found", "A diagram object is unavailable in this lesson.", 404);
          }
        }
      }
      return { ...block, createdBy: existing?.createdBy ?? actor.author, author: actor.author, source: source ?? existing?.source ?? null };
    });
  }

  private current(lessonId: string, id: string, expected: number): NotebookPage {
    const row = this.db.get("SELECT revision, deleted FROM notebook_pages WHERE lesson_id = ? AND id = ?", lessonId, id);
    if (!row) throw new CommandRejected("not_found", "Page not found in this lesson.", 404);
    if (row.deleted || row.revision !== expected) {
      throw new CommandRejected("stale_revision", "The page changed. Review the current revision before saving.", 409);
    }
    return this.revision(lessonId, id, expected);
  }

  revision(lessonId: string, id: string, revision: number): NotebookPage {
    const page = notebookPageAt(this.db, lessonId, id, revision);
    if (!page) throw new CommandRejected("not_found", "Page revision not found in this lesson.", 404);
    return page;
  }

  passageHistory(lessonId: string, pageId: string, blockId: string, revision: number, beforeRevision: number): NotebookPassageHistory {
    const page = this.revision(lessonId, pageId, revision);
    if (!page.blocks.some((block) => block.id === blockId && block.kind === "passage")) {
      throw new CommandRejected("not_found", "Passage not found on this page revision.", 404);
    }
    const limit = 10;
    // Keep the first revision of each run of identical wording and authorship.
    // The latest run is the live passage at the requested revision.
    const rows = this.db.all(
      `WITH passages AS (
         SELECT r.revision, b.value ->> '$.text' AS text, b.value ->> '$.author' AS author
           FROM notebook_revisions r
           LEFT JOIN json_each(r.page_json, '$.blocks') b ON b.value ->> '$.id' = ? AND b.value ->> '$.kind' = 'passage'
          WHERE r.lesson_id = ? AND r.page_id = ? AND r.revision <= ?
       ), changes AS (
         SELECT revision, text, author FROM (
           SELECT *, lag(text) OVER by_revision AS prior_text, lag(author) OVER by_revision AS prior_author
             FROM passages WINDOW by_revision AS (ORDER BY revision)
         ) WHERE text IS NOT prior_text OR author IS NOT prior_author
       )
       SELECT revision, text, author FROM changes
        WHERE text IS NOT NULL AND revision < ? AND revision < (SELECT max(revision) FROM changes)
        ORDER BY revision DESC LIMIT ?`,
      blockId, lessonId, pageId, revision, beforeRevision, limit + 1,
    ) as NotebookPassageHistory["versions"];
    const versions = rows.slice(0, limit);
    return { versions, beforeRevision: rows.length > limit ? versions.at(-1)!.revision : null };
  }

  private undo(lessonId: string, command: Extract<NotebookCommand, { kind: "notebook.undo" }>) {
    const page = this.current(lessonId, command.pageId, command.expectedRevision);
    if (page.author !== "tutor") throw new CommandRejected("nothing_to_undo", "There is no current tutor edit to undo on this page.", 409);
    const revision = page.revision + 1;
    const parent = page.revision > 1 ? this.revision(lessonId, page.id, page.revision - 1) : null;
    const restored: NotebookPage | null = parent ? { ...parent, author: "learner", source: null, revision, updatedAt: utcnow() } : null;
    return this.commit(lessonId, command.commandId, page.id, revision, restored);
  }

  private commit(lessonId: string, commandId: string, pageId: string, revision: number, page: NotebookPage | null) {
    this.db.run("UPDATE notebook_pages SET revision = ?, deleted = ? WHERE lesson_id = ? AND id = ?", revision, page ? 0 : 1, lessonId, pageId);
    this.db.run("INSERT INTO notebook_revisions (lesson_id, page_id, revision, page_json) VALUES (?, ?, ?, ?)", lessonId, pageId, revision, page ? JSON.stringify(page) : null);
    return this.store.appendEvent(lessonId, "notebook.page_changed", commandId, { pageId, page }) as NotebookPageEvent;
  }

  private order(lessonId: string): string[] {
    return this.db.all("SELECT id FROM notebook_pages WHERE lesson_id = ? AND deleted = 0 ORDER BY position", lessonId).map((row) => String(row.id));
  }

  private reorder(lessonId: string, command: Extract<NotebookCommand, { kind: "notebook.reorder" }>) {
    const pageIds = this.order(lessonId);
    if (pageIds.length !== command.expectedOrder.length || pageIds.some((id, index) => id !== command.expectedOrder[index])) {
      throw new CommandRejected("stale_revision", "The page order changed. Try moving the page again.", 409);
    }
    const index = pageIds.indexOf(command.pageId);
    const to = index + command.direction;
    if (index < 0 || to < 0 || to >= pageIds.length) throw new InvalidPayload("The page cannot move in that direction.");
    [pageIds[index], pageIds[to]] = [pageIds[to]!, pageIds[index]!];
    pageIds.forEach((id, position) => this.db.run("UPDATE notebook_pages SET position = ? WHERE lesson_id = ? AND id = ?", position, lessonId, id));
    return this.store.appendEvent(lessonId, "notebook.reordered", command.commandId, { pageIds }) as NotebookOrderEvent;
  }

  position(lessonId: string, clientId: string): NotebookPosition | null {
    this.store.lessonRow(lessonId);
    const row = this.db.get(
      `SELECT s.page_id, s.scroll_top FROM notebook_positions s JOIN notebook_pages p
          ON s.lesson_id = p.lesson_id AND s.page_id = p.id
        WHERE s.lesson_id = ? AND s.client_id = ? AND p.deleted = 0`,
      lessonId, clientId,
    );
    return row ? { pageId: String(row.page_id), scrollTop: Number(row.scroll_top) } : null;
  }

  savePosition(lessonId: string, clientId: string, position: NotebookPosition): NotebookPosition {
    return this.db.write(() => {
      if (!this.db.get("SELECT id FROM notebook_pages WHERE lesson_id = ? AND id = ? AND deleted = 0", lessonId, position.pageId)) {
        throw new CommandRejected("not_found", "Page not found in this lesson.", 404);
      }
      this.db.run(
        `INSERT INTO notebook_positions (lesson_id, client_id, page_id, scroll_top) VALUES (?, ?, ?, ?)
         ON CONFLICT (lesson_id, client_id) DO UPDATE SET page_id = excluded.page_id, scroll_top = excluded.scroll_top`,
        lessonId, clientId, position.pageId, position.scrollTop,
      );
      return position;
    });
  }
}

export async function notebookRoute(
  notebook: NotebookStore, method: string, route: string, query: URLSearchParams, readBody: () => Promise<unknown>,
): Promise<RouteResult | null> {
  const positionRoute = /^\/lessons\/([^/]+)\/notebook\/position$/.exec(route);
  const revisionRoute = /^\/lessons\/([^/]+)\/notebook\/pages\/([^/]+)\/revisions\/(\d+)$/.exec(route);
  const passageRoute = /^\/lessons\/([^/]+)\/notebook\/pages\/([^/]+)\/passages\/([^/]+)\/history$/.exec(route);
  const match = positionRoute ?? revisionRoute ?? passageRoute;
  if (!match) return null;
  const lessonId = decodeURIComponent(match[1]!);
  const get = method === "GET" || method === "HEAD";
  if (positionRoute && (get || method === "PUT")) {
    const client = parseClientId(query.get("client"));
    const position = get ? notebook.position(lessonId, client) : notebook.savePosition(lessonId, client, parseNotebookPosition(await readBody()));
    return { status: 200, body: { position } };
  }
  if (revisionRoute && get) {
    const pageId = decodeURIComponent(revisionRoute[2]!);
    const revision = Number(revisionRoute[3]);
    const invalid = objectIdCheck(pageId, "pageId");
    if (invalid || !Number.isSafeInteger(revision) || revision < 1) throw new InvalidPayload(invalid ?? "Invalid page revision.");
    return { status: 200, body: { page: notebook.revision(lessonId, pageId, revision) } };
  }
  if (passageRoute && get) {
    const pageId = decodeURIComponent(passageRoute[2]!);
    const blockId = decodeURIComponent(passageRoute[3]!);
    const revision = Number(query.get("revision"));
    const beforeRevision = Number(query.get("beforeRevision") ?? revision);
    const invalid = objectIdCheck(pageId, "pageId") ?? objectIdCheck(blockId, "blockId");
    if (invalid) throw new InvalidPayload(invalid);
    if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(beforeRevision) || beforeRevision < 1 || beforeRevision > revision) {
      throw new InvalidPayload("Invalid passage history revision.");
    }
    return { status: 200, body: notebook.passageHistory(lessonId, pageId, blockId, revision, beforeRevision) };
  }
  return { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
}
