import type { CanvasObject, CommandReceipt, CreateLessonResult } from "@learnt/protocol";
import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

const phoneViewport = { width: 393, height: 852 };
if (process.env.LEARNT_E2E_PROOF === "1") {
  test.use({ video: { mode: "on", size: phoneViewport } });
}

for (const width of [320, 393, 1440]) {
  const narrow = width <= 700;
  test.describe(`Lesson views at ${width} CSS pixels`, () => {
    test.use({ viewport: { width, height: narrow ? phoneViewport.height : 960 }, hasTouch: true, isMobile: narrow, deviceScaleFactor: narrow ? 2 : 1 });

    test("opens Notebook directly from a new lesson and returns to the other views", async ({ page, host }, testInfo) => {
      const proof = width === phoneViewport.width && process.env.LEARNT_E2E_PROOF === "1";
      await page.goto(host.signIn);
      const question = "How does a pulley system work?";
      await page.getByRole("textbox", { name: "Your question", exact: true }).fill(question);
      await page.getByRole("button", { name: "Start lesson", exact: true }).tap();
      const chat = page.getByRole("region", { name: "Conversation" });
      const canvas = page.getByRole("region", { name: "Canvas", exact: true });
      const notebook = page.getByRole("region", { name: "Lesson notebook" });
      const work = page.getByRole("region", { name: "Independent work" });
      const message = chat.getByRole("textbox", { name: "Message", exact: true });
      const views = page.getByRole(narrow ? "group" : "tablist", { name: "Lesson view" });
      const role = narrow ? "button" : "tab";
      const selected = narrow ? "aria-pressed" : "aria-selected";
      const chatView = views.getByRole("button", { name: "Chat", exact: true });
      const canvasView = views.getByRole(role, { name: "Canvas", exact: true });
      const notebookView = views.getByRole(role, { name: "Notebook", exact: true });
      const workView = views.getByRole(role, { name: "Independent work", exact: true });

      await expect(chat.getByTestId("tutor-message")).toContainText("A pulley changes the direction of a pull.");
      expect(await page.evaluate(() => window.innerWidth)).toBe(width);
      const lessonUrl = page.url();
      const draft = "How much force would I save?";
      await message.fill(draft);
      await expect(notebook).toBeHidden();
      if (narrow) {
        await expect(chatView).toHaveAttribute(selected, "true");
        const boxes = await Promise.all([chatView, canvasView, notebookView, workView].map((view) => view.boundingBox()));
        for (const box of boxes) {
          expect(box).not.toBeNull();
          expect(box!.y).toBe(boxes[0]!.y);
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        }
      }
      if (proof) await page.waitForTimeout(900);

      await notebookView.tap();
      await expect(notebookView).toHaveAttribute(selected, "true");
      await expect(notebook.getByText("Add a page to start your notebook.")).toBeVisible();
      await expect(notebook.getByRole("button", { name: "+ Page" })).toBeEnabled();
      await expect(canvas).toBeHidden();
      if (narrow) await expect(chat).toBeHidden();
      else await expect(chat).toBeVisible();
      if (proof) {
        await page.screenshot({ path: testInfo.outputPath("phone-notebook-open.png"), clip: { x: 0, y: 0, width, height: 400 } });
        await page.waitForTimeout(1200);
      }

      // Reach the lesson controls in Tab order and return with the keyboard.
      await page.getByRole("link", { name: "Library", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(narrow ? chatView : canvasView).toBeFocused();
      await page.keyboard.press("Enter");
      if (narrow) await expect(chatView).toHaveAttribute(selected, "true");
      else await expect(canvas).toBeVisible();
      await expect(notebook).toBeHidden();
      await expect(message).toHaveValue(draft);

      await page.keyboard.press("Tab");
      if (narrow) {
        await expect(canvasView).toBeFocused();
        await page.keyboard.press("Space");
        await expect(canvas).toBeVisible();
        await page.keyboard.press("Tab");
      }
      await expect(notebookView).toBeFocused();
      await page.keyboard.press("Space");
      await expect(notebook).toBeVisible();
      await workView.tap();
      await expect(workView).toHaveAttribute(selected, "true");
      await expect(work).toBeVisible();
      await expect(notebook).toBeHidden();
      await canvasView.tap();
      await expect(canvas).toBeVisible();
      await expect(work).toBeHidden();
      if (narrow) await chatView.tap();
      await expect(message).toHaveValue(draft);
      await expect(page).toHaveURL(lessonUrl);
    });
  });
}

test("the embedded Mac notebook backlink leaves tutor undo review and opens the relabeled live object", async ({ page, host }) => {
  const openLesson = await page.request.get(host.signIn);
  expect(openLesson.ok()).toBeTruthy();
  const save = async <Result>(path: string, data: object) => {
    const response = await page.request.post(host.origin + "/api/v1" + path, {
      headers: { Origin: host.origin },
      data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json() as CommandReceipt<Result>).result;
  };
  const { lesson: { id: lessonId } } = await save<CreateLessonResult>("/lessons", { title: "GPS receiver geometry" });
  await save(`/lessons/${lessonId}/commands`, { kind: "message.send", text: "Why does a compass point north?" });
  const objects = async () => {
    const response = await page.request.get(`${host.origin}/api/v1/lessons/${lessonId}/objects`);
    expect(response.ok()).toBeTruthy();
    return (await response.json() as { objects: CanvasObject[] }).objects;
  };
  await expect.poll(async () => (await objects()).find((object) => object.kind === "ellipse")?.author).toBe("tutor");
  const ring = (await objects()).find((object) => object.kind === "ellipse")!;
  const objectId = ring.id;
  await save(`/lessons/${lessonId}/commands`, {
    kind: "notebook.compose", pageId: "receiver-ranges", title: "Distance rings and range",
    blocks: [
      { id: "explanation", kind: "passage", text: "A distance ring shows every possible position at the same range from a satellite. Where two rings cross, both range measurements agree." },
      { id: "diagram", kind: "diagram", objectIds: [objectId] },
    ],
  });

  await page.goto(`${host.origin}/?mac=1#/lessons/${lessonId}?notebook=receiver-ranges`);
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  const draft = "How does a third range narrow the receiver position?";
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(notebook.getByRole("heading", { name: "Distance rings and range" })).toBeVisible();
  await message.fill(draft);
  if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(900);
  await notebook.getByRole("button", { name: "Edit label" }).click();
  await notebook.getByRole("textbox", { name: "Diagram label" }).fill("Calibrated satellite A");
  await notebook.getByRole("button", { name: "Save label" }).click();
  await expect(notebook.getByRole("img", { name: "Placed canvas diagram" })).toContainText("Calibrated satellite A");

  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  const history = page.getByRole("slider", { name: "History" });
  await history.press("Home");
  await history.press("ArrowRight");
  await page.getByRole("button", { name: "Undo tutor edit" }).click();
  const review = page.getByRole("region", { name: "Review tutor undo" });
  await expect(review).toContainText("overlaps later edits");
  await expect(review).toContainText("Calibrated satellite A");
  if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(900);

  // AppDelegate publishes this request when the learner follows the native notebook's canvas link.
  await page.evaluate((objectId) => {
    const classroom = window as Window & { learntMacRequest?: { mode: string; objectId: string; draft: string; id: number } };
    classroom.learntMacRequest = { mode: "canvas", objectId, draft: "", id: 1 };
    window.dispatchEvent(new Event("learnt:mac-request"));
  }, objectId);
  await expect(review).toHaveCount(0);
  const selected = page.locator(`[data-object-id="${objectId}"]`);
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toHaveAccessibleName(/Calibrated satellite A/);
  await expect(message).toHaveValue(draft);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.waitForTimeout(1300);
    await page.close();
  }
});
