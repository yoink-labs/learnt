import type { CanvasObject, CommandReceipt, CreateLessonResult } from "@learnt/protocol";
import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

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
