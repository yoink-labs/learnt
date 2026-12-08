import { expect } from "@playwright/test";
import type { CommandReceipt, CreateLessonResult, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
if (proof) test.use({ deviceScaleFactor: 2 });

test("a tutor follow-up cites a saved concept and opens its exact notebook passage", async ({ page, host }, testInfo) => {
  expect((await page.request.get(host.signIn)).ok()).toBe(true);
  const api = `${host.origin}/api/v1`;
  const post = async <Result>(path: string, data: object) => {
    const response = await page.request.post(api + path, {
      headers: { Origin: host.origin },
      data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as CommandReceipt<Result>).result;
  };
  const create = async (title: string) => (await post<CreateLessonResult>("/lessons", { title })).lesson.id;
  const clocks = await create("Distributed systems");
  const algebra = await create("Balancing equations");
  const drift = "Clock drift makes physical timestamps disagree across machines.";
  const compose = async (lessonId: string, title: string, passages: Record<string, string>) => {
    await post(`/lessons/${lessonId}/commands`, {
      kind: "notebook.compose", pageId: "notes", title,
      blocks: Object.entries(passages).map(([id, text]) => ({ kind: "passage", id, text })),
    });
  };
  const source = (lessonId: string, blockId: string) => ({ kind: "notebook", lessonId, pageId: "notes", blockId, revision: 1 } as const);
  await compose(clocks, "Clock lab notes", {
    intro: "Each machine has a physical clock.",
    drift,
    logical: "Logical clocks order events without synchronized time.",
  });
  await compose(algebra, "Equation notes", {
    balance: "Subtract five from both sides to keep the equation balanced.",
    isolate: "Divide by two.",
  });
  for (const [lessonId, from, to] of [[clocks, "drift", "logical"], [algebra, "balance", "isolate"]]) {
    const result = await post<{ connectionId: string }>("/concepts/connect", { source: source(lessonId, from), target: source(lessonId, to) });
    expect(result.connectionId).toBeTruthy();
  }

  const lesson = await create("Satellite ranging");
  await post(`/lessons/${lesson}/commands`, { kind: "message.send", text: "How does signal travel time tell us distance?" });
  await page.goto(`${host.origin}/#/lessons/${lesson}`);
  const chat = page.getByRole("region", { name: "Conversation" });
  const replies = chat.getByTestId("tutor-message");
  await expect(replies).toHaveCount(1);
  const ask = async (text: string) => {
    await chat.getByRole("textbox", { name: "Message", exact: true }).fill(text);
    await chat.getByRole("button", { name: "Send", exact: true }).click();
  };
  await ask("What changes if the satellite moves?");
  await expect(replies).toHaveCount(2);
  await expect(replies.last()).toContainText("Use the satellite position at the time it sent the signal.");

  await ask("How does clock drift affect the calculated distance?");
  await expect(replies).toHaveCount(3);
  const link = replies.last().getByRole("link", { name: "Clock drift · Distributed systems" });
  await expect(link).toBeVisible();
  const snapshot: LessonSnapshot = await (await page.request.get(`${api}/lessons/${lesson}/snapshot`)).json();
  expect(snapshot.messages.filter(({ author }) => author === "tutor").map(({ conceptCitation }) => conceptCitation)).toEqual([
    undefined, undefined, { name: "Clock drift", lessonTitle: "Distributed systems", quote: drift, source: source(clocks, "drift") },
  ]);
  await page.reload();
  await expect(link).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("reply-with-saved-concept.png") });
    await page.waitForTimeout(1400);
  }

  await link.click();
  await expect(page).toHaveURL(`${host.origin}/#/lessons/${clocks}?notebook=notes&block=drift`);
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  await expect(notebook.getByRole("heading", { name: "Clock lab notes" })).toBeVisible();
  const passage = notebook.getByRole("region", { name: "Notebook passage" }).filter({ hasText: drift });
  await expect(passage).toBeFocused();
  await expect(passage).toBeInViewport();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("focused-clock-drift-passage.png") });
    await page.waitForTimeout(1600);
  }
});
