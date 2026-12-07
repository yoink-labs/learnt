import { expect, type Page } from "@playwright/test";
import type { CanvasObject, ReadingUpdate } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const lesson = "How do I add fractions?";
const questionAsk = "Why do both fractions need the same-sized pieces?";
const otherLesson = "Why does a compass point north?";
const openingReply = "To add fractions, both parts have to count the same size of piece";
const conversation = (page: Page) => page.getByRole("region", { name: "Conversation" });
const card = (page: Page) => page.getByRole("region", { name: "Question", exact: true });
const transcript = (page: Page) => conversation(page).locator(".msg__bubble, .msg__text");
const home = (page: Page) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home", exact: true });
const lessonLink = (page: Page, title: string) => page.getByRole("main").getByRole("link", { name: title });

async function startLesson(page: Page, question: string) {
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill(question);
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(conversation(page).getByTestId("learner-message")).toContainText(question);
  await expect(conversation(page).getByTestId("tutor-message")).toHaveCount(1);
}

const selectionOf = (input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd];

test("discusses the selected saved code run and keeps both references on reopen", async ({ page, host }, testInfo) => {
  const title = "How do I test a JavaScript function?";
  await page.goto(host.signIn);
  await startLesson(page, title);
  const workTab = page.getByRole("tab", { name: "Independent work", exact: true });
  await workTab.click();
  const work = page.getByRole("region", { name: "Independent work" });
  await work.getByRole("radio", { name: "Code", exact: true }).check();
  await work.getByRole("textbox", { name: "Learning objective" }).fill("Check that add returns the sum");
  await work.getByRole("button", { name: "Start Watch along" }).click();
  await work.getByRole("button", { name: "Watch along on" }).click();
  const draft = work.getByRole("textbox", { name: "Code draft" });
  await draft.fill("function add(a, b) { return a - b; }");
  const tests = work.locator("summary").filter({ hasText: /^Tests/ });
  await tests.click();
  await work.getByRole("textbox", { name: "JavaScript tests" }).fill('test("adds positives", () => assert.equal(add(2, 3), 5));');
  const run = work.getByRole("button", { name: "Run code and tests", exact: true });
  const history = work.getByLabel("Code run history");
  await run.click();
  await expect(history.getByRole("status")).toHaveText("Failed · Revision 2");
  await draft.fill("function add(a, b) { return a + b; }");
  await run.click();
  await expect(history.getByRole("status")).toHaveText("Passed · Revision 3");
  await tests.click();

  const chat = conversation(page);
  const input = chat.getByRole("textbox", { name: "Message", exact: true });
  const selection = history.getByRole("combobox", { name: "Saved code attempt" });
  const askAbout = async (index: number, status: string, question: string) => {
    await selection.selectOption({ index });
    await history.getByRole("button", { name: "Discuss this run" }).click();
    await expect(input).toBeFocused();
    await expect(chat.locator(".composer__preview")).toContainText(status);
    await expect(chat.getByRole("button", { name: "Math answer" })).toHaveCount(0);
    await input.fill(question);
    if (index === 1 && process.env.LEARNT_E2E_PROOF === "1") {
      await page.screenshot({ path: testInfo.outputPath("selected-code-run.png"), scale: "css" });
      await page.waitForTimeout(800);
    }
    await input.press("Enter");
    await expect(chat.getByTestId("learner-message").last()).toContainText(status);
    await expect(chat.getByTestId("tutor-message").last()).toContainText(status);
    if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(800);
  };

  await askAbout(1, "Revision 2 · Failed", "Why did the test fail on this run?");
  await askAbout(0, "Revision 3 · Passed", "What changed in this run?");
  await expect(input).toHaveValue("");
  const followUp = "What should I test next?";
  const followUpRange = [followUp.length - 1, followUp.length];
  await input.fill(followUp);
  await input.press("Shift+ArrowLeft");
  await home(page).click();
  await lessonLink(page, title).click();
  await expect(input).toHaveValue(followUp);
  await expect.poll(() => input.evaluate(selectionOf)).toEqual(followUpRange);
  await expect(chat.getByTestId("learner-message").filter({ hasText: "Why did the test fail on this run?" }))
    .toContainText("Revision 2 · Failed");
  await expect(chat.getByTestId("learner-message").filter({ hasText: "What changed in this run?" }))
    .toContainText("Revision 3 · Passed");
  await workTab.click();
  await selection.selectOption({ index: 1 });
  await expect(history.getByLabel("Submitted code")).toHaveText("function add(a, b) { return a - b; }");
  await expect(history.getByLabel("Run output")).toContainText("FAIL · adds positives");
  await history.getByRole("button", { name: "Discuss this run" }).click();
  await expect(input).toBeFocused();
  await expect(chat.locator(".composer__preview")).toContainText("Revision 2 · Failed");
  await expect.poll(() => input.evaluate(selectionOf)).toEqual(followUpRange);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.waitForTimeout(1200);
    await page.close();
  }
});

test("a tutor detour stays optional and returning restores the learner's draft selection", async ({ page, host }) => {
  await page.goto(host.signIn);
  await startLesson(page, lesson);
  const parentUrl = page.url();
  const chat = conversation(page);
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  const topic = "How do ratios scale a recipe?";
  await composer.fill(`Tangent: ${topic}`);
  await composer.press("Enter");
  await expect(chat.getByTestId("tutor-message").last()).toContainText("I made a linked lesson");
  const detour = chat.getByRole("link", { name: `${topic} Optional detour` });
  await expect(detour).toBeVisible();
  await expect(page).toHaveURL(parentUrl);
  const draft = "Back to fractions: what if the denominators match?";
  await composer.fill(draft);
  await composer.press("Shift+ArrowLeft");
  const range = [draft.length - 1, draft.length];
  await detour.click();
  await expect(chat.getByText("Current exploration")).toBeVisible();
  await expect(page).not.toHaveURL(parentUrl);
  await expect(composer).toHaveValue("");
  expect(await composer.evaluate(selectionOf)).toEqual([0, 0]);
  await chat.getByRole("button", { name: "Save tangent & return", exact: true }).click();
  await expect(page).toHaveURL(parentUrl);
  await expect(composer).toHaveValue(draft);
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual(range);
  await expect(chat.getByRole("link", { name: `${topic} Saved` })).toBeVisible();
});

test("asks the tutor about an annotated diagram crop", async ({ page, host }, testInfo) => {
  const recording = process.env.LEARNT_E2E_PROOF === "1";
  await page.goto(host.signIn);
  await startLesson(page, "How can two distance rings locate a receiver?");
  const path = `${host.origin}/api/v1${new URL(page.url()).hash.slice(1)}/commands`;
  const add = async (objectId: string, object: Record<string, unknown>) => {
    const response = await page.request.post(path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), kind: "object.create", objectId, object },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await add("north-ring", { kind: "ring", x: 45, y: 215, width: 240, height: 240, text: "Satellite A" });
  await add("east-ring", { kind: "ring", x: 195, y: 215, width: 240, height: 240, text: "Satellite B" });
  await add("candidate-mark", { kind: "mark", x: 228, y: 417, width: 24, height: 24 });
  await add("candidate-label", { kind: "text", anchorId: "east-ring", x: 105, y: 245, width: 120, height: 32, text: "Candidate fix" });
  await add("candidate-arrow", { kind: "arrow", x: 252, y: 429, width: 65, height: 35,
    points: [{ x: 65, y: 35 }, { x: 0, y: 0 }], toId: "candidate-mark" });
  await add("learner-stroke", { kind: "pen", x: 214, y: 406, width: 50, height: 50,
    points: [{ x: 3, y: 17 }, { x: 13, y: 4 }, { x: 28, y: 0 }, { x: 44, y: 11 }, { x: 49, y: 27 }, { x: 39, y: 43 }, { x: 22, y: 49 }, { x: 7, y: 38 }, { x: 3, y: 17 }] });
  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  await expect(canvas.locator('[data-object-id="candidate-arrow"]')).toBeVisible();
  if (recording) await page.waitForTimeout(900); // Hold the starting diagram for playback.
  const composer = conversation(page).getByRole("textbox", { name: "Message", exact: true });
  const question = "What does the arrow point to in this diagram?";
  await composer.fill(question);
  await composer.press("Shift+ArrowLeft");
  const range = [question.length - 1, question.length];
  await canvas.locator('[data-object-id="candidate-arrow"]').focus();
  await canvas.getByRole("button", { name: "Ask about this" }).click();
  await expect(composer).toBeFocused();
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual(range);
  if (recording) await page.waitForTimeout(1600);
  await composer.press("Enter");
  await expect(conversation(page).getByTestId("tutor-message").last()).toContainText(
    "The arrow points to the candidate mark where the two distance rings cross.",
  );
  if (recording) {
    await page.screenshot({ path: testInfo.outputPath("annotated-diagram.png") });
    await page.waitForTimeout(2200);
    await page.close();
  }
});

test("a pending send clears its draft after the same tab reopens the lesson", async ({ page, host }) => {
  await page.goto(host.signIn);
  await startLesson(page, lesson);
  const composer = conversation(page).getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Check the units");
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/commands", async route => {
    if (route.request().postDataJSON()?.text === "Check the units") {
      arrived.resolve();
      await release.promise;
    }
    await route.continue();
  });
  await composer.press("Enter");
  try {
    await arrived.promise;
    await home(page).click();
    await lessonLink(page, lesson).click();
    await expect(composer).toHaveValue("Check the units");
  } finally {
    release.resolve();
  }
  await expect(composer).toHaveValue("");
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual([0, 0]);
});

test("a related opening answers from prior work and offers an explicit resume", async ({ page, context, host }, testInfo) => {
  await page.goto(host.signIn);
  await startLesson(page, lesson);
  const sourceUrl = page.url();
  const chat = conversation(page);
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  await card(page).getByRole("textbox", { name: "Your answer", exact: true }).fill("12");
  await card(page).getByRole("button", { name: "Check my answer" }).click();
  await expect(card(page).getByText("Question 2 of 2 · typed answer")).toBeVisible();
  await composer.fill("I got twelve on my own.");
  await composer.press("Enter");
  await expect(chat.getByTestId("tutor-message")).toHaveCount(2);
  const sourceMessage = await chat.getByTestId("learner-message").last().getAttribute("data-message-id");
  const sourceDraft = "My next step is to add the numerators.";
  await composer.fill(sourceDraft);
  await composer.press("Shift+ArrowLeft");
  const sourceRange = [sourceDraft.length - 1, sourceDraft.length];

  const sourceApi = `${host.origin}/api/v1${new URL(sourceUrl).hash.slice(1)}`;
  for (const [index, text] of ["Equal pieces", "Common denominator"].entries()) {
    const result = await page.request.post(`${sourceApi}/commands`, {
      headers: { Origin: host.origin },
      data: {
        commandId: crypto.randomUUID(), kind: "object.create",
        object: { kind: "rect", x: 64, y: 64 + index * 96, width: 155, height: 62, text },
      },
    });
    expect(result.ok(), await result.text()).toBe(true);
  }
  const selected = (client: Page) => client.locator(".cobj--selected");
  const select = async (client: Page, label: string) => {
    const object = client.getByRole("button", { name: `Box, “${label}”`, exact: true });
    const id = await object.getAttribute("data-object-id");
    const saved = client.waitForResponse((response) => response.ok() && response.request().method() === "PUT" &&
      response.url().startsWith(`${sourceApi}/views/`) && response.request().postDataJSON()?.selectedObjectId === id);
    await object.focus();
    await expect(selected(client)).toHaveText(label);
    await saved;
  };
  await select(page, "Equal pieces");

  await home(page).click();
  await startLesson(page, "How do I add fractions with different denominators?");
  const openingUrl = page.url();
  const reply = chat.getByTestId("tutor-message");
  await expect(reply).toContainText(openingReply);
  await expect(reply).toContainText("you showed “Finding a common denominator” on your own");
  const material = reply.getByRole("link", { name: `Earlier material · ${lesson}` });
  const resume = reply.getByRole("link", { name: "Resume lesson", exact: true });
  await expect(material).toHaveAttribute("href", `${new URL(sourceUrl).hash}?message=${sourceMessage}`);
  await expect(resume).toHaveAttribute("href", new URL(sourceUrl).hash);
  await expect(page).toHaveURL(openingUrl);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("related-lesson-offer.png") });
  }

  const draft = "Can we try another example here?";
  await composer.fill(draft);
  await composer.press("ArrowLeft");
  const openingCaret = [draft.length - 1, draft.length - 1];
  await page.reload();
  await expect(composer).toHaveValue(draft);
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual(openingCaret);
  await expect(resume).toBeVisible();
  await expect(page).toHaveURL(openingUrl);

  const popup = page.waitForEvent("popup");
  await material.click();
  const reference = await popup;
  await expect(reference).toHaveURL(`${sourceUrl}?message=${sourceMessage}`);
  await expect(conversation(reference).getByTestId("learner-message").last()).toContainText("I got twelve on my own.");
  await reference.close();
  await expect(page).toHaveURL(openingUrl);

  const sibling = await context.newPage();
  await sibling.goto(sourceUrl);
  await select(sibling, "Common denominator");
  await resume.click();
  await expect(page).toHaveURL(sourceUrl);
  await expect(chat.getByTestId("tutor-message")).toHaveCount(2);
  await expect(composer).toHaveValue(sourceDraft);
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual(sourceRange);
  await expect(selected(page)).toHaveText("Equal pieces");
  await expect(selected(sibling)).toHaveText("Common denominator");
  await sibling.close();
  await page.goBack();
  await expect(page).toHaveURL(openingUrl);
  await expect(composer).toHaveValue(draft);
  await expect.poll(() => composer.evaluate(selectionOf)).toEqual(openingCaret);

  await home(page).click();
  await startLesson(page, "How does a pulley system work?");
  await expect(chat.getByTestId("tutor-message")).toContainText("A pulley changes the direction of a pull");
  await expect(chat.getByRole("link", { name: "Resume lesson", exact: true })).toHaveCount(0);
});

test("previews a conflicting undo of the learner's label edit", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await page.goto(host.signIn);
  await startLesson(page, "Why does a compass point north?");
  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  const label = canvas.locator('[data-object-id^="demo-label-"]');
  const original = "r = signal time × c";
  const learnerText = "Distance estimate";
  const tutorText = "Estimated signal distance";
  const updatedText = "Measured signal distance";
  const lessonPath = `${host.origin}/api/v1${new URL(page.url()).hash.slice(1)}`;
  const id = await label.getAttribute("data-object-id");
  const liveLabel = async () => {
    const response = await page.request.get(`${lessonPath}/objects`);
    expect(response.ok()).toBe(true);
    return ((await response.json()).objects as CanvasObject[]).find((object) => object.id === id);
  };
  await expect(label).toContainText(original);
  await label.focus();
  await expect(label).toHaveAttribute("aria-current", "true");
  await label.press("F2");
  const editor = canvas.getByRole("textbox", { name: "Label for note" });
  await editor.fill(learnerText);
  await editor.press("Enter");
  await expect.poll(liveLabel).toMatchObject({ text: learnerText, author: "learner", revision: 2 });
  await expect(label).toContainText(learnerText);

  await canvas.getByRole("button", { name: "Ask about this" }).click();
  const chat = conversation(page);
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill(`Rename this label to ${tutorText}`);
  await composer.press("Enter");
  await expect(chat.getByTestId("tutor-message").last()).toContainText(`I renamed the label to “${tutorText}”`);
  await expect(label).toContainText(tutorText);

  const undo = canvas.getByRole("button", { name: "Undo", exact: true });
  const review = canvas.getByRole("region", { name: "Review your undo" });
  const confirm = review.getByRole("button", { name: "Confirm undo", exact: true });
  await label.focus();
  await label.press("F2");
  await editor.fill("Unsent label draft");
  await undo.click();
  await expect(review).toContainText(`“${tutorText}” → “${original}”`);
  await expect(review.getByText("Canvas after undo")).toBeFocused();
  await expect(label).toContainText(original);
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("learner-undo-preview.png") });
    await page.waitForTimeout(1100);
  }
  await review.getByRole("button", { name: "Show current" }).click();
  await expect(label).toContainText(tutorText);
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(editor).toHaveValue("Unsent label draft");
  expect(await liveLabel()).toMatchObject({ text: tutorText, author: "tutor", revision: 3 });

  await undo.click();
  await expect(label).toContainText(original);
  // The demo tutor handles another request while the first client reviews the undo.
  const edit = await page.request.post(`${lessonPath}/commands`, {
    headers: { Origin: host.origin },
    data: { commandId: crypto.randomUUID(), kind: "message.send", text: `Rename this label to ${updatedText}`,
      selection: { kind: "object", objectId: id, revision: 3 } },
  });
  expect(edit.ok(), await edit.text()).toBe(true);
  await expect(chat.getByTestId("tutor-message").last()).toContainText(`I renamed the label to “${updatedText}”`);
  await confirm.click();
  await expect(review).toHaveCount(0);
  await expect(canvas.getByRole("alert")).toContainText("The canvas changed. Press Undo to review the latest step.");
  expect(await liveLabel()).toMatchObject({ text: updatedText, author: "tutor", revision: 4 });
  await expect(editor).toHaveValue("Unsent label draft");
  if (proof) await page.waitForTimeout(1100);

  await undo.click();
  await expect(review).toContainText(`“${updatedText}” → “${original}”`);
  await confirm.click();
  await expect(review).toHaveCount(0);
  expect(await liveLabel()).toMatchObject({ text: original, author: "learner", revision: 5 });
  await expect(editor).toHaveValue("Unsent label draft");
  await editor.press("Escape");
  await expect(label).toContainText(original);
  if (proof) await page.waitForTimeout(900);
});

test("reviews a selected tutor edit again when an affected revision changes", async ({ page, host }) => {
  await page.goto(host.signIn);
  await startLesson(page, "Why does a compass point north?");
  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  const lessonPath = `${host.origin}/api/v1${new URL(page.url()).hash.slice(1)}`;
  const ring = (await (await page.request.get(`${lessonPath}/objects`)).json()).objects
    .find((object: { kind: string }) => object.kind === "ellipse");
  const edit = async (body: Record<string, unknown>) => {
    const response = await page.request.post(`${lessonPath}/commands`, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await edit({
    kind: "object.create", object: { kind: "text", x: 310, y: 160, width: 160, height: 60, text: "My compass notes" },
  });
  await edit({ kind: "object.label", objectId: ring.id, expectedRevision: 1, text: "My satellite" });
  const slider = page.getByRole("slider", { name: "History" });
  await expect(slider).toHaveAttribute("max", "4");
  await slider.press("Home");
  await slider.press("ArrowRight");
  await page.getByRole("button", { name: "Undo tutor edit" }).click();
  const review = page.getByRole("region", { name: "Review tutor undo" });
  await expect(review).toContainText("overlaps later edits");
  await expect(review).toContainText("My satellite");
  await review.getByRole("button", { name: "Show current" }).click();
  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  await expect(canvas.locator(".cobj--ellipse")).toContainText("My satellite");

  await edit({ kind: "object.label", objectId: ring.id, expectedRevision: 2, text: "Updated satellite" });
  await review.getByRole("button", { name: "Confirm undo" }).click();
  await expect(canvas).toContainText("The affected objects changed. Review the undo again.");
  await page.getByRole("button", { name: "Undo tutor edit" }).click();
  await expect(review).toContainText("Updated satellite");
  await review.getByRole("button", { name: "Confirm undo" }).click();
  await expect(review).toHaveCount(0);
  await expect(canvas.locator(".cobj--ellipse")).toHaveCount(0);
  await expect(canvas.locator(".cobj--text")).toContainText("My compass notes");
});

test("tutor edits widen the live canvas while learner interaction and the saved split take priority", async ({ page, host }) => {
  await page.goto(host.signIn);
  await startLesson(page, "How does a pulley system work?");
  const handle = page.getByRole("separator", { name: "Resize chat and canvas" });
  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  const chat = conversation(page);
  const diagram = page.locator(".canvas__svg .cobj").filter({ hasText: "Moving pulley lifts the load" });
  const width = (pane: ReturnType<typeof conversation>) => pane.evaluate((el) => el.getBoundingClientRect().width);
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  const prompt = "Can you draw a wider diagram?";
  const requestDiagram = async (count: number, duringGesture = false) => {
    if (duringGesture) {
      const lessonPath = new URL(page.url()).hash.slice(1);
      const response = await page.request.post(`${host.origin}/api/v1${lessonPath}/commands`, {
        headers: { Origin: host.origin },
        data: { kind: "message.send", commandId: crypto.randomUUID(), text: prompt },
      });
      expect(response.ok(), await response.text()).toBe(true);
    } else {
      await composer.fill(prompt);
      await composer.press("Enter");
    }
    await expect(chat.getByTestId("tutor-message").filter({ hasText: "Here is the wider diagram." })).toHaveCount(count);
    await expect(diagram).toHaveCount(count);
  };
  const dragSplitTo = async (share: number) => {
    const split = (await page.locator(".split").boundingBox())!;
    const grip = (await handle.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(split.x + split.width * share, grip.y + grip.height / 2, { steps: 5 });
  };

  const startWidth = await width(canvas);
  await requestDiagram(1);
  await expect.poll(() => width(canvas)).toBeGreaterThan(startWidth + 70);
  await expect(handle).toHaveAttribute("aria-valuenow", "26");

  const savedSplit = page.waitForResponse((response) =>
    response.ok() && response.request().method() === "PUT" && response.url().includes("/views/") &&
    Math.round(response.request().postDataJSON().split * 100) === 48);
  await dragSplitTo(0.48);
  await requestDiagram(2, true);
  await expect(handle).toHaveAttribute("aria-valuenow", "48");
  await page.mouse.up();
  await savedSplit;

  const surface = (await canvas.locator("svg.canvas__svg").boundingBox())!;
  await page.mouse.move(surface.x + 40, surface.y + surface.height - 90);
  await page.mouse.down();
  await page.mouse.move(surface.x + 70, surface.y + surface.height - 90);
  await expect(canvas.locator(".canvas__svg--panning")).toHaveCount(1);
  await requestDiagram(3, true);
  await expect(handle).toHaveAttribute("aria-valuenow", "48");
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "48");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(handle).toBeHidden();
  await expect(chat).toBeVisible();
  await expect(canvas).toBeHidden();
  await requestDiagram(4);
  await expect(chat).toBeVisible();
  await expect(canvas).toBeHidden();
  await page.getByRole("button", { name: "Canvas", exact: true }).click();
  await expect.poll(() => width(canvas)).toBe(390);
  await expect(chat).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(handle).toHaveAttribute("aria-valuenow", "48");
  await requestDiagram(5);
  await expect(handle).toHaveAttribute("aria-valuenow", "26");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("learnt:split:") || key.startsWith("learnt:view:")) localStorage.removeItem(key);
    }
  });
  await page.getByTestId("continue-button").click();
  await expect(handle).toHaveAttribute("aria-valuenow", "48");
});

async function expectProgress(page: Page, savedHistory: string[]) {
  const result = card(page).getByTestId("answer-result");
  await expect(result).toBeVisible();
  await expect(result).toContainText("Correct");
  await expect(card(page).getByRole("list", { name: "Your history on this question" }).getByRole("listitem"))
    .toHaveText(savedHistory, { useInnerText: true });
  await expect(card(page).getByRole("button", { name: "Open attempt 1 as submitted" })).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Open attempt 2 as submitted" })).toHaveCount(0);
}

test("a first lesson restores its transcript, ask, and graded progress after a host restart", async ({ page, browser, host }, testInfo) => {
  await page.goto(host.signIn);
  await expect(page.getByRole("heading", { name: "What are you curious about?" })).toBeVisible();

  await test.step("Start a lesson and read the tutor reply", async () => {
    await startLesson(page, lesson);
    const reply = conversation(page).getByTestId("tutor-message");
    await expect(reply).toContainText(openingReply);
    await expect(reply.locator(".equation__typeset")).toBeVisible();
  });

  await test.step("Submit an exercise and record a question about it", async () => {
    await expect(card(page).getByText(/what is the lowest common denominator/)).toBeVisible();
    await expect(card(page).getByTestId("question-status")).toContainText("Not tested");
    await card(page).getByRole("textbox", { name: "Your answer", exact: true }).fill("12");
    await card(page).getByRole("button", { name: "Check my answer" }).click();
    await expect(card(page).getByText("Question 2 of 2 · typed answer")).toBeVisible();
    await card(page).getByRole("button", { name: "1 Solved on your own" }).click();
    await expect(card(page).getByTestId("answer-result")).toContainText("Correct");
    await expect(card(page).getByTestId("question-status")).toContainText("Solved on your own");
    await card(page).getByRole("textbox", { name: "Ask about this question or share your thinking" }).fill(questionAsk);
    await card(page).getByRole("button", { name: "Ask", exact: true }).click();
    await expect(card(page).getByRole("listitem").filter({ hasText: questionAsk })).toBeVisible();
  });

  const savedTranscript = await transcript(page).allInnerTexts();
  expect(savedTranscript).toHaveLength(2);
  const history = card(page).getByRole("list", { name: "Your history on this question" }).getByRole("listitem");
  await expect(history).toHaveCount(2);
  await expect(history.first()).toContainText("“12”");
  const savedHistory = await history.allInnerTexts();
  const savedStatus = await card(page).getByTestId("question-status").innerText();

  await test.step("Find the lesson on Home and keep another lesson separate", async () => {
    await home(page).click();
    const preview = page.getByTestId("continue-exchange");
    await expect(preview).toContainText(lesson);
    await expect(preview).toContainText(openingReply);
    await expect(preview.locator(".equation__typeset")).toBeVisible();
    await expect(lessonLink(page, lesson)).toHaveCount(1);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.poll(() => transcript(page).allInnerTexts()).toEqual(savedTranscript);
    await home(page).click();
    await startLesson(page, otherLesson);
    await expect(conversation(page)).not.toContainText(lesson);
    await expect(conversation(page)).not.toContainText(openingReply);
    await expect(card(page)).toHaveCount(0);
    await home(page).click();
    await expect(lessonLink(page, otherLesson)).toHaveCount(1);
  });

  async function reopenAndVerify(client: Page) {
    await expect(client.getByRole("heading", { name: "What are you curious about?" })).toBeVisible();
    const savedLesson = lessonLink(client, lesson);
    await expect(savedLesson).toHaveCount(1);
    await savedLesson.click();
    await expect.poll(() => transcript(client).allInnerTexts()).toEqual(savedTranscript);
    await expect(conversation(client).getByTestId("tutor-message").locator(".equation__typeset")).toBeVisible();
    await expect(conversation(client)).not.toContainText(otherLesson);
    const solvedStep = card(client).getByRole("button", { name: "1 Solved on your own" });
    await expect(solvedStep).toBeVisible();
    await solvedStep.click();
    await expectProgress(client, savedHistory);
    await expect(card(client).getByTestId("question-status")).toHaveText(savedStatus);
    await expect(conversation(client).getByTestId("reconnecting")).toBeHidden();
  }

  const restarted = await test.step("Restart the host and reopen the exact saved work from Home", async () => {
    const endpoints = await host.restart();
    await page.reload();
    await reopenAndVerify(page);
    if (process.env.LEARNT_E2E_PROOF === "1") {
      await page.screenshot({ path: testInfo.outputPath("restored-progress.png") });
    }
    return endpoints;
  });

  await test.step("Authorize a separate browser and open the same saved work", async () => {
    const client = await browser.newContext({ viewport: page.viewportSize()!, locale: "en-US", timezoneId: "UTC" });
    try {
      const second = await client.newPage();
      await second.goto(restarted.origin);
      await expect(second.getByRole("heading", { name: "Open learnt from its launcher" })).toBeVisible();
      await second.goto(restarted.signIn);
      await reopenAndVerify(second);
      await card(second).getByRole("button", { name: "Open attempt 1 as submitted" }).click();
      await expect(card(second).getByRole("textbox", { name: "Your answer", exact: true })).toHaveValue("12");
    } finally {
      await client.close();
    }
  });
  // End the walkthrough on the recovered classroom, before fixture teardown stops the host.
  if (process.env.LEARNT_E2E_PROOF === "1") await page.close();
});

test("phone-width chat preserves its reading position and draft through pane switches and host restart", async ({ page, context, host }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(host.signIn);
  await startLesson(page, "How does a seesaw balance?");

  const prompts = [
    "What changes when I move closer to the pivot?",
    "How does the distance from the pivot affect balance?",
    "Could a lighter person balance a heavier person?",
    "How can I predict which side will go down?",
  ];
  const chat = conversation(page);
  const composer = chat.getByRole("textbox", { name: "Message", exact: true });
  for (const [index, prompt] of prompts.entries()) {
    await composer.fill(prompt);
    await composer.press("Enter");
    await expect(chat.getByTestId("tutor-message")).toHaveCount(index + 2);
  }

  const marker = chat.getByTestId("learner-message").filter({ hasText: prompts[1] });
  const markerPosition = (client: Page) => conversation(client).getByTestId("learner-message")
    .filter({ hasText: prompts[1] }).evaluate((message) =>
      message.getBoundingClientRect().top - message.closest(".chat__scroll")!.getBoundingClientRect().top);
  const savedReading = (matches: (update: ReadingUpdate) => boolean) => page.waitForResponse((response) =>
    response.ok() && response.url().endsWith("/reading") && response.request().method() === "PUT" &&
    matches(response.request().postDataJSON() as ReadingUpdate));

  const draft = "Would the same balance rule work on the Moon?";
  const caret = draft.length - 1;
  const savedDraft = savedReading((update) => update.draft === draft && update.draftSelection?.start === caret && update.draftSelection.end === caret);
  await composer.fill(draft);
  await composer.press("ArrowLeft");
  await savedDraft;

  const markerId = await marker.getAttribute("data-message-id");
  expect(markerId).toBeTruthy();
  const savedAnchor = savedReading((update) => update.anchor?.messageId === markerId && !update.anchor.atEnd);
  await marker.evaluate((message) => {
    const scroller = message.closest<HTMLElement>(".chat__scroll")!;
    scroller.scrollTop += message.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 12;
  });
  await savedAnchor;
  await expect.poll(() => markerPosition(page)).toBeCloseTo(-12, 0);

  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  const showCanvas = () => page.getByRole("button", { name: "Canvas", exact: true }).click();
  const showChat = () => page.getByRole("button", { name: "Chat", exact: true }).click();
  await showCanvas();
  await expect(canvas).toBeVisible();
  await expect(chat).toBeHidden();
  await showChat();
  await expect(canvas).toBeHidden();
  await expect.poll(() => markerPosition(page)).toBeCloseTo(-12, 0);
  await expect(composer).toHaveValue(draft);

  await showCanvas();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByTestId("continue-draft")).toContainText(draft);
  await page.getByTestId("continue-button").click();
  await expect(canvas).toBeVisible();
  await showChat();
  await expect.poll(() => markerPosition(page)).toBeCloseTo(-12, 0);
  await expect(composer).toHaveValue(draft);

  // A fresh tab has no session anchor. Remove the local draft mirror too so
  // both restored values must come from the restarted host.
  await page.evaluate(async () => {
    const { fingerprint } = await (await fetch("/api/v1/session")).json();
    localStorage.removeItem(`learnt:draft:${fingerprint}:${location.hash.split("/").at(-1)}`);
  });
  await page.close();
  await host.restart();
  const reopened = await context.newPage();
  await reopened.setViewportSize({ width: 390, height: 844 });
  await reopened.goto(host.origin);
  await expect(reopened.getByTestId("continue-draft")).toContainText(draft);
  await reopened.getByTestId("continue-button").click();
  await expect.poll(() => markerPosition(reopened)).toBeCloseTo(-12, 0);
  const restoredComposer = conversation(reopened).getByRole("textbox", { name: "Message", exact: true });
  await expect(restoredComposer).toHaveValue(draft);
  await expect.poll(() => restoredComposer.evaluate(selectionOf)).toEqual([caret, caret]);

  // Following a kept reply from a hidden transcript takes precedence over its saved anchor.
  const reply = conversation(reopened).getByTestId("tutor-message").nth(1);
  const lessonPath = new URL(reopened.url()).hash.slice(1);
  const kept = await reopened.request.post(`${host.origin}/api/v1${lessonPath}/commands`, {
    headers: { Origin: host.origin },
    data: { kind: "canvas.keep_reply", commandId: crypto.randomUUID(), messageId: await reply.getAttribute("data-message-id"), x: 10, y: 20 },
  });
  expect(kept.ok(), await kept.text()).toBe(true);
  await reopened.getByRole("button", { name: "Canvas", exact: true }).click();
  await reopened.getByRole("link", { name: "Library", exact: true }).click();
  await reopened.getByTestId("continue-button").click();
  await reopened.getByRole("button", { name: /Original exchange/ }).click();
  await expect(reply).toBeFocused();
  await expect.poll(() => reply.evaluate((message) =>
    message.getBoundingClientRect().top - message.closest(".chat__scroll")!.getBoundingClientRect().top)).toBeCloseTo(12, 0);
});

test("Return to latest follows new replies without disturbing an older turn or draft", async ({ page, browser, host }, testInfo) => {
  await page.goto(host.signIn);
  await startLesson(page, "How does a seesaw balance?");
  const chat = conversation(page);
  const scroller = chat.getByRole("region", { name: "Transcript" });
  const input = chat.getByRole("textbox", { name: "Message", exact: true });
  const replies = chat.getByTestId("tutor-message");
  const action = chat.getByRole("button", { name: "Return to latest", exact: true });
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const prompts = [
    "What changes when I move closer to the pivot?",
    "Could a lighter person balance a heavier person?",
    "How can I predict which side will go down?",
  ];
  for (const [index, prompt] of prompts.entries()) {
    await input.fill(prompt);
    await input.press("Enter");
    await expect(replies).toHaveCount(index + 2);
  }

  // Use the same demo library from an independent browser session so composing
  // remotely does not replace the local draft through the shared draft mirror.
  const remote = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const second = await remote.newPage();
    await second.goto(page.url());
    const remoteInput = conversation(second).getByRole("textbox", { name: "Message", exact: true });
    const incoming = "What happens if the pivot moves?";
    await remoteInput.fill(incoming);

    const draft = "Would the same balance rule work on the Moon?";
    await input.fill(draft);
    await input.press("ArrowLeft");
    const caret = draft.length - 1;
    const earlier = replies.first();
    await earlier.evaluate((message) => message.scrollIntoView({ block: "start" }));
    const earlierTop = () => earlier.evaluate((message) =>
      message.getBoundingClientRect().top - message.closest(".chat__scroll")!.getBoundingClientRect().top);
    const readingPosition = await earlierTop();
    await expect(earlier).toBeInViewport();
    await expect(action).toBeHidden();
    if (proof) await page.waitForTimeout(900);

    await remoteInput.press("Enter");
    await expect(chat.getByTestId("learner-message").last()).toContainText(incoming);
    await expect(replies).toHaveCount(5);
    await expect(action).toBeVisible();
    await expect(replies.last()).not.toBeInViewport();
    await expect.poll(earlierTop).toBeCloseTo(readingPosition, 0);
    await expect(input).toHaveValue(draft);
    await expect.poll(() => input.evaluate(selectionOf)).toEqual([caret, caret]);
    if (proof) {
      await page.screenshot({ path: testInfo.outputPath("return-to-latest.png") });
      await page.waitForTimeout(1100);
    }

    // The action precedes the draft in the tab order.
    await input.press("Shift+Tab");
    await expect(action).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(scroller).toBeFocused();
    await expect(action).toBeHidden();
    await expect(replies.last()).toBeInViewport();
    if (proof) await page.waitForTimeout(1000);

    const next = "Can I use the same rule on a longer seesaw?";
    await remoteInput.fill(next);
    await remoteInput.press("Enter");
    await expect(chat.getByTestId("learner-message").last()).toContainText(next);
    await expect(replies).toHaveCount(6);
    await expect(replies.last()).toBeInViewport();
    await expect.poll(() => scroller.evaluate((el) =>
      el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
    await expect(action).toBeHidden();
    await expect(input).toHaveValue(draft);
    await expect.poll(() => input.evaluate(selectionOf)).toEqual([caret, caret]);
    if (proof) await page.waitForTimeout(1000);
  } finally {
    await remote.close();
  }
  if (proof) await page.close();
});

test("tutor Markdown renders as formatted content and survives reopening", async ({ page, host }) => {
  const prompt = "Can you format the steps for checking my work?";
  await page.goto(host.signIn);
  await startLesson(page, prompt);

  async function expectFormattedReply() {
    const reply = conversation(page).getByTestId("tutor-message");
    await expect(reply.locator("strong").filter({ hasText: "Check the units" })).toBeVisible();
    const items = reply.getByRole("list").getByRole("listitem");
    await expect(items).toHaveText(["Compare both sides.", "Try check()."]);
    await expect(items.last().locator("code")).toHaveText("check()");
    await expect(reply).not.toContainText("**Check the units**");
  }

  await expectFormattedReply();
  await home(page).click();
  await lessonLink(page, prompt).click();
  await expectFormattedReply();
});

test("study research shows pending, offers a retry, and opens a sourced plan", async ({ page, host }) => {
  const goal = "Backend API interview practice";
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill(goal);
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice safe retries for a backend interview.");
  const deadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await page.getByLabel("Deadline").fill(deadline);

  const working = page.getByRole("status").filter({ hasText: /researching your goal/i });
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await expect(working).toBeVisible();
  await expect(page.getByRole("heading", { name: goal })).toBeVisible();
  await host.finishResearch(1, "fail");
  await expect(page.getByText("The research timed out. Try again.")).toBeVisible();

  await page.getByRole("button", { name: "Retry research" }).click();
  await expect(working).toBeVisible();
  await host.finishResearch(2, "succeed");
  await expect(page.getByRole("heading", { name: "Research and sources" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Stripe API · Idempotent requests ↗", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start diagnostic" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry research" })).toHaveCount(0);
});
