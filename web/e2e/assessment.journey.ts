import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("asks the interviewer for clarification and keeps the exchange in the debrief", async ({ page, host }) => {
  await page.goto(host.signIn);
  const commands = `${host.origin}/api/v1/assessments/commands`;
  const send = async (body: Record<string, unknown>) => {
    const response = await page.request.post(commands, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const saved = await send({ kind: "save", questionnaire: {
    title: "API reliability interview", objective: "Review how clients handle network failures.", format: "independent", goalId: null,
    items: [{
      kind: "single", prompt: "Choose the safest retry policy for a request. Consider only network timeouts.",
      skill: { id: "retries", label: "Safe retries" }, options: ["Reuse the request identifier", "Generate a new identifier"],
      key: [0], hint: "Consider duplicate requests.",
    }],
  } });
  const run = await send({ kind: "start", id: saved.id, version: saved.version });
  await page.goto(`${host.origin}/#/assessments/runs/${run.id}`);
  await page.getByText("Ask the interviewer", { exact: true }).click();
  const question = "Should I include network timeouts?";
  const reply = "The question specifies: Consider only network timeouts.";
  await page.getByRole("textbox", { name: "Question about the requirements" }).fill(question);
  await page.getByRole("button", { name: "Ask interviewer" }).click();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show hint" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Reuse the request identifier" }).check();
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
  await page.getByRole("button", { name: "Finish and debrief" }).click();
  await expect(page.getByRole("button", { name: /Solved on your own/ })).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
});
