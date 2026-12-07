import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import type {
  CommandReceipt, LessonAsset, LessonEvent, LessonQuestions, LessonSnapshot,
  ServerFrame, SubmitAnswerResult,
} from "@learnt/protocol";
import { WORK_PAUSE_MS } from "../../host/src/workPause.ts";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
const chat = (page: Page) => page.getByRole("region", { name: "Conversation" });

async function startLesson(page: Page, signIn: string, title: string) {
  await page.goto(signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill(title);
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(chat(page).getByTestId("tutor-message")).toHaveCount(1);
  await expect(chat(page).getByTestId("composer")).toHaveAttribute("data-mode", "ready");
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];
  expect(lessonPath).toMatch(/^\/lessons\/[^/]+$/);
  return new URL("/api/v1" + lessonPath, page.url()).href;
}

async function read<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  if (!proof) return;
  await page.screenshot({ path: testInfo.outputPath(name + ".png") });
  await page.waitForTimeout(900);
}

test("S16 replays a committed GPS answer after losing its receipt and event stream", async ({ page, host }, testInfo) => {
  let dropLiveFrames = false;
  let signalRestarted!: () => void;
  const restarted = new Promise<void>((resolve) => { signalRestarted = resolve; });
  const submissions = new Map<number, LessonEvent>();
  await page.routeWebSocket("**/api/v1/events", (socket) => {
    socket.connectToServer().onMessage((message) => {
      const frame = JSON.parse(message.toString()) as ServerFrame;
      if (frame.kind === "event" && frame.event.type === "attempt.submitted") {
        // Both chat and canvas subscribe. The sequence identifies the persisted event.
        if (dropLiveFrames) return;
        submissions.set(frame.event.sequence, frame.event);
      }
      socket.send(message);
    });
  });

  const lesson = await startLesson(page, host.signIn, "How does GPS find my position?");
  const question = page.getByRole("region", { name: "Question", exact: true });
  await expect(question).toContainText("Question 1 of 3");
  const crossings = page.getByRole("button", { name: /^Crossing of Satellite A(?: and Satellite B|, Satellite B and Satellite C) at/ });
  await expect(crossings).toHaveCount(2);
  for (const crossing of await crossings.all()) {
    await crossing.press("Enter");
    await expect(crossing).toHaveAttribute("aria-pressed", "true");
  }
  await expect(question).toContainText("2 candidate marks");

  let committed: CommandReceipt<SubmitAnswerResult> | undefined;
  const bodies: unknown[] = [];
  await page.route(lesson + "/commands", async (route) => {
    const body = route.request().postDataJSON();
    if (body.kind !== "question.submit") return route.continue();
    bodies.push(body);
    if (bodies.length > 1) {
      await restarted;
      return route.continue();
    }

    dropLiveFrames = true;
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok(), await response.text()).toBe(true);
    committed = await response.json();
    await host.stop();
    await route.abort("connectionreset");
  });

  const retryReceipt = page.waitForResponse((response) =>
    response.url() === lesson + "/commands" && response.ok() &&
    response.request().postDataJSON()?.kind === "question.submit");
  const sessionUnavailable = page.waitForEvent("requestfailed", {
    predicate: (request) => request.url() === host.origin + "/api/v1/session",
  });
  await question.getByRole("button", { name: "Check my answer" }).click();
  await expect(chat(page).getByTestId("reconnecting")).toBeVisible();
  await capture(page, testInfo, "gps-reconnecting");
  await sessionUnavailable;
  dropLiveFrames = false;
  await host.restart();
  signalRestarted();
  await expect(chat(page).getByTestId("reconnecting")).toBeHidden();
  expect(await (await retryReceipt).json()).toEqual(committed);
  const solved = question.getByRole("button", { name: "1 Solved on your own" });
  await solved.click();
  await expect(question.getByTestId("answer-result")).toContainText("Correct");
  await expect(question.getByRole("button", { name: "Open attempt 1 as submitted" })).toBeVisible();
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toEqual(bodies[0]);
  const { questions } = await read<LessonQuestions>(page, lesson + "/questions");
  expect(questions.flatMap(({ attempts }) => attempts)).toEqual([committed!.result.attempt]);
  await expect.poll(() => [...submissions.values()]).toEqual([
    expect.objectContaining({ commandId: committed!.commandId, sequence: committed!.sequence, result: committed!.result }),
  ]);
  const { turns } = await read<LessonSnapshot>(page, lesson + "/snapshot");
  expect(turns.map(({ status }) => status)).toEqual(["completed"]);
  await expect(chat(page).getByTestId("tutor-message")).toHaveCount(1);
  await capture(page, testInfo, "gps-recovered");
});

const selection = (draft: Locator) => draft.evaluate((field: HTMLTextAreaElement) =>
  field.value.slice(field.selectionStart, field.selectionEnd));

test("S18 preserves editor focus and selection through a nudge, Keep going, and Reply and resume", async ({ page, host }, testInfo) => {
  const lesson = await startLesson(page, host.signIn, "How do JavaScript loops work?");
  await page.getByRole("tab", { name: "Independent work" }).click();
  const work = page.getByRole("region", { name: "Independent work" });
  await work.getByRole("radio", { name: "Code", exact: true }).check();
  await work.getByRole("textbox", { name: "Learning objective" }).fill("Reason about loop boundaries");
  await work.getByRole("checkbox", { name: "Allow hard pauses" }).check();
  await work.getByRole("button", { name: "Start Watch along" }).click();
  const line = "for (let i = 0; i <= items.length; i++) {";
  const original = line + "\n  log(items[i]);\n}";
  const draft = work.getByRole("textbox", { name: "Code draft" });
  await draft.fill(original);
  await draft.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, field.value.indexOf("\n")));
  expect(await selection(draft)).toBe(line);

  const nudge = work.getByRole("complementary", { name: "Tutor nudge" });
  const pause = work.getByRole("complementary", { name: "Hard pause" });
  await expect(nudge).toContainText("What happens when the index is exactly");
  await expect(draft).toBeFocused();
  await expect(draft).toBeEditable();
  expect(await selection(draft)).toBe(line);
  await nudge.getByRole("button", { name: "Line 1 · Revision 2" }).click();
  await expect(draft).toBeFocused();
  expect(await selection(draft)).toBe(line);
  await nudge.getByRole("button", { name: "Keep going" }).click();
  await expect(nudge).toBeHidden();
  await expect(draft).toBeFocused();
  expect(await selection(draft)).toBe(line);
  await expect(draft).toHaveValue(original);

  const unrelated = original.replace("log", "console.log");
  await draft.fill(unrelated);
  await expect(work.getByText("Saved", { exact: true })).toBeVisible();
  // Allow the production quiet interval to elapse before asserting no pause on an unrelated line.
  await page.waitForTimeout(WORK_PAUSE_MS + 200);
  await expect(pause).toBeHidden();
  const revised = unrelated.replace(/\bi\b/g, "index");
  const revisedLine = revised.split("\n")[0];
  await draft.fill(revised);
  await draft.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, field.value.indexOf("\n")));
  expect(await selection(draft)).toBe(revisedLine);
  await expect(pause).toContainText(revisedLine);
  await expect(draft).toBeFocused();
  await expect(draft).not.toBeEditable();
  expect(await selection(draft)).toBe(revisedLine);
  const paused = await read<LessonSnapshot>(page, lesson + "/snapshot");
  const pausedNote = paused.coaching?.note;
  expect(pausedNote).toMatchObject({ kind: "pause", anchor: { quote: revisedLine } });
  const { objectId, revision } = pausedNote!.anchor;
  await capture(page, testInfo, "coaching-hard-pause");

  const explanation = "The guard breaks before accessing an item at the array length.";
  await pause.getByRole("textbox", { name: "Explanation for the tutor" }).fill(explanation);
  await pause.getByRole("button", { name: "Reply and resume" }).click();
  await expect(pause).toBeHidden();
  await expect(draft).toBeEditable();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(revised);
  expect(await selection(draft)).toBe(revisedLine);
  await expect(chat(page).getByTestId("learner-message").last()).toContainText(explanation);
  await expect(chat(page).getByTestId("tutor-message").last()).toContainText("Your draft is ready to continue.");
  const resumed = await read<LessonSnapshot>(page, lesson + "/snapshot");
  expect(resumed.coaching).toMatchObject({ objectId, note: null });
  expect(resumed.objects.find(({ id }) => id === objectId)).toMatchObject({ revision, text: revised });
});

test.describe("S43 math at 393 CSS pixels", () => {
  test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

  test("submits keyboard math, edits one notebook line, and finds the exact LaTeX after restart", async ({ page, context, host }, testInfo) => {
    const title = "How do I compare rates of change?";
    const lesson = await startLesson(page, host.signIn, title);
    expect(await page.evaluate(() => window.innerWidth)).toBe(393);
    const equation = page.getByRole("dialog", { name: "Equation editor" });
    const keyboard = equation.getByRole("group", { name: "On-screen math keyboard" });
    const key = (name: string) => keyboard.getByRole("button", { name, exact: true });
    await chat(page).getByRole("button", { name: "Math answer", exact: true }).tap();
    await chat(page).getByRole("button", { name: "Equation", exact: true }).tap();
    const latex = equation.getByRole("textbox", { name: "LaTeX", exact: true });
    await expect(latex).toHaveAttribute("inputmode", "none");
    await key("Fraction").tap();
    await expect.poll(() => selection(latex)).toBe("a");
    await key("3").tap();
    await expect(latex).toHaveValue(String.raw`\frac{3}{b}`);
    await expect.poll(() => latex.evaluate((field) => (field as HTMLTextAreaElement).selectionStart)).toBe(7);
    for (const position of [8, 9, 10]) {
      await key("Move cursor right").tap();
      await expect.poll(() => latex.evaluate((field) => (field as HTMLTextAreaElement).selectionStart)).toBe(position);
    }
    await key("Backspace").tap();
    await expect(latex).toHaveValue(String.raw`\frac{3}{}`);
    await expect.poll(() => latex.evaluate((field) => (field as HTMLTextAreaElement).selectionStart)).toBe(9);
    await key("7").tap();
    const fraction = String.raw`\frac{3}{7}`;
    await expect(latex).toHaveValue(fraction);
    await expect(equation.locator(".equation__typeset")).toBeVisible();
    await capture(page, testInfo, "phone-math-keyboard");
    await equation.getByRole("button", { name: "Insert equation" }).tap();
    await chat(page).getByRole("button", { name: "Submit answer" }).tap();
    await expect(chat(page).getByTestId("learner-message").last()).toContainText("You · Math answer");
    const snapshot = await read<LessonSnapshot>(page, lesson + "/snapshot");
    expect(snapshot.messages.find(({ purpose }) => purpose === "math_answer")).toMatchObject({ purpose: "math_answer", text: "$" + fraction + "$" });

    const message = chat(page).getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Create a notebook page for this example.");
    await chat(page).getByRole("button", { name: "Send", exact: true }).tap();
    await expect(chat(page).getByTestId("tutor-message").last()).toContainText("Open Notebook");
    await page.getByRole("button", { name: "Canvas", exact: true }).tap();
    await page.getByRole("button", { name: "Tutor notebook edit" }).tap();
    const notebook = page.getByRole("region", { name: "Lesson notebook" });
    await notebook.getByRole("button", { name: "+ Page" }).tap();
    await notebook.getByRole("textbox", { name: "Page title" }).fill("Rates of change");
    await notebook.getByRole("button", { name: "Save title" }).tap();
    await notebook.getByRole("button", { name: "+ Passage" }).tap();
    const passage = notebook.getByRole("textbox", { name: "Passage", exact: true });
    const lines = ["s=3", "v=3/7", String.raw`a=0\,\mathrm{m/s^2}`];
    const integral = String.raw`\int_{0}^{1} x\,dx`;
    const malformed = String.raw`\frac{3}{`;
    const note = (derivation: string[], integralSource = "") =>
      "A worked example\n\n$$" + derivation.join(String.raw`\\`) + "$$\n\n" +
      "An integral " + integralSource + " and an invalid fraction $" + malformed + "$.";
    const initial = note(lines);
    await passage.fill(initial);
    await passage.evaluate((field: HTMLTextAreaElement, position) => field.setSelectionRange(position, position), initial.indexOf(lines[1]));
    await notebook.getByRole("button", { name: "Equation editor" }).tap();
    await equation.getByRole("button", { name: /^Line 2/ }).tap();
    await expect(equation.getByRole("textbox", { name: "LaTeX for line 2" })).toHaveValue(lines[1]);
    const editedLine = "v=" + fraction;
    await equation.getByRole("textbox", { name: "LaTeX for line 2" }).fill(editedLine);
    await equation.getByRole("button", { name: "Save equation" }).tap();
    const edited = [lines[0], editedLine, lines[2]];
    const revisedPassage = note(edited);
    await expect(passage).toHaveValue(revisedPassage);
    const derivationEnd = revisedPassage.indexOf("$$", revisedPassage.indexOf("$$") + 2) + 2;
    await expect.poll(() => passage.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(derivationEnd);
    await passage.evaluate((field: HTMLTextAreaElement) => {
      const cursor = field.value.indexOf(" and an invalid");
      field.setSelectionRange(cursor, cursor);
    });
    await notebook.getByRole("button", { name: "Equation editor" }).tap();
    await key("Integral").tap();
    await expect(latex).toHaveValue(integral);
    await equation.getByRole("button", { name: "Insert equation" }).tap();
    const saved = note(edited, "$" + integral + "$");
    await expect(passage).toHaveValue(saved);
    await notebook.getByRole("button", { name: "Save passage" }).tap();
    const rendered = notebook.getByRole("region", { name: "Notebook passage" }).filter({ hasText: "A worked example" });
    await expect(rendered.getByText("Invalid equation")).toBeVisible();
    await expect(rendered.locator(".equation__typeset")).toHaveCount(2);

    const restarted = await host.restart();
    const fresh = await context.newPage();
    await fresh.goto(restarted.origin);
    await fresh.getByRole("button", { name: "Find equation" }).tap();
    const search = fresh.getByRole("dialog", { name: "Find equation in library" });
    await search.getByRole("textbox", { name: "Search LaTeX" }).fill(fraction);
    await search.getByRole("button", { name: "Search", exact: true }).tap();
    await search.getByRole("button", { name: title + " · Notebook", exact: true }).tap();
    const reopened = fresh.getByRole("region", { name: "Lesson notebook" });
    await expect(reopened.getByRole("heading", { name: "Rates of change" })).toBeVisible();
    await expect(reopened.getByText("Invalid equation")).toBeVisible();
    await expect(reopened.locator(".equation__typeset")).toHaveCount(2);
    const snapshotAfter = await read<LessonSnapshot>(fresh, lesson + "/snapshot");
    expect(snapshotAfter.messages.find(({ purpose }) => purpose === "math_answer")?.text).toBe("$" + fraction + "$");
    expect(snapshotAfter.notebook?.find((p) => p.title === "Rates of change")?.blocks).toContainEqual(
      expect.objectContaining({ kind: "passage", text: saved }),
    );
    await capture(fresh, testInfo, "phone-math-reopened");
  });
});

// Each page draws a different bar so the rasterized attachments have distinct hashes.
function samplePdf(count: number): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${3 + i * 2} 0 R`).join(" ")}] >>`,
  ];
  for (let i = 0; i < count; i++) {
    const draw = `0.2 0.35 0.65 rg\n40 60 ${30 + i * 14} 32 re f\n`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 180] /Resources << >> /Contents ${4 + i * 2} 0 R >>`,
      `<< /Length ${draw.length} >>\nstream\n${draw}endstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("S44 queues pages 3–5 of a 12-page PDF offline and sends one message with three assets", async ({ page, host }, testInfo) => {
  const lesson = await startLesson(page, host.signIn, "How should I organize a worksheet?");
  await chat(page).getByRole("button", { name: "Add photo" }).click();
  const chooser = page.waitForEvent("filechooser");
  await chat(page).getByRole("button", { name: /^Choose file/ }).click();
  const name = "Worksheet.pdf";
  await (await chooser).setFiles({ name, mimeType: "application/pdf", buffer: samplePdf(12) });
  const picker = page.getByRole("dialog", { name: "Choose PDF pages" });
  await expect(picker).toContainText(name + " · 12 pages");
  await expect(picker.locator("img")).toHaveCount(12);
  await picker.getByRole("textbox", { name: "Page range" }).fill("3–5");
  await expect(picker.getByRole("button", { pressed: true })).toHaveText(["Page 3", "Page 4", "Page 5"]);
  await capture(page, testInfo, "pdf-page-picker");
  await picker.getByRole("button", { name: "Add 3 pages" }).click();
  await expect(picker).toBeHidden();
  const attachments = chat(page).getByRole("list", { name: "Attachments" });
  await expect(attachments.getByRole("listitem")).toHaveCount(3);
  const prompt = "Help me compare these three pages.";
  await chat(page).getByRole("textbox", { name: "Message", exact: true }).fill(prompt);

  await host.stop();
  await expect(chat(page).getByTestId("reconnecting")).toBeVisible();
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(chat(page).getByText("Attachment will send when learnt reconnects.")).toBeVisible();
  await expect(chat(page).getByTestId("learner-message")).toHaveCount(1);
  await capture(page, testInfo, "pdf-queued-offline");

  await host.restart();
  await expect(chat(page).getByTestId("reconnecting")).toBeHidden();
  await expect(attachments).toBeHidden();
  const delivered = chat(page).getByTestId("learner-message").filter({ hasText: prompt });
  await expect(delivered).toHaveCount(1);
  await expect(chat(page).getByTestId("tutor-message")).toHaveCount(2);
  const snapshot = await read<LessonSnapshot>(page, lesson + "/snapshot");
  const messages = snapshot.messages.filter(({ author, text }) => author === "learner" && text === prompt);
  expect(messages).toHaveLength(1);
  const message = messages[0];
  const pages = [3, 4, 5];
  expect(message.attachments?.map(({ page }) => page)).toEqual(pages);
  const { assets } = await read<{ assets: LessonAsset[] }>(page, lesson + "/assets");
  expect(assets.map(({ page }) => page).sort()).toEqual(pages);
  expect(new Set(assets.map(({ hash }) => hash)).size).toBe(3);
  for (const asset of assets) {
    expect(asset.references).toContainEqual(expect.objectContaining({ kind: "message", id: message.id }));
  }
  await page.getByRole("button", { name: "Assets", exact: true }).click();
  const files = page.getByRole("dialog", { name: "Lesson assets" }).getByRole("list", { name: "Files" });
  await expect(files.getByRole("listitem")).toHaveCount(3);
  for (const number of pages) await expect(files.getByText(`${name} · page ${number}`, { exact: true })).toBeVisible();
  await capture(page, testInfo, "pdf-delivered-assets");
});
