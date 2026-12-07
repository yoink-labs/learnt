import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("plays and switches two saved continuations from a shared position", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const holdFrame = async () => {
    if (proof) await page.waitForTimeout(900);
  };
  await page.goto(host.signIn);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${host.origin}/api/v1${path}`, { headers: { Origin: host.origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const source = { type: "catalog", kind: "capability", id: "chess", version: "1.0.0" };
  const { token } = await post("/catalog/preview", source);
  await post("/catalog/install", { kind: "package.install", commandId: crypto.randomUUID(), source, previewToken: token });
  const { lessonId } = await post("/lessons", { commandId: crypto.randomUUID(), title: "Two replies to 1. e4" });
  await post(`/lessons/${lessonId}/commands`, {
    kind: "object.create", commandId: crypto.randomUUID(),
    object: { kind: "chess", text: "Choose Black’s reply", x: 18, y: 32, width: 570, height: 420 },
    chessSource: { format: "pgn", value: "1. e4 *", citation: "Opening practice · Position after 1. e4" },
  });
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  const canvas = page.getByRole("tab", { name: "Canvas", exact: true });
  await canvas.click();
  const board = page.getByRole("region", { name: "Chessboard" });
  const square = (name: string) => board.getByRole("button", { name, exact: true });
  const status = board.getByRole("status");
  const variations = board.getByRole("combobox", { name: "Saved variations" });
  await expect(status).toHaveText("Black to move");
  await holdFrame();
  await square("e7, Black pawn").click();
  await square("e5, empty").click();
  await expect(status).toHaveText("White to move · e5 played");
  await holdFrame();
  await board.getByRole("button", { name: "Return to start" }).click();
  await expect(variations).toHaveValue("");
  await expect(status).toHaveText("Black to move");
  await holdFrame();
  await square("c7, Black pawn").click();
  await square("c5, empty").click();
  await expect(status).toHaveText("White to move · c5 played");
  await holdFrame();
  await variations.selectOption({ label: "Variation 1 · e5 · 1 move" });
  await expect(square("e5, Black pawn")).toBeEnabled();
  await expect(square("c7, Black pawn")).toBeEnabled();
  await holdFrame();
  await variations.selectOption({ label: "Variation 2 · c5 · 1 move" });
  await expect(square("c5, Black pawn")).toBeEnabled();
  await expect(square("e7, Black pawn")).toBeEnabled();

  await host.restart();
  await page.goto(`${host.origin}/?mac=1#/lessons/${lessonId}`);
  await canvas.click();
  await expect(variations).toHaveValue("1");
  await expect(status).toHaveText("White to move · c5 played");
  await variations.selectOption("0");
  await expect(status).toHaveText("White to move · e5 played");
  if (proof) {
    await board.screenshot({ path: testInfo.outputPath("saved-variations.png") });
    await holdFrame();
  }
  await board.getByRole("button", { name: "Undo move" }).click();
  await expect(status).toHaveText("Black to move");
  await expect(variations.locator("option")).toHaveCount(3);
  if (proof) await page.close();
});

test("reopens a saved Stockfish comparison and replays it without changing the live board", async ({ page, host }) => {
  await page.goto(host.signIn);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${host.origin}/api/v1${path}`, { headers: { Origin: host.origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const source = { type: "catalog", kind: "capability", id: "chess", version: "1.0.0" };
  const { token } = await post("/catalog/preview", source);
  await post("/catalog/install", { kind: "package.install", commandId: crypto.randomUUID(), source, previewToken: token });
  const { lessonId } = await post("/lessons", { commandId: crypto.randomUUID(), title: "Find the forcing move" });
  await post(`/lessons/${lessonId}/commands`, {
    kind: "object.create", commandId: crypto.randomUUID(),
    object: { kind: "chess", text: "Mate in one?", x: 18, y: 32, width: 570, height: 420 },
    chessSource: { format: "fen", value: "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", citation: "Endgame practice · Queen and king" },
  });
  const lesson = `${host.origin}/#/lessons/${lessonId}`;
  await page.goto(lesson);
  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  const board = page.getByRole("region", { name: "Chessboard" });
  const square = (name: string) => board.getByRole("button", { name, exact: true });
  const status = board.getByRole("status");
  await square("f7, White queen").click();
  await square("f6, empty").click();
  await expect(status).toContainText("Qf6+ played");

  const { promise: advanced, resolve: finishMove } = Promise.withResolvers<void>();
  const { promise: completed, resolve: finishSearch } = Promise.withResolvers<void>();
  await page.route("**/chess-analysis", async (route) => {
    const response = await route.fetch();
    finishSearch();
    await advanced;
    await route.fulfill({ response });
  }, { times: 1 });
  await board.getByRole("button", { name: "Compare last move" }).click();
  await expect(board.getByRole("button", { name: "Searching…" })).toBeVisible();
  await completed;
  await square("h8, Black king").click();
  await square("g8, empty").click();
  await expect(status).toContainText("Kg8 played");
  finishMove();
  await expect(board.getByRole("combobox", { name: "Saved analysis" })).toHaveValue("");
  await expect(board.getByRole("button", { name: /Engine pick/ })).toHaveCount(0);

  await host.restart();
  await page.reload();
  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  await expect(status).toContainText("Kg8 played");
  await board.getByRole("combobox", { name: "Saved analysis" }).selectOption({ label: "Position revision 2" });
  await expect(board).toContainText(/Stockfish.*WASM.*Position revision 2/);
  await expect(board.getByRole("button", { name: /Engine pick.*Checkmate shown/ })).toBeVisible();
  await board.getByRole("button", { name: /Your move.*Qf6/ }).click();
  await expect(status).toContainText("Qf6+");
  await board.getByRole("button", { name: "Previous" }).click();
  await expect(status).toHaveText("Position before the search");
  await board.getByRole("button", { name: "Next" }).click();
  await expect(status).toContainText("Qf6+");
  await board.getByRole("button", { name: "End replay" }).click();
  await expect(status).toContainText("Kg8 played");
  await expect(square("g8, Black king")).toBeEnabled();
});
