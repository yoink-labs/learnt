import { expect } from "@playwright/test";
import type { LessonQuestions, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("keeps the saved board and attempts readable until Chess is reinstalled", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const holdProofFrame = async () => {
    if (proof) await new Promise((resolve) => setTimeout(resolve, 1000));
  };
  await page.goto(host.signIn);
  const request = async (path: string, data?: object) => {
    const response = await page.request.fetch(`${host.origin}/api/v1${path}`, {
      method: data ? "POST" : "GET", headers: { Origin: host.origin }, data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const install = async (source: { type: "catalog"; kind: "capability" | "lesson-pack"; id: string; version: string }) => {
    const { token } = await request("/catalog/preview", source);
    await request("/catalog/install", { kind: "package.install", commandId: crypto.randomUUID(), source, previewToken: token });
  };
  await install({ type: "catalog", kind: "lesson-pack", id: "coordinate-grid", version: "1.0.0" });
  await install({ type: "catalog", kind: "capability", id: "chess", version: "1.0.0" });

  const { lessonId } = await request("/lessons", { commandId: crypto.randomUUID(), title: "Keep my endgame study" });
  const lessonPath = `/lessons/${lessonId}`;
  const lessonUrl = `${host.origin}/#${lessonPath}`;
  const command = (data: object) => request(`${lessonPath}/commands`, { commandId: crypto.randomUUID(), ...data });
  const { result: { objectId } } = await command({
    kind: "object.create",
    object: { kind: "chess", text: "Mate in one?", x: 18, y: 32, width: 570, height: 420 },
    chessSource: { format: "fen", value: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", citation: "Endgame practice · Queen and king" },
  });
  await command({ kind: "message.send", text: "Quiz me on the starting position." });
  const questions = async (): Promise<LessonQuestions> => request(`${lessonPath}/questions`);
  await expect.poll(async () => (await questions()).questions.length).toBeGreaterThan(0);
  const { question } = (await questions()).questions[0]!;
  const { result: { attempt } } = await command({ kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: "1" });
  expect(attempt.answer).toBe("1");
  const savedQuestions = await questions();

  const board = page.getByRole("region", { name: "Chessboard" });
  const square = (name: string) => board.getByRole("button", { name, exact: true });
  const openBoard = async () => {
    await page.goto(lessonUrl);
    await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  };
  await openBoard();
  await square("f7, White queen").click();
  await square("f6, empty").click();
  await expect(board.getByRole("status")).toContainText("Qf6+ played");
  await board.getByRole("button", { name: "Compare last move" }).click();
  await expect(board.getByRole("button", { name: /Your move.*Qf6/ })).toBeVisible();
  const variations = board.getByRole("combobox", { name: "Saved variations" });
  await board.getByRole("button", { name: "Return to start" }).click();
  await square("f7, White queen").click();
  await square("g7, empty").click();
  await expect(board.getByRole("status")).toHaveText("Checkmate");
  await variations.selectOption("0");
  await expect(board.getByRole("status")).toContainText("Qf6+ played");
  const snapshot = async (): Promise<LessonSnapshot> => request(`${lessonPath}/snapshot`);
  const savedBoard = (await snapshot()).objects.find((object) => object.id === objectId);
  expect(savedBoard?.chess?.moves).toEqual(["f7f6"]);

  await test.step("Uninstall Chess and keep the other packages", async () => {
    await page.goto(`${host.origin}/#/catalog/installed`);
    const chess = page.getByRole("button", { name: /Chess.*v1\.0\.0/ });
    await chess.click();
    await page.getByRole("button", { name: "Uninstall tool" }).click();
    await expect(page.getByText("Uninstall Chess?")).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(chess).toBeVisible();
    await page.getByRole("button", { name: "Uninstall tool" }).click();
    await holdProofFrame();
    await page.getByRole("button", { name: "Confirm uninstall" }).click();
    await expect(page.getByRole("status")).toHaveText(/Chess was uninstalled/);
    await expect(chess).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Grid Distance.*v1\.0\.0/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Distance on a Coordinate Grid.*v1\.0\.0/ })).toBeVisible();
  });

  await test.step("Reopen the static position and the saved attempt", async () => {
    await host.restart();
    await openBoard();
    await expect(board).toContainText("Read-only preview");
    await expect(board.getByRole("img", { name: "f6, White queen" })).toBeVisible();
    await expect(board.getByRole("status")).toContainText("Qf6+ played");
    await expect(variations).toBeDisabled();
    await expect(variations.locator("option")).toHaveCount(3);
    await board.getByRole("combobox", { name: "Saved analysis" }).selectOption({ label: "Position revision 2" });
    await expect(board.getByRole("button", { name: /Your move.*Qf6/ })).toBeVisible();
    await board.getByRole("button", { name: /Your move.*Qf6/ }).click();
    await expect(board.getByRole("status")).toContainText("Replay 1/");
    await board.getByRole("button", { name: "End replay" }).click();
    await expect(square("h8, Black king")).toHaveCount(0);
    await expect(board.getByRole("button", { name: "Return to start" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Question", exact: true })).toContainText("Right — 1 is correct.");
    expect((await snapshot()).objects.find((object) => object.id === objectId)).toEqual(savedBoard);
    expect(await questions()).toEqual(savedQuestions);
    if (proof) {
      await page.screenshot({ path: testInfo.outputPath("saved-chess-position.png") });
    }
    await holdProofFrame();
  });

  await test.step("Reinstall Chess and continue from the same position", async () => {
    await board.getByRole("link", { name: "Reinstall a compatible Chess tool" }).click();
    await page.getByRole("button", { name: /Chess.*v1\.0\.0/ }).click();
    const preview = page.getByRole("article", { name: "Chess preview" });
    await preview.getByRole("button", { name: "Install capability" }).click();
    await expect(preview).toContainText("Installed in your library");
    await holdProofFrame();
    await openBoard();
    await expect(board.getByRole("status")).toContainText("Qf6+ played");
    await variations.selectOption("1");
    await expect(board.getByRole("status")).toHaveText("Checkmate");
    await variations.selectOption("0");
    await expect(board.getByRole("status")).toContainText("Qf6+ played");
    await square("h8, Black king").click();
    await square("g8, empty").click();
    await expect(board.getByRole("status")).toContainText("Kg8 played");
    await board.getByRole("button", { name: "Compare last move" }).click();
    await expect(board.getByRole("button", { name: /Your move.*Kg8/ })).toBeVisible();
    expect(await questions()).toEqual(savedQuestions);
    await holdProofFrame();
  });
  if (proof) await page.close();
});
