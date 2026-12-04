import sharp from "sharp";
import {
  layoutObjects, placedBounds, MAX_PRACTICE_ANSWER, MAX_PRACTICE_CARDS, MAX_PRACTICE_MARKS, REVEAL_ORDERS,
  WORLD_LIMIT, practiceAnswerError, type CanvasObject, type LessonEvent, type PracticeChoice,
  type PracticeDownload, type PracticeQuestion, type PracticeUpload,
} from "@learnt/protocol";
import type { AssetStore } from "./assets.ts";
import type { CanvasStore } from "./canvas.ts";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload } from "./protocol.ts";
import { toQuestion, type QuestionStore } from "./questions.ts";
import { CommandRejected, newId, payloadHash, toMessage, type Store } from "./store.ts";
import type { StudyStore } from "./study.ts";

const MAX_DOWNLOAD_BYTES = 24 * 1024 * 1024;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const invalid = () => new InvalidPayload("Invalid offline practice request.");

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function string(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || !value.trim()) throw invalid();
  return value;
}

function id(value: unknown): string {
  const text = string(value, 128);
  if (!ID.test(text)) throw invalid();
  return text;
}

function version(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw invalid();
  return value;
}

function parseUpload(body: unknown): PracticeUpload {
  const data = fields(body);
  const answer = fields(data.answer);
  const revealOrder = data.revealOrder as PracticeUpload["revealOrder"];
  if (!REVEAL_ORDERS.includes(revealOrder)) throw invalid();
  const answeredAt = string(data.answeredAt, 24);
  if (!Number.isFinite(Date.parse(answeredAt)) || new Date(answeredAt).toISOString() !== answeredAt) throw invalid();
  const common = {
    attemptId: id(data.attemptId), downloadId: id(data.downloadId), cardId: id(data.cardId),
    questionVersion: version(data.questionVersion), answeredAt, revealOrder,
  };
  if (typeof answer.text === "string" && !("marks" in answer)) {
    return { ...common, answer: { text: string(answer.text, MAX_PRACTICE_ANSWER).trim() } };
  }
  if (!Array.isArray(answer.marks) || answer.marks.length > MAX_PRACTICE_MARKS || "text" in answer) throw invalid();
  const marks = answer.marks.map((value: unknown) => {
    const { x, y } = fields(value);
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)
      || Math.abs(x) > WORLD_LIMIT || Math.abs(y) > WORLD_LIMIT) throw invalid();
    return { x, y };
  });
  return { ...common, answer: { marks } };
}

type DownloadItem = { cardId: string; version: number; lessonId: string; questionId: string; explanation: string };

const xml = (text: string) => text.replace(/[<>&"'\x00-\x08\x0b\x0c\x0e-\x1f]/g,
  (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? "");

async function diagram(objects: CanvasObject[], assets: Record<string, string>): Promise<PracticeQuestion["diagram"]> {
  const placed = layoutObjects(objects);
  if (!placed.length) return undefined;
  const boxes = placed.map(placedBounds);
  const left = Math.min(...boxes.map((o) => o.x));
  const top = Math.min(...boxes.map((o) => o.y));
  const width = Math.max(...boxes.map((o) => o.x + o.width)) - left;
  const height = Math.max(...boxes.map((o) => o.y + o.height)) - top;
  const side = Math.max(width + 48, (height + 48) * 1.5);
  const bounds = { x: left + (width - side) / 2, y: top + (height - side / 1.5) / 2, width: side, height: side / 1.5 };
  const stroke = side / 400;
  const shapes = placed.map((o) => {
    const box = `x="${o.x}" y="${o.y}" width="${o.width}" height="${o.height}"`;
    const cx = o.x + o.width / 2;
    const cy = o.y + o.height / 2;
    const label = o.text ? `<text x="${o.x}" y="${o.y + side / 43}" fill="#203238" stroke="none">${xml(o.text.slice(0, 400))}</text>` : "";
    if (o.kind === "image" && o.assetHash) return `<image ${box} href="${assets[o.assetHash]}" preserveAspectRatio="none"/>`;
    if (o.kind === "ring" || o.kind === "ellipse") {
      return `<ellipse cx="${cx}" cy="${cy}" rx="${o.width / 2}" ry="${o.height / 2}"/>${label}`;
    }
    if (o.kind === "rect") return `<rect ${box}/>${label}`;
    if (o.kind === "text") return label;
    const points = o.ends ?? (o.points ?? []).map((p) => ({ x: o.x + p.x, y: o.y + p.y }));
    return `<polyline points="${points.map((p) => `${p.x},${p.y}`).join(" ")}"/>${label}`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}">
    <rect x="${bounds.x}" y="${bounds.y}" width="${bounds.width}" height="${bounds.height}" fill="#f4f8f7"/>
    <g fill="none" stroke="#32695d" stroke-width="${stroke}" font-family="sans-serif" font-size="${side / 43}">${shapes}</g></svg>`;
  const image = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
  return { bounds, uri: `data:image/jpeg;base64,${image.toString("base64")}` };
}

export class OfflinePractice {
  constructor(
    private readonly store: Store,
    private readonly canvas: CanvasStore,
    private readonly questions: QuestionStore,
    private readonly assets: AssetStore,
    private readonly study: StudyStore,
    private readonly fingerprint: string,
  ) {}

  private get db() { return this.store.db; }

  choices(rawGoal: string | null, goalId: string | null): { goal: string; cards: PracticeChoice[] } {
    const plan = goalId ? this.study.plan(id(goalId), { includeDeleted: true }) : null;
    if (plan?.archivedAt) throw new CommandRejected("goal_archived", "Choose an active goal.", 409);
    const goal = plan?.title ?? string(rawGoal, 200).trim();
    const terms = [...new Set(goal.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
    const skills = new Set(plan?.items.map((item) => item.skillId));
    const cards = this.db.all(`SELECT q.*, b.id AS card_id, l.title,
        (SELECT json_extract(a.result_json, '$.correct') FROM attempts a
         WHERE a.question_id = q.id AND json_extract(a.result_json, '$.status') <> 'ungraded'
         ORDER BY a.number DESC LIMIT 1) AS last_correct,
        (SELECT MAX(a.submitted_at) FROM attempts a
         WHERE a.question_id = q.id AND json_extract(a.result_json, '$.status') <> 'ungraded') AS last_attempt
      FROM bank_cards b JOIN questions q ON q.id = b.question_id AND q.version = b.question_version
      JOIN lessons l ON l.id = b.lesson_id ORDER BY b.created_at DESC`);
    const ranked = cards.map((row) => {
      const question = toQuestion(row);
      const words = new Set(`${row.title} ${question.skill.label} ${question.topic ?? ""} ${question.prompt}`
        .toLowerCase().match(/[\p{L}\p{N}]{2,}/gu));
      const match = terms.filter((word) => words.has(word)).length + (skills.has(question.skill.id) ? 100 : 0);
      const need = row.last_correct === 0 ? 2 : row.last_correct === null ? 1 : 0;
      return { row, match, need };
    });
    ranked.sort((a, b) => b.match - a.match || b.need - a.need
      || String(a.row.last_attempt ?? "").localeCompare(String(b.row.last_attempt ?? "")));
    const matches = ranked.filter((entry) => entry.match > 0).length;
    return { goal, cards: ranked.map(({ row }, i) => this.choice(row, i < Math.min(5, matches))) };
  }

  private choice(row: Row, suggested: boolean): PracticeChoice {
    const q = toQuestion(row);
    return { cardId: String(row.card_id), version: q.version, prompt: q.prompt, skill: q.skill.label, lesson: String(row.title), suggested };
  }

  private material(row: Row) {
    const q = toQuestion(row);
    const objects = this.canvas.objectsAtIn(q.lessonId, Number(row.sequence)).filter((o) => o.kind !== "mark");
    return { q, objects, explanation: this.questions.practiceExplanation(row, objects) };
  }

  async download(body: unknown): Promise<PracticeDownload> {
    const data = fields(body);
    const goal = string(data.goal, 200).trim();
    if (!Array.isArray(data.cards) || data.cards.length < 1 || data.cards.length > MAX_PRACTICE_CARDS) throw invalid();
    const selection = data.cards.map((raw: unknown) => {
      const card = fields(raw);
      return { cardId: id(card.cardId), version: version(card.version) };
    });
    if (new Set(selection.map((card) => card.cardId)).size !== selection.length) throw invalid();

    const pack: PracticeDownload = { id: newId("download"), fingerprint: this.fingerprint, goal, questions: [], assets: {} };
    const items: DownloadItem[] = [];
    let bytes = 0;
    const count = (added: number) => {
      bytes += added;
      if (bytes > MAX_DOWNLOAD_BYTES) throw new CommandRejected("download_too_large", "Choose fewer cards for this download.", 413);
    };
    for (const card of selection) {
      const row = this.db.get(`SELECT q.*, b.id AS card_id, l.title FROM bank_cards b
        JOIN questions q ON q.id = b.question_id AND q.version = b.question_version
        JOIN lessons l ON l.id = b.lesson_id WHERE b.id = ? AND b.question_version = ?`, card.cardId, card.version);
      if (!row) throw new CommandRejected("card_not_found", "A selected card changed or was removed. Prepare the selection again.", 409);
      const { q, objects, explanation } = this.material(row);
      const attachments = q.turnId ? this.db.all("SELECT * FROM messages WHERE turn_id = ? ORDER BY position", q.turnId)
        .flatMap((message) => toMessage(message).attachments ?? []) : [];
      const references = new Map(attachments.map((asset) => [asset.hash, { name: asset.name, hash: asset.hash }]));
      for (const object of objects) {
        const hash = object.assetHash;
        if (hash && !references.has(hash)) references.set(hash, { hash, name: object.text || "Diagram image" });
      }
      for (const hash of references.keys()) {
        if (pack.assets[hash]) continue;
        const preview = await this.assets.preview(this.assets.get(hash), 1400);
        const uri = `data:${preview.mimeType};base64,${preview.data}`;
        count(uri.length);
        pack.assets[hash] = uri;
      }
      const image = await diagram(objects, pack.assets);
      count(image?.uri.length ?? 0);
      pack.questions.push({
        ...this.choice(row, false), kind: q.kind, ...(q.criteria.kind === "numeric" && q.criteria.unit ? { unit: q.criteria.unit } : {}),
        explanation, criteria: q.criteria, objects, diagram: image, assets: [...references.values()],
      });
      items.push({ ...card, questionId: q.id, lessonId: q.lessonId, explanation });
    }
    this.db.write(() => {
      this.db.run("INSERT INTO practice_downloads (id, items_json, created_at) VALUES (?, ?, ?)", pack.id, JSON.stringify(items), utcnow());
    });
    return pack;
  }

  upload(body: unknown): { receipt: { attemptId: string }; events: LessonEvent[] } {
    const upload = parseUpload(body);
    const digest = payloadHash("practice.attempt", { ...upload });
    return this.db.write(() => {
      const receipt = { attemptId: upload.attemptId };
      if (this.store.existingReceipt(upload.attemptId, digest)) return { receipt, events: [] };
      const download = this.db.get("SELECT items_json FROM practice_downloads WHERE id = ?", upload.downloadId);
      const item = download && (JSON.parse(String(download.items_json)) as DownloadItem[])
        .find((entry) => entry.cardId === upload.cardId && entry.version === upload.questionVersion);
      if (!item) throw new CommandRejected("download_missing", "This question version doesn't belong to the download.", 404);
      const row = this.db.get("SELECT * FROM questions WHERE id = ? AND version = ? AND lesson_id = ?",
        item.questionId, item.version, item.lessonId);
      if (!row) throw new CommandRejected("question_not_found", "The downloaded question is missing from this library.", 404);
      const { q, objects } = this.material(row);
      const error = practiceAnswerError({ kind: q.kind }, upload.answer);
      if (error) throw new InvalidPayload(error);
      const events = this.questions.recordOfflineIn(row, objects, item.explanation, upload);
      this.store.saveReceipt(upload.attemptId, item.lessonId, "practice.attempt", digest, {
        commandId: upload.attemptId, lessonId: item.lessonId, sequence: events.at(-1)!.sequence, result: receipt,
      });
      return { receipt, events };
    });
  }
}
