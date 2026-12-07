import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { LessonPackManifest, LessonQuestions, LessonSnapshot, SearchResponse } from "@learnt/protocol";
import sharp from "sharp";
import { test } from "./fixtures.ts";

const passage = "A fixed pulley changes the direction of the pull. Trace the rope from the load to the free end.";
const privateAnswer = "I mixed up the direction and mechanical advantage in my private notes.";
const privatePassage = "Practice notes for my next session";
const caption = "Follow the rope from the hanging load to the free end.";
const secondCaption = "The axle supports the wheel as the rope moves.";
const secondPassage = "A fixed axle keeps the pulley in place while its wheel turns.";
const privateCaption = "Private photo caption";
const otherPageCaption = "Caption from an unselected page with identical pixels";
const otherLessonCaption = "Caption from a different lesson with identical pixels";
const omittedCaption = "Private worksheet caption";
const missingCaption = "Private handout caption";

if (process.env.LEARNT_E2E_PROOF === "1") test.use({ deviceScaleFactor: 2 });

test("shares selected Notebook material from an ordinary lesson with a fresh library", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await page.request.get(host.signIn);
  const request = async (path: string, data?: object) => {
    const response = await page.request.fetch(host.origin + "/api/v1" + path, {
      method: data ? "POST" : "GET", headers: { Origin: host.origin }, data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { lessonId } = await request("/lessons", { commandId: crypto.randomUUID(), title: "Simple machines" });
  const lesson = `/lessons/${lessonId}`;
  const command = (data: object, path = lesson) => request(`${path}/commands`, { commandId: crypto.randomUUID(), ...data });
  async function captionImage(hash: string, caption: string, pageNumber = 0, path = lesson) {
    const response = await page.request.patch(`${host.origin}/api/v1${path}/assets/${hash}?page=${pageNumber}`, {
      headers: { Origin: host.origin }, data: { caption },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  function place(objectId: string, title: string, hash: string, pageNumber = 0, path = lesson) {
    return command({
      kind: "object.create", objectId,
      importSource: { name: title, source: "web", ...(pageNumber && { page: pageNumber }) },
      object: { kind: "image", assetHash: hash, text: title, x: 0, y: 0, width: 360, height: 200 },
    }, path);
  }

  async function placeImage(objectId: string, title: string, buffer: Buffer, pageNumber = 0) {
    const uploaded = await page.request.post(host.origin + "/api/v1/assets", {
      headers: { Origin: host.origin, "Content-Type": "image/png" }, data: buffer,
    });
    expect(uploaded.ok(), await uploaded.text()).toBe(true);
    const { hash } = await uploaded.json();
    await place(objectId, title, hash, pageNumber);
    return hash as string;
  }

  const diagram = Buffer.from('<svg width="360" height="200" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="200" fill="#e7f2f7"/><path d="M55 30H305 M180 30V58 M110 153v-36a70 70 0 0 1 140 0v39" fill="none" stroke="#1e4560" stroke-width="6"/><circle cx="180" cy="117" r="37" fill="#f6c971" stroke="#1e4560" stroke-width="5"/><circle cx="180" cy="117" r="7" fill="#1e4560"/><rect x="82" y="147" width="56" height="28" rx="4" fill="#357991"/><path d="M238 150l12 15 12-15" fill="none" stroke="#1e4560" stroke-width="5"/></svg>');
  const imageBytes = await sharp(diagram).png().toBuffer();
  const includedHash = await placeImage("pulley", "Pulley sketch", imageBytes, 2);
  const swatch = (background: string) => sharp({ create: { width: 4, height: 4, channels: 3, background } }).png().toBuffer();
  const omittedHash = await placeImage("worksheet", "Worksheet preview", await swatch("#ffdcaa"));
  const missingHash = await placeImage("handout", "Handout scan", await swatch("#aaeeef"));
  const privateHash = await placeImage("private-photo", "Private photo", await swatch("#e1deff"));
  await place("unselected-pulley", "Unselected pulley", includedHash, 1);
  await place("pulley-axle", "Pulley sketch", includedHash, 3);
  await captionImage(includedHash, otherPageCaption, 1);
  await captionImage(includedHash, caption, 2);
  await captionImage(includedHash, secondCaption, 3);
  await captionImage(privateHash, privateCaption);
  await captionImage(omittedHash, omittedCaption);
  await captionImage(missingHash, missingCaption);

  const other = await request("/lessons", { commandId: crypto.randomUUID(), title: "Other lesson" });
  const otherLesson = `/lessons/${other.lessonId}`;
  await place("other-pulley", "Other pulley", includedHash, 2, otherLesson);
  await captionImage(includedHash, otherLessonCaption, 2, otherLesson);
  await command({
    kind: "notebook.compose", pageId: "other-lesson-page", title: "Other material",
    blocks: [{ id: "other-diagram", kind: "diagram", objectIds: ["other-pulley"] }],
  }, otherLesson);

  await command({
    kind: "notebook.compose", pageId: "pulleys", title: "Fixed pulleys",
    blocks: [
      { id: "principle", kind: "passage", text: passage },
      { id: "illustrations", kind: "diagram", objectIds: ["pulley", "worksheet", "handout"] },
    ],
  });
  await command({
    kind: "notebook.compose", pageId: "axle", title: "The pulley axle",
    blocks: [
      { id: "axle-passage", kind: "passage", text: secondPassage },
      { id: "axle-diagram", kind: "diagram", objectIds: ["pulley-axle"] },
    ],
  });
  await command({
    kind: "notebook.compose", pageId: "private-page", title: "My practice notes",
    blocks: [
      { id: "private-passage", kind: "passage", text: privatePassage },
      { id: "private-diagram", kind: "diagram", objectIds: ["private-photo", "unselected-pulley"] },
    ],
  });
  await command({ kind: "message.send", text: "Give me a short Python quiz" });
  const questions = async (path: string): Promise<LessonQuestions> => request(`${path}/questions`);
  await expect.poll(async () => (await questions(lesson)).questions.length).toBe(5);
  const { question } = (await questions(lesson)).questions.find(({ question }) => question.id === "text")!;
  const { result: { attempt } } = await command({
    kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: privateAnswer,
  });
  expect(attempt.answer).toBe(privateAnswer);
  await command({ kind: "card.save", questionId: question.id });
  await rm(join(host.dataDir, "assets", missingHash));

  // The API takes page selections and credits only. A caller cannot supply private fields or inject a file.
  const previewPath = host.origin + "/api/v1" + lesson + "/pack-export-preview";
  const selection = { title: "Simple machines", credit: { title: "Pulley teaching notes", author: "Workshop Studio" }, pageIds: ["pulleys", "axle"] };
  for (const [data, status] of [
    [{ ...selection, attempts: [attempt] }, 400],
    [{ ...selection, pageIds: ["other-lesson-page"] }, 404],
    [{ ...selection, omitAssetIds: [`image-${privateHash}`] }, 404],
  ] as const) {
    const rejected = await page.request.post(previewPath, { headers: { Origin: host.origin }, data });
    expect(rejected.status()).toBe(status);
  }

  await page.goto(`${host.origin}/#${lesson}`);
  await page.getByRole("tab", { name: "Notebook", exact: true }).click();
  await page.getByRole("button", { name: "Export lesson pack", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export lesson pack" });
  await dialog.getByLabel("Source title").fill(selection.credit.title);
  await dialog.getByLabel("Author or creator").fill(selection.credit.author);
  await dialog.getByRole("checkbox", { name: "Fixed pulleys" }).check();
  await dialog.getByRole("checkbox", { name: "The pulley axle" }).check();
  await expect(dialog.getByRole("checkbox", { name: "My practice notes" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Preview export" }).click();

  const review = dialog.getByRole("region", { name: "Export preview" });
  await expect(review.getByText(passage)).toBeVisible();
  await expect(review.getByText("Handout scan · Missing file · Excluded")).toBeVisible();
  await expect(review.getByText("My practice notes")).toHaveCount(0);
  await expect(review.getByText("Private photo")).toHaveCount(0);
  await expect(review.getByText(omittedCaption)).toBeVisible();
  const sharedImage = review.getByRole("checkbox", { name: "Include Pulley sketch" });
  await expect(review.getByText(`Fixed pulleys · ${caption}`, { exact: true })).toBeVisible();
  await expect(review.getByText(`The pulley axle · ${secondCaption}`, { exact: true })).toBeVisible();
  await sharedImage.uncheck();
  await expect(review.getByText(caption)).toHaveCount(0);
  await expect(review.getByText(secondCaption)).toHaveCount(0);
  await sharedImage.check();
  await expect(review.getByText(secondCaption)).toBeVisible();
  await review.getByRole("checkbox", { name: "Include Worksheet preview" }).uncheck();
  await expect(review.getByRole("checkbox", { name: "Include Worksheet preview" })).not.toBeChecked();
  await expect(review.getByRole("img", { name: "Pulley sketch" })).toBeVisible();
  for (const excludedCaption of [privateCaption, otherPageCaption, otherLessonCaption, omittedCaption, missingCaption]) {
    await expect(review.getByText(excludedCaption)).toHaveCount(0);
  }
  const downloadButton = review.getByRole("button", { name: "Download export" });
  await expect(downloadButton).toBeEnabled();

  if (proof) {
    await dialog.screenshot({ path: testInfo.outputPath("ordinary-lesson-export.png") });
    await page.waitForTimeout(1800);
  }
  const [download] = await Promise.all([page.waitForEvent("download"), downloadButton.click()]);
  const file = await download.path();
  if (!file) throw new Error("Missing pack download");
  const bytes = await readFile(file);
  const exported: LessonPackManifest = JSON.parse(bytes.toString());
  const [credit] = exported.sources;
  const [image] = exported.assets!;
  expect(exported).toEqual({
    schemaVersion: 1, kind: "lesson-pack", id: expect.stringMatching(/^share-[a-f0-9]{24}$/), version: "1.0.0",
    title: selection.title, author: selection.credit.author, description: "Teaching material from a lesson notebook.",
    permissions: [], requires: [],
    sources: [{ id: credit!.id, ...selection.credit }],
    assets: [{ id: image!.id, title: "Pulley sketch", hash: includedHash, mime: "image/png", sourceIds: [credit!.id], data: imageBytes.toString("base64") }],
    activities: [{
      id: "page-1", title: "Fixed pulleys", prompt: "Review Fixed pulleys.", explanation: passage,
      sourceIds: [credit!.id], assetIds: [image!.id], capabilities: [],
      assetCaptions: [{ assetId: image!.id, caption }],
    }, {
      id: "page-2", title: "The pulley axle", prompt: "Review The pulley axle.", explanation: secondPassage,
      sourceIds: [credit!.id], assetIds: [image!.id], capabilities: [],
      assetCaptions: [{ assetId: image!.id, caption: secondCaption }],
    }],
  });
  for (const excluded of [
    privateAnswer, privatePassage, privateHash, omittedHash, missingHash, lessonId, attempt.id,
    privateCaption, otherPageCaption, otherLessonCaption, omittedCaption, missingCaption,
  ]) {
    expect(bytes.toString()).not.toContain(excluded);
  }

  const recipient = await host.startFreshLibrary();
  await page.goto(recipient.signIn);
  expect(await request("/bank")).toEqual({ cards: [] });
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.getByLabel("Private lesson pack file").setInputFiles({ name: download.suggestedFilename(), buffer: bytes, mimeType: "application/json" });
  const card = page.getByRole("article", { name: "Simple machines preview" });
  await card.getByRole("button", { name: "Install pack", exact: true }).click();
  await card.getByRole("link", { name: "Open installed library" }).click();
  const installedUrl = page.url();
  const recipientLessons = new Map<string, string>();
  for (const activity of exported.activities) {
    await page.goto(installedUrl);
    await page.getByRole("button", { name: /Simple machines.*1\.0\.0/ }).click();
    await card.getByRole("button", { name: `Open lesson: ${activity.title}` }).click();
    const material = page.locator(".pack-lesson");
    const activityCaption = activity.assetCaptions![0]!.caption;
    await material.getByText("Explanation", { exact: true }).click();
    await expect(material.getByText(activity.explanation)).toBeVisible();
    await expect(material.getByText(activityCaption)).toBeVisible();
    await expect(material.getByText(activityCaption === caption ? secondCaption : caption)).toHaveCount(0);
    await expect(material.getByRole("listitem").filter({ hasText: /Pulley teaching notes · Workshop Studio/ })).toBeVisible();
    await expect.poll(() => material.getByRole("img", { name: "Pulley sketch" })
      .evaluate((photo: HTMLImageElement) => photo.naturalWidth)).toBe(360);

    const recipientLesson = new URL(page.url()).hash.slice(1);
    const snapshot: LessonSnapshot = await request(`${recipientLesson}/snapshot`);
    recipientLessons.set(activity.id, snapshot.lesson.id);
    expect(snapshot).toMatchObject({ messages: [], turns: [], objects: [], notebook: [] });
    expect(snapshot.packMaterial?.activity).toEqual(activity);
    expect((await questions(recipientLesson)).questions).toEqual([]);
    const { assets } = await request(`${recipientLesson}/assets`);
    expect(assets).toMatchObject([{ hash: includedHash, caption: activityCaption }]);
    if (proof) await page.waitForTimeout(1100);
  }

  const search = async (query: string): Promise<SearchResponse["results"]> =>
    (await request(`/search?q=${encodeURIComponent(query)}`)).results;
  const first = recipientLessons.get("page-1");
  const second = recipientLessons.get("page-2");
  expect(first).not.toBe(second);
  expect(await search("hanging load")).toMatchObject([{ kind: "asset", lessonId: first }]);
  expect(await search("axle supports")).toMatchObject([{ kind: "asset", lessonId: second }]);
  for (const text of [otherPageCaption, otherLessonCaption, omittedCaption, missingCaption, privateCaption]) {
    expect(await search(text)).toEqual([]);
  }
  expect(await request("/bank")).toEqual({ cards: [] });
});
