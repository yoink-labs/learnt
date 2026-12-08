import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_PRACTICE_ANSWER, newCommandId, OPEN_TEXT_PRACTICE_V1, PracticeShelf, practicePending, practiceRemaining, REVEAL_ORDER_LABEL,
  type HostApi, type PracticeChoice, type SavedPractice,
} from "@learnt/protocol";
import { Database } from "./db.ts";
import { ensureLaunchDir } from "./launchFile.ts";
import { diagramDescription, proseBlock, terminalText, textBlock } from "./terminalView.ts";

export const PRACTICE_HELP = `  :practice [goal]  List downloads or prepare saved cards for a goal
  :download <n …>   Download the selected card numbers
  :practice-open <n>  Open a download and show its next question
  :practice-answer <answer>  Save a written answer, number, choice number, or diagram marks such as 360,260 160,200 (or none)
  :practice-answer  Enter a multiline open response, then :save or :cancel
  :practice-reveal  Reveal the prepared explanation
  :practice-next    Finish the question and move on
  :practice-sync    Retry sending finished answers to the Mac
  :practice-feedback <n>  Get feedback for question n in a completed download
  :practice-remove <n>  Remove a download after its answers sync
  :practice-image <n>   Save a reference image beside the terminal cache`;

const file = (dataDir: string) => join(dataDir, "terminal", "offline-practice.sqlite3");

export function hasTerminalPractice(dataDir: string): boolean {
  return existsSync(file(dataDir));
}

function localPractice(dataDir: string) {
  const path = file(dataDir);
  function access<T>(run: (db: Database) => T): T {
    ensureLaunchDir(join(dataDir, "terminal"));
    const db = new Database(path);
    try {
      chmodSync(path, 0o600);
      db.conn.exec("CREATE TABLE IF NOT EXISTS downloads (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)");
      return run(db);
    } finally {
      db.close();
    }
  }
  const read = (db: Database): SavedPractice[] => JSON.parse(String(db.get("SELECT body FROM downloads WHERE id = 1")?.body ?? "[]"));
  return new PracticeShelf({
    load: async () => access(read),
    update: async (change) => access((db) => db.write(() => {
      const next = change(read(db));
      db.run("INSERT INTO downloads VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body", JSON.stringify(next));
      return next;
    })),
  });
}

export function terminalPractice(dataDir: string, connect: () => Promise<HostApi>, write: (text: string) => void) {
  const shelf = localPractice(dataDir);
  let prepared: { goal: string; cards: PracticeChoice[] } | undefined;
  let selected: string | undefined;
  let draft: { downloadId: string; cardId: string; lines: string[] } | undefined;

  function display(pack: SavedPractice) {
    const question = practiceRemaining(pack)[0];
    if (!question) {
      write(practicePending(pack) ? "Practice complete. Answers are waiting to sync." : "Practice complete. All answers synced.");
      for (const [index, q] of pack.download.questions.entries()) {
        const progress = pack.progress[q.cardId]!;
        const upload = progress.upload!;
        write(proseBlock(`Question ${index + 1}`, q.prompt));
        write(REVEAL_ORDER_LABEL[upload.revealOrder]);
        if (q.kind !== "open_text" || !("text" in upload.answer)) continue;
        write(textBlock("Your answer", upload.answer.text.replaceAll("\t", "    ")));
        if (progress.feedback) write(proseBlock("Tutor feedback", progress.feedback));
        else if (progress.synced) write(`Use :practice-feedback ${index + 1} to ask for tutor feedback.`);
      }
      return;
    }
    write(proseBlock(terminalText(pack.download.goal), question.prompt));
    if (question.objects.length) write(diagramDescription(question.objects, null));
    if (question.assets.length) write(question.assets.map((asset, i) => `Image ${i + 1}: ${terminalText(asset.name)}`).join("\n"));
    const progress = pack.progress[question.cardId];
    if (question.criteria.kind === "single_choice") {
      write(question.criteria.options.map((option, i) => textBlock(`  ${i + 1}.`, option)).join("\n"));
      if (!progress?.upload) write("Use :practice-answer with one option number.");
    }
    if (progress?.revealed && question.explanation !== null) write(proseBlock("Explanation", question.explanation));
    if (progress?.upload) write(`Answer saved on this device. ${REVEAL_ORDER_LABEL[progress.upload.revealOrder]}.`);
  }

  async function sync(quiet = false) {
    if (quiet && !hasTerminalPractice(dataDir)) return;
    await shelf.load();
    if (!shelf.snapshot()?.some((pack) => practicePending(pack))) {
      if (!quiet) write("No answers are waiting to sync.");
      return;
    }
    const api = await connect();
    const { fingerprint } = await api.session();
    if (!fingerprint) throw new Error("The Mac did not identify this library.");
    await shelf.sync(async () => (await api.session()).fingerprint, api.practiceUpload);
    const remaining = shelf.snapshot()?.reduce((n, p) => n + practicePending(p), 0) ?? 0;
    if (!quiet || !remaining) write(remaining ? `${remaining} answers remain on this device. Finish each question and reconnect to its Mac.` : "All answers synced.");
  }

  async function command(verb: string | undefined, arg: string, line: string): Promise<boolean> {
    if (draft) {
      if (line === ":cancel") {
        draft = undefined;
        write("Answer draft discarded.");
        return true;
      }
      if (line !== ":save") {
        if (draft.lines.join("\n").length + line.length + Number(draft.lines.length > 0) > MAX_PRACTICE_ANSWER) {
          throw new Error("This answer is too long. Save the entered lines or use :cancel to start again.");
        }
        draft.lines.push(line);
        return true;
      }
      verb = ":practice-answer";
    }
    if (verb !== ":practice" && verb !== ":download" && !verb?.startsWith(":practice-")) return false;
    if (verb === ":practice-sync") {
      await sync();
      return true;
    }
    await shelf.load();
    const packs = shelf.snapshot() ?? [];
    if (verb === ":practice") {
      if (!arg) {
        write(packs.length ? packs.map((p, i) => `${i + 1}. ${terminalText(p.download.goal)} · ${practiceRemaining(p).length} remaining · ${practicePending(p)} pending`).join("\n") : "No practice downloads on this device.");
      } else {
        prepared = await (await connect()).practiceChoices(arg, undefined, OPEN_TEXT_PRACTICE_V1, true);
        write(prepared.cards.length ? prepared.cards.map((c, i) => proseBlock(`Card ${i + 1}${c.suggested ? " (suggested)" : ""}`, c.prompt)).join("\n") : "Save questions to the question bank first.");
        if (prepared.cards.length) write("Use :download with the card numbers you want.");
      }
      return true;
    }
    if (verb === ":download") {
      const selectedCards = [...new Set(arg.split(/\s+/))].map((n) => prepared?.cards[Number(n) - 1]);
      if (!prepared || selectedCards.some((card) => !card)) throw new Error("Prepare questions with :practice <goal>, then use :download with their numbers.");
      const api = await connect();
      const download = await api.practiceDownload(prepared.goal, selectedCards.map((card) => ({ cardId: card!.cardId, version: card!.version })), OPEN_TEXT_PRACTICE_V1, true);
      await shelf.add(download);
      selected = download.id;
      display(shelf.snapshot()!.find((pack) => pack.download.id === download.id)!);
      return true;
    }
    if (verb === ":practice-open" || verb === ":practice-remove") {
      const pack = packs[Number(arg) - 1];
      if (!pack) throw new Error("Use :practice to list downloads and their numbers.");
      if (verb === ":practice-open") {
        selected = pack.download.id;
        display(pack);
      } else {
        await shelf.remove(pack.download.id);
        if (selected === pack.download.id) selected = undefined;
        write("Download removed.");
      }
      return true;
    }
    const pack = packs.find((p) => p.download.id === selected);
    const question = pack && practiceRemaining(pack)[0];
    if (draft && (pack?.download.id !== draft.downloadId || question?.cardId !== draft.cardId || pack.progress[draft.cardId]?.upload)) {
      throw new Error("This question changed while you were writing. Use :cancel to leave the editor.");
    }
    if (!pack) throw new Error("Open a download with :practice-open first.");
    if (verb === ":practice-feedback") {
      if (question) throw new Error("Finish the download before asking for feedback.");
      const target = /^[1-9]\d*$/.test(arg) ? pack.download.questions[Number(arg) - 1] : undefined;
      if (target?.kind !== "open_text") throw new Error("Choose an open response by its question number.");
      const progress = pack.progress[target.cardId];
      if (progress?.feedback) {
        write(proseBlock("Tutor feedback", progress.feedback));
        return true;
      }
      await shelf.requestFeedback(pack, target.cardId, async (downloadId, attemptId) => {
        const api = await connect();
        if ((await api.session()).fingerprint !== pack.download.fingerprint) {
          throw new Error("Reconnect to the Mac for this download to get feedback.");
        }
        return api.practiceFeedback(downloadId, attemptId);
      });
      write(proseBlock("Tutor feedback", shelf.snapshot()!.find((p) => p.download.id === selected)!.progress[target.cardId]!.feedback!));
      return true;
    }
    if (!question) throw new Error("Use :practice-open to open an unfinished download.");
    switch (verb) {
      case ":practice-reveal":
        if (question.explanation === null) throw new Error("This question has no saved explanation.");
        await shelf.reveal(pack.download.id, question.cardId);
        break;
      case ":practice-answer": {
        if (question.kind === "single_choice") {
          const choices = /^\d+$/.test(arg) ? [Number(arg) - 1] : [];
          await shelf.answer(pack.download.id, question, newCommandId(), { choices });
        } else if (question.kind !== "diagram_selection") {
          if (question.kind === "open_text" && !arg && !draft) {
            if (pack.progress[question.cardId]?.upload) throw new Error("This answer is already saved. Use :practice-next to continue.");
            draft = { downloadId: pack.download.id, cardId: question.cardId, lines: [] };
            write("Enter your answer. Use :save on its own line to save or :cancel to discard.");
            return true;
          }
          const answer = draft ? draft.lines.join("\n")
            : question.kind === "open_text" ? line.replace(/^\s*:practice-answer\s?/, "") : arg;
          await shelf.answer(pack.download.id, question, newCommandId(), { text: answer });
          draft = undefined;
        } else {
          const marks = arg === "none" ? [] : arg.split(/\s+/).map((pair) => {
            const [x, y, extra] = pair.split(",");
            if (!x || !y || extra !== undefined) throw new Error("Use x,y pairs separated by spaces or enter none.");
            return { x: Number(x), y: Number(y) };
          });
          await shelf.answer(pack.download.id, question, newCommandId(), { marks });
        }
        break;
      }
      case ":practice-next":
        if (!pack.progress[question.cardId]?.upload) throw new Error("Save an answer first.");
        await shelf.finish(pack.download.id, question.cardId);
        await sync(true).catch(() => {});
        break;
      case ":practice-image": {
        const asset = question.assets[Number(arg) - 1];
        if (!asset) throw new Error("Choose an image number from the current question.");
        const output = join(dataDir, "terminal", `${asset.hash}.jpg`);
        writeFileSync(output, Buffer.from(pack.download.assets[asset.hash]!.split(",")[1]!, "base64"), { flag: "wx", mode: 0o600 });
        write(`Saved image to ${output}`);
        return true;
      }
      default:
        throw new Error("Unknown practice command. Use :help.");
    }
    display(shelf.snapshot()!.find((p) => p.download.id === selected)!);
    return true;
  }

  return { command, sync };
}
