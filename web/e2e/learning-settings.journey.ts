import type { CommandReceipt, CreateLessonResult, LessonSnapshot } from "@learnt/protocol";
import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("Learning Settings restores saved material and confirms deletion", async ({ page, host }) => {
  expect((await page.request.get(host.signIn)).ok()).toBeTruthy();
  const save = async <T>(path: string, data: object) => {
    const response = await page.request.post(host.origin + "/api/v1" + path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json() as CommandReceipt<T>).result;
  };
  const { lesson: { id } } = await save<CreateLessonResult>("/lessons", { title: "Adding unlike fractions" });
  const { lesson: { id: draftId } } = await save<CreateLessonResult>("/lessons", { title: "Draft practice lesson" });
  const prompt = "Help me practice adding fractions.";
  await save(`/lessons/${id}/commands`, { kind: "message.send", text: prompt });
  const snapshot = async () => (await page.request.get(`${host.origin}/api/v1/lessons/${id}/snapshot`)).json() as Promise<LessonSnapshot>;
  await expect.poll(async () => (await snapshot()).turns[0]?.status).toBe("completed");
  for (const lessonId of [id, draftId]) {
    await save(`/lessons/${lessonId}/commands`, {
      kind: "notebook.compose", pageId: "notes", title: "Common denominators",
      blocks: [{ kind: "passage", id: "body", text: "Rewrite fractions with the same denominator before adding." }],
    });
  }
  const before = await snapshot();
  const learning = `${host.origin}/#/settings/learning`;
  const pauseForRecording = async () => {
    if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(750);
  };
  await page.goto(learning);
  const lesson = page.getByRole("group", { name: "Adding unlike fractions", exact: true });
  const focus = page.getByRole("group", { name: "Fractions", exact: true });
  const draft = page.getByRole("group", { name: "Draft practice lesson", exact: true });

  await expect(lesson.getByText("Active lesson")).toBeVisible();
  await pauseForRecording();
  await lesson.getByRole("button", { name: "Archive" }).click();
  await expect(lesson.getByText("Archived lesson")).toBeVisible();
  await focus.getByRole("button", { name: "Archive" }).click();
  await expect(focus.getByText("Archived focus")).toBeVisible();
  await pauseForRecording();

  await focus.getByRole("button", { name: "Restore" }).click();
  await expect(focus.getByText("Active focus")).toBeVisible();
  await lesson.getByRole("button", { name: "Restore" }).click();
  await expect(lesson.getByText("Active lesson")).toBeVisible();
  await expect.poll(snapshot).toEqual(before);
  await pauseForRecording();
  await lesson.getByRole("link", { name: "Open Adding unlike fractions" }).click();
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();
  await pauseForRecording();

  await page.goto(learning);
  await draft.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(draft.getByText(/This removes 1 notebook page/)).toBeVisible();
  const draftSave = await page.request.put(`${host.origin}/api/v1/lessons/${draftId}/reading`, {
    headers: { Origin: host.origin },
    data: { clientId: "other-client", draft: "Try a different example.", draftAt: 1 },
  });
  expect(draftSave.ok()).toBeTruthy();
  await draft.getByRole("button", { name: "Delete lesson permanently" }).click();
  await expect(draft.getByRole("alert")).toHaveText("Review the current deletion preview before deleting this lesson.");

  await draft.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(draft.getByText(/This removes 1 notebook page and 1 saved draft/)).toBeVisible();
  await pauseForRecording();
  await draft.getByRole("button", { name: "Delete lesson permanently" }).click();
  await expect(draft).toHaveCount(0);
  await expect(lesson.getByText("Active lesson")).toBeVisible();
  await pauseForRecording();

  await focus.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(focus.getByText(/lessons, prompts, and evidence stay/)).toBeVisible();
  await pauseForRecording();
  await focus.getByRole("button", { name: "Delete focus" }).click();
  await expect(focus).toHaveCount(0);
  await expect.poll(snapshot).toEqual(before);
  await pauseForRecording();
});
