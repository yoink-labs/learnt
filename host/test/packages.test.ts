import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  type CapabilityManifest,
  type CardRevisit,
  type EngineDependency,
  type InstallPackageCommand,
  type LessonPackManifest,
  type PackageLibrary,
  type PackageManifest,
  type PackagePreview,
  type PackageReceipt,
  type PackageSource,
  type PackExportPreview,
  type QuestionBank,
} from "@learnt/protocol";
import gridPack from "../src/catalog/grid-pack.json";
import gridTool from "../src/catalog/grid-tool.json";
import hostPackage from "../package.json";
import { backupLibrary } from "../src/backup.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { parseLessonPackExport, parsePackageManifest } from "../src/packageProtocol.ts";
import { releaseContentHash } from "../src/packageRelease.ts";
import { resolveEngine, resolveRuntime, type CapabilityTool } from "../src/packageRuntime.ts";
import { PackageStore } from "../src/packages.ts";
import { Store } from "../src/store.ts";
import { cid, startHost, tempDir, type Running } from "./harness.ts";
import { referencedPack } from "./fixtures/referencedPack.ts";

it("allows a Notebook selection to omit more files than a pack can include", () => {
  const selection = {
    title: "Workshop", credit: { title: "Notes", author: "Instructor" }, pageIds: ["lesson-page"],
    omitAssetIds: Array.from({ length: 65 }, (_, index) => `image-${index}`),
  };
  expect(parseLessonPackExport(selection)).toEqual(selection);
});

const pack = parsePackageManifest(gridPack) as LessonPackManifest;
const tool = parsePackageManifest(gridTool) as CapabilityManifest;
const hostVersion = hostPackage.version;

const url = "/api/v1";
const previewUrl = url + "/catalog/preview";
const installUrl = url + "/catalog/install";
const libraryUrl = url + "/library/packages";
const eventsUrl = url + "/library/package-events";

const catalog = (manifest: typeof pack | typeof tool): PackageSource =>
  ({ type: "catalog", kind: manifest.kind, id: manifest.id, version: manifest.version });
const file = (manifest: LessonPackManifest): PackageSource => ({ type: "file", manifest });
const command = (source: PackageSource, previewToken: string): InstallPackageCommand =>
  ({ kind: "package.install", commandId: cid(), source, previewToken });

async function preview(host: Running, source: PackageSource): Promise<PackagePreview> {
  const result = await host.post(previewUrl, source);
  expect(result.status, result.text).toBe(200);
  return result.json();
}

async function install(host: Running, source: PackageSource) {
  const result = await host.post(installUrl, command(source, (await preview(host, source)).token));
  expect(result.status, result.text).toBe(200);
  return result.json();
}

async function library(host: Running): Promise<PackageLibrary> {
  const result = await host.get(libraryUrl);
  expect(result.status, result.text).toBe(200);
  return result.json();
}

describe("S30 package API", () => {
  it("removes only the selected capability and retains the saved pack lesson through reinstall", async () => {
    const host = await startHost(tempDir());
    await install(host, catalog(pack));
    const selection = { id: pack.id, version: pack.version, activityId: pack.activities[0]!.id };
    const activityUrl = libraryUrl + "/open-activity";
    const { lessonId } = (await host.post(activityUrl, selection)).json();
    const snapshot = await host.snapshot(lessonId);
    const before = await library(host);
    const command = { kind: "capability.uninstall", commandId: cid(), id: tool.id, version: tool.version, after: before.latestSequence };
    const uninstallUrl = libraryUrl + "/uninstall";
    expect((await host.post(uninstallUrl, { ...command, id: pack.id, version: pack.version })).status).toBe(409);
    const removed = await host.post(uninstallUrl, command);
    expect(removed.status, removed.text).toBe(200);
    expect(removed.json()).toMatchObject({ type: "package.uninstalled", sequence: before.latestSequence + 1 });
    expect((await host.get(`${eventsUrl}?after=${before.latestSequence}`)).json().events).toEqual([removed.json()]);
    expect((await library(host)).packages).toEqual(before.packages.filter(({ manifest }) => manifest.kind === "lesson-pack"));
    expect((await host.post(activityUrl, selection)).json()).toEqual({ lessonId });
    expect(await host.snapshot(lessonId)).toEqual(snapshot);
    expect(() => host.host.packages.resolveCapability(pack.requires[0]!)).toThrow("Install grid-distance");

    await install(host, catalog(tool));
    const restored = await library(host);
    expect((await host.post(uninstallUrl, command)).json()).toEqual(removed.json());
    expect((await host.post(uninstallUrl, { ...command, commandId: cid() })).status).toBe(409);
    expect((await host.post(uninstallUrl, { ...command, after: restored.latestSequence })).json().error.code).toBe("command_id_reused");
    expect(await library(host)).toEqual(restored);
    expect(host.host.packages.resolveCapability(pack.requires[0]!).tool.run?.(pack.activities[0]!.position!.value)).toBe(5);
    expect(await host.snapshot(lessonId)).toEqual(snapshot);
  });

  it("keeps the last valid release and rechecks dependencies before committing a catalog install", async () => {
    const nextPack = { ...pack, version: "1.1.0", requires: [{ id: tool.id, minimumVersion: "1.1.0" }] };
    const nextTool = { ...tool, version: "1.1.0" };
    const release = (...packages: unknown[]) => JSON.stringify({ schemaVersion: 1, packages });
    let body = release(nextPack, nextTool);
    const publisher = createServer((_req, res) => res.end(body)).listen(0, "127.0.0.1");
    await once(publisher, "listening");
    const address = publisher.address();
    if (!address || typeof address === "string") throw new Error("No catalog publisher port");
    try {
      const host = await startHost(tempDir(), { catalogUrl: `http://127.0.0.1:${address.port}/index.json` });
      const source = catalog(nextPack);
      const first = await preview(host, source);
      expect(first.dependencies[0]?.capability?.version).toBe("1.1.0");

      for (const invalid of [
        "{",
        release(nextPack, nextTool, nextTool),
        release({ ...pack, title: "Conflicting bundled release" }),
        release(nextPack, { ...nextTool, permissions: ["unknown"] }),
      ]) {
        body = invalid;
        expect(await preview(host, source)).toEqual(first);
      }
      body = release(nextPack, nextTool, { ...nextTool, version: "1.2.0" });
      const stale = await host.post(installUrl, command(source, first.token));
      expect(stale.status).toBe(409);
      expect(stale.json().error.code).toBe("package_preview_changed");
      expect(await library(host)).toEqual({ latestSequence: 0, packages: [] });

      const request = command(source, (await preview(host, source)).token);
      const installed = await host.post(installUrl, request);
      expect(installed.status, installed.text).toBe(200);
      const receipt: PackageReceipt = installed.json();
      expect(receipt.result.installed.map(({ manifest }) => manifest.version)).toEqual(["1.2.0", "1.1.0"]);
      body = release();
      expect((await host.get(url + "/catalog/packs/coordinate-grid/1.1.0/download")).status).toBe(404);
      expect((await host.post(installUrl, request)).json()).toEqual(installed.json());
    } finally {
      await new Promise<void>((resolve, reject) => publisher.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("checks release declarations again on update and preserves the installed pack and tool on rejection", async () => {
    const compatibleHost = { minimum: hostVersion, before: "999999999.0.0" };
    const nextPack = { ...pack, version: "1.1.0", compatibleHost, requires: [{ id: tool.id, minimumVersion: "1.1.0" }] };
    const verifiedPack = { ...nextPack, contentHash: releaseContentHash(nextPack) };
    const nextTool = { ...tool, version: "1.1.0", compatibleHost };
    const verifiedTool = { ...nextTool, contentHash: releaseContentHash(nextTool) };
    let releases: PackageManifest[] = [];
    const publisher = createServer((_req, res) => res.end(JSON.stringify({ schemaVersion: 1, packages: releases })))
      .listen(0, "127.0.0.1");
    await once(publisher, "listening");
    const address = publisher.address();
    if (!address || typeof address === "string") throw new Error("No catalog publisher port");
    try {
      const host = await startHost(tempDir(), { catalogUrl: `http://127.0.0.1:${address.port}/index.json` });
      await install(host, catalog(pack));
      const before = await library(host);
      const eventsBefore = (await host.get(eventsUrl)).json();
      releases = [verifiedPack, verifiedTool];
      const source = catalog(nextPack);
      const ready = await preview(host, source);
      expect(ready.issues).toEqual([]);

      const incompatiblePack = { ...nextPack, compatibleHost: { minimum: "0.0.0", before: hostVersion } };
      const tamperedTool = { ...verifiedTool, description: "Modified tool description" };
      releases = [{ ...incompatiblePack, contentHash: releaseContentHash(incompatiblePack) }, tamperedTool];
      const stale = await host.post(installUrl, command(source, ready.token));
      expect(stale.status).toBe(409);
      expect(stale.json().error.code).toBe("package_preview_changed");

      const blocked = await preview(host, source);
      expect(blocked.issues).toEqual([
        expect.stringContaining(`below ${hostVersion}. This host is ${hostVersion}.`),
        expect.stringContaining("failed content verification"),
      ]);
      expect(blocked.dependencies[0]?.status).toBe("unavailable");
      const rejected = await host.post(installUrl, command(source, blocked.token));
      expect(rejected.status).toBe(409);
      expect(rejected.json().error.code).toBe("package_install_failed");
      expect(await library(host)).toEqual(before);
      expect((await host.get(eventsUrl)).json()).toEqual(eventsBefore);

      const tamperedPack = { ...verifiedPack, activities: [{ ...verifiedPack.activities[0]!, prompt: "Changed prompt" }] };
      const badFile = await preview(host, file(tamperedPack));
      expect(badFile.issues).toContainEqual(expect.stringContaining("failed content verification"));
      expect((await host.post(installUrl, command(file(tamperedPack), badFile.token))).status).toBe(409);
      expect(await library(host)).toEqual(before);

      // A newer incompatible tool must not shadow the compatible verified release.
      releases = [verifiedPack, verifiedTool, {
        ...nextTool, version: "1.2.0", compatibleHost: { minimum: "999999998.0.0", before: "999999999.0.0" },
      }];
      expect((await install(host, source)).result.installed.map(({ manifest }: { manifest: PackageManifest }) => manifest))
        .toEqual([verifiedTool, verifiedPack]);
      const exported = await host.post(libraryUrl + "/export", {
        id: verifiedPack.id, version: verifiedPack.version, activityIds: [verifiedPack.activities[0]!.id],
      });
      expect(exported.status, exported.text).toBe(200);
      expect(exported.json()).toEqual(verifiedPack);
    } finally {
      await new Promise<void>((resolve, reject) => publisher.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("requires authentication and an allowed origin", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    for (const path of [url + "/catalog", libraryUrl, eventsUrl, url + "/catalog/packs/coordinate-grid/1.0.0/download"]) {
      expect((await host.get(path)).status).toBe(401);
    }
    expect((await host.post(previewUrl, catalog(pack))).status).toBe(401);
    expect((await host.post(installUrl, {})).status).toBe(401);
    await host.signIn();
    expect((await host.request("POST", installUrl, { headers: { origin: "https://example.com" }, body: {} })).status).toBe(403);
  });

  it("lists curated metadata and downloads the content pack independently of the executable", async () => {
    const host = await startHost(tempDir());
    const summaries = (await host.get(url + "/catalog")).json().packages;
    expect(summaries).toEqual([
      expect.objectContaining({ kind: "lesson-pack", id: pack.id, version: pack.version, author: pack.author }),
      expect.objectContaining({ kind: "capability", id: tool.id, version: tool.version, author: tool.author }),
      expect.objectContaining({ kind: "capability", id: "chess", version: "1.0.0" }),
    ]);
    expect(summaries[0]).not.toHaveProperty("activities");
    const downloaded = await host.get(url + "/catalog/packs/coordinate-grid/1.0.0/download");
    expect(downloaded.headers["content-disposition"]).toBe('attachment; filename="coordinate-grid-1.0.0.json"');
    expect(downloaded.json()).toEqual(pack);
    expect((await host.get(url + "/catalog/packs/grid-distance/1.0.0/download")).status).toBe(404);
    expect((await host.post(previewUrl, { ...catalog(pack), version: "9.0.0" })).status).toBe(404);
    expect(await library(host)).toEqual({ latestSequence: 0, packages: [] });
  });

  it("previews the position, diagram, prompt, explanation, sources and tool permissions without installing", async () => {
    const host = await startHost(tempDir());
    const result = await preview(host, catalog(pack));
    expect(result.manifest).toEqual(pack);
    expect(pack.activities[0]).toMatchObject({
      position: { format: "coordinate-pair", value: "0,0;3,4" },
      diagram: { rows: expect.any(Array) },
      prompt: expect.any(String),
      explanation: expect.any(String),
      sourceIds: [pack.sources[0]!.id],
    });
    expect(result.dependencies).toEqual([{
      requirement: pack.requires[0], capability: tool, activities: ["Measure the diagonal"], status: "available",
    }]);
    expect(tool.permissions).toEqual(["read_activity"]);
    expect(result.issues).toEqual([]);
    expect(await library(host)).toEqual({ latestSequence: 0, packages: [] });
  });

  it("installs the pack and tool together, survives restart, and replays each receipt and event once", async () => {
    const directory = tempDir();
    const host = await startHost(directory);
    const source = catalog(pack);
    const request = command(source, (await preview(host, source)).token);
    const deliveries = await Promise.all([host.post(installUrl, request), host.post(installUrl, request)]);
    expect(deliveries.map((r) => r.status)).toEqual([200, 200]);
    const receipt = deliveries[0]!.json();
    expect(deliveries[1]!.json()).toEqual(receipt);
    expect(receipt).toMatchObject({ commandId: request.commandId, sequence: 2 });
    expect(receipt.result.installed.map(({ manifest }: { manifest: unknown }) => manifest)).toEqual([tool, pack]);
    const before = await library(host);
    expect(before.latestSequence).toBe(2);
    expect((await preview(host, source)).dependencies[0]?.status).toBe("installed");
    expect((await install(host, source)).sequence).toBe(2);
    expect(await library(host)).toEqual(before);
    expect((await host.post(installUrl, { ...request, source: catalog(tool) })).json().error.code).toBe("command_id_reused");

    await host.stop();
    const reopened = await startHost(directory);
    expect(await library(reopened)).toEqual(before);
    const eventPage = await reopened.get(eventsUrl + "?after=0");
    expect(eventPage.json()).toEqual({
      latestSequence: 2,
      events: [
        { schemaVersion: 1, type: "package.installed", sequence: 1, commandId: request.commandId,
          result: { kind: "capability", id: tool.id, version: tool.version, installedAt: receipt.result.installed[0].installedAt } },
        { schemaVersion: 1, type: "package.installed", sequence: 2, commandId: request.commandId,
          result: { kind: "lesson-pack", id: pack.id, version: pack.version, installedAt: receipt.result.installed[1].installedAt } },
      ],
    });
    expect((await reopened.get(eventsUrl + "?after=1")).json().events.map((event: { sequence: number }) => event.sequence)).toEqual([2]);
    expect((await reopened.get(eventsUrl + "?after=-1")).status).toBe(400);
    expect((await reopened.post(installUrl, request)).json()).toEqual(receipt);
  });

  it("installs a capability on its own and resolves its reusable behavior from the host", async () => {
    const host = await startHost(tempDir());
    expect(() => host.host.packages.resolveCapability(pack.requires[0]!)).toThrow("Install grid-distance");
    expect((await install(host, catalog(tool))).sequence).toBe(1);
    const resolved = host.host.packages.resolveCapability(pack.requires[0]!);
    expect(resolved.manifest).toEqual(tool);
    expect(resolved.engine).toBeNull();
    expect(resolved.tool.run!(pack.activities[0]!.position!.value)).toBe(5);
    expect(() => resolved.tool.run!("invalid")).toThrow("coordinate pairs");
    expect((await install(host, catalog(pack))).result.installed.map((p: { manifest: unknown }) => p.manifest)).toEqual([pack]);
  });

  it("rechecks a preview when the dependency plan changes before installation", async () => {
    const host = await startHost(tempDir());
    const source = catalog(pack);
    const pending = command(source, (await preview(host, source)).token);
    await install(host, catalog(tool));
    const result = await host.post(installUrl, pending);
    expect(result.status).toBe(409);
    expect(result.json().error.code).toBe("package_preview_changed");
    expect((await library(host)).packages.map((p) => p.manifest)).toEqual([tool]);
    expect((await install(host, source)).sequence).toBe(2);
  });

  it("imports private content, rejects invalid or blocked updates, and swaps in a valid newer release", async () => {
    const host = await startHost(tempDir());
    const original: LessonPackManifest = { ...pack, id: "private-grid" };
    await install(host, file(original));
    const before = await library(host);
    const broken = structuredClone(original);
    broken.version = "1.1.0";
    broken.requires[0]!.minimumVersion = "9.0.0";
    const retained = await preview(host, file(broken));
    expect(retained.installedVersion).toBe("1.0.0");
    expect(retained.dependencies[0]).toMatchObject({ status: "unavailable", activities: ["Measure the diagonal"] });
    const failure = await host.post(installUrl, command(file(broken), retained.token));
    expect(failure.status).toBe(409);
    expect(failure.json().error).toMatchObject({ code: "package_install_failed", message: expect.stringContaining("Measure the diagonal") });
    expect(await library(host)).toEqual(before);

    const corrupt = { ...original, version: "1.1.0", attempts: [{ response: "private" }] };
    expect((await host.post(previewUrl, file(corrupt))).status).toBe(400);
    expect((await host.post(installUrl, command(file(corrupt), retained.token))).status).toBe(400);
    const sameVersion = file({ ...original, title: "Same version, changed contents" });
    expect((await host.post(installUrl, command(sameVersion, (await preview(host, sameVersion)).token))).status).toBe(409);
    expect(await library(host)).toEqual(before);
    expect((await host.get(eventsUrl + "?after=2")).json().events).toEqual([]);

    const newer = { ...original, version: "1.1.0", title: "A revised grid activity" };
    expect((await install(host, file(newer))).sequence).toBe(3);
    const downgrade = await preview(host, file(original));
    expect((await host.post(installUrl, command(file(original), downgrade.token))).status).toBe(409);
    expect((await library(host)).packages.find((p) => p.manifest.id === original.id)?.manifest).toEqual(newer);
  });

  it("preserves the public bank card, first attempt and observations when a pack is installed and shared", async () => {
    const host = await startHost(tempDir(), { adapter: "demo", tutor: null });
    const activity = pack.activities[0]!;
    const open = (target: Running) => target.post(libraryUrl + "/open-activity", {
      id: pack.id, version: pack.version, activityId: activity.id,
    });
    expect((await open(host)).status).toBe(404);
    await install(host, catalog(pack));
    const started = await open(host);
    expect(started.status, started.text).toBe(200);
    const lesson = started.json().lessonId as string;
    expect((await open(host)).json()).toEqual({ lessonId: lesson });
    await host.send(lesson, "How do I add fractions with different denominators?");
    await host.waitSettled(lesson);
    const questionsUrl = `${url}/lessons/${lesson}/questions`;
    const observationsUrl = `${url}/lessons/${lesson}/observations`;
    const initial = (await host.get(questionsUrl)).json();
    const question = initial.questions[0].question;
    const answer = await host.post(`${url}/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: "12",
    });
    expect(answer.status, answer.text).toBe(200);
    await host.send(lesson, "Could I get a hint?");
    await host.waitSettled(lesson);
    const saved = await host.post(`${url}/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "card.save", questionId: question.id,
    });
    expect(saved.status, saved.text).toBe(200);
    const cardId = saved.json().result.card.id as string;
    const cardUrl = `${url}/lessons/${lesson}/cards/${cardId}`;
    const bankUrl = `${url}/bank`;
    const bank = await host.get(bankUrl);
    const revisit = await host.get(cardUrl);
    expect(bank.status, bank.text).toBe(200);
    expect(revisit.status, revisit.text).toBe(200);
    const beforeBank: QuestionBank = bank.json();
    const beforeRevisit: CardRevisit = revisit.json();
    expect(beforeRevisit.card.id).toBe(cardId);
    expect(beforeRevisit.firstAttempt).toMatchObject({ id: answer.json().result.attempt.id, answer: "12" });
    const beforeQuestions = (await host.get(questionsUrl)).json();
    const beforeObservations = (await host.get(observationsUrl)).json();
    expect(beforeQuestions.questions[0].attempts).toHaveLength(1);
    expect(beforeObservations.observations.length).toBeGreaterThan(0);
    const beforeSnapshot = await host.snapshot(lesson);
    await install(host, catalog(pack));
    expect((await host.get(bankUrl)).json()).toEqual(beforeBank);
    expect((await host.get(cardUrl)).json()).toEqual(beforeRevisit);
    expect((await host.get(questionsUrl)).json()).toEqual(beforeQuestions);
    expect((await host.get(observationsUrl)).json()).toEqual(beforeObservations);
    expect(await host.snapshot(lesson)).toEqual(beforeSnapshot);
    const exported = await host.post(libraryUrl + "/export", { id: pack.id, version: pack.version, activityIds: [activity.id] });
    expect(exported.status, exported.text).toBe(200);
    const sharedPack = exported.json();
    expect(sharedPack).toEqual(pack);
    const recipient = await startHost(tempDir(), { adapter: "demo", tutor: null });
    await install(recipient, file(sharedPack));
    expect((await library(recipient)).packages.map(({ manifest }) => manifest)).toEqual([tool, pack]);
    expect((await recipient.get(bankUrl)).json()).toEqual({ cards: [] });
    expect((await recipient.get(`${url}/lessons`)).json()).toEqual({ lessons: [] });
    const opened = await open(recipient);
    expect(opened.status, opened.text).toBe(200);
    const freshLesson = opened.json().lessonId as string;
    expect(freshLesson).not.toBe(lesson);
    const freshSnapshot = await recipient.snapshot(freshLesson);
    expect(freshSnapshot.packMaterial).toMatchObject({ activity, sources: pack.sources });
    expect(freshSnapshot.messages).toEqual([]);
    const freshQuestions = `${url}/lessons/${freshLesson}/questions`;
    expect((await recipient.get(freshQuestions)).json()).toMatchObject({ questions: [] });
    expect((await recipient.get(`${url}/lessons/${freshLesson}/observations`)).json()).toMatchObject({ observations: [] });
    await recipient.send(freshLesson, "How do I add fractions with different denominators?");
    await recipient.waitSettled(freshLesson);
    const freshQuestion = (await recipient.get(freshQuestions)).json().questions[0];
    expect(freshQuestion.attempts).toEqual([]);
    const newAttempt = await recipient.post(`${url}/lessons/${freshLesson}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: freshQuestion.question.id,
      questionVersion: freshQuestion.question.version, answer: "9",
    });
    expect(newAttempt.status, newAttempt.text).toBe(200);
    expect(newAttempt.json().result.attempt.id).not.toBe(answer.json().result.attempt.id);
    expect((await host.get(questionsUrl)).json()).toEqual(beforeQuestions);
  });

  it("exports only chosen activities and their linked teaching materials", async () => {
    const host = await startHost(tempDir());
    const activity = {
      id: "count-squares", title: "Count the squares", prompt: "Count the squares in one row.",
      explanation: "Count each square once.", capabilities: [], sourceIds: ["counting-example"],
    };
    const source = { id: "counting-example", title: "Counting example", author: "Pack author" };
    const mixedPack = {
      ...pack,
      id: "mixed-pack",
      compatibleHost: { minimum: hostVersion, before: "999999999.0.0" },
      activities: [...pack.activities, activity],
      sources: [...pack.sources, source],
    };
    const original = { ...mixedPack, contentHash: releaseContentHash(mixedPack) };
    await install(host, file(original));
    const selection = { id: original.id, version: original.version, activityIds: [activity.id] };
    const exported = await host.post(libraryUrl + "/export", selection);
    expect(exported.status, exported.text).toBe(200);
    expect(exported.json()).toEqual({
      ...mixedPack, id: expect.stringMatching(/^share-/), activities: [activity], sources: [source], requires: [],
      contentHash: releaseContentHash(exported.json()),
    });
    expect(exported.json().contentHash).not.toBe(original.contentHash);
    expect((await host.post(libraryUrl + "/export", selection)).json()).toEqual(exported.json());
    expect((await host.post(libraryUrl + "/export", { ...selection, activityIds: ["missing"] })).status).toBe(404);
    expect((await host.post(libraryUrl + "/export", { ...selection, activityIds: [] })).status).toBe(400);
    expect((await library(host)).packages.map(({ manifest }) => manifest)).toContainEqual(original);
    const recipient = await startHost(tempDir());
    await install(recipient, file(exported.json()));
    expect((await library(recipient)).packages.map(({ manifest }) => manifest)).toEqual([exported.json()]);
  });

  it("bounds activity captions and accepts them only for images used by that activity", async () => {
    const { pack, shared, extra } = await referencedPack();
    const [first, ...rest] = pack.activities;
    const withCaptions = (assetCaptions: { assetId: string; caption: string }[]) => ({
      ...pack, activities: [{ ...first, assetCaptions }, ...rest],
    });
    const caption = { assetId: shared.id, caption: "The load hangs here." };
    const valid = withCaptions([caption]);
    expect(parsePackageManifest(valid)).toEqual(valid);
    expect(() => parsePackageManifest(withCaptions([{ ...caption, assetId: extra.id }])))
      .toThrow(/caption references an image outside the activity/);
    expect(() => parsePackageManifest(withCaptions([caption, caption]))).toThrow(/duplicate entries/);
    expect(() => parsePackageManifest(withCaptions([{ ...caption, caption: "x".repeat(501) }]))).toThrow(/caption/);
  });

  it("round trips only reviewed files and credits, with shared references and separate learning history", async () => {
    const { pack: fixture, shared: fixtureImage, practice, missing, extra } = await referencedPack();
    const shared = { ...fixtureImage, caption: "Legacy file caption shared by both activities" };
    const pack = { ...fixture, assets: fixture.assets?.map((asset) => asset.id === shared.id ? shared : asset), compatibleHost: { minimum: hostPackage.version, before: "100.0.0" }, contentHash: "" };
    pack.contentHash = releaseContentHash(pack);
    const directory = tempDir();
    const sender = await startHost(directory);
    await install(sender, file(pack));
    const whole = await sender.post(libraryUrl + "/export-preview", {
      id: pack.id, version: pack.version, activityIds: pack.activities.map(({ id }) => id),
    });
    expect(whole.status, whole.text).toBe(200);
    expect(whole.json().manifest).toEqual(pack);
    const open = (host: Running, id: string, activityId: string) => host.post(libraryUrl + "/open-activity", {
      id, version: pack.version, activityId,
    });
    const senderLesson = (await open(sender, pack.id, "find-fulcrum")).json().lessonId;
    const privateImage = await fetch(sender.origin + url + "/assets", {
      method: "POST",
      headers: { "content-type": "image/png", origin: sender.origin, cookie: `learnt_session=${sender.cookie}` },
      body: await sharp({ create: { width: 10, height: 15, channels: 3, background: "#e5cad8" } }).png().toBuffer(),
    });
    expect(privateImage.status).toBe(200);
    const privateAttachment = await privateImage.json() as { hash: string };
    expect((await sender.post(`${url}/lessons/${senderLesson}/commands`, {
      commandId: cid(), kind: "message.send", text: "This private question stays here.",
      attachments: [{ hash: privateAttachment.hash, name: "Private attachment", source: "web" }],
    })).status).toBe(200);
    await sender.waitSettled(senderLesson);
    rmSync(join(directory, "assets", missing.hash));
    const selection = { id: pack.id, version: pack.version, activityIds: ["find-fulcrum", "compare-loads"] };
    const reviewPath = libraryUrl + "/export-preview";
    const initial = await sender.post(reviewPath, selection);
    expect(initial.status, initial.text).toBe(200);
    expect(initial.json().assets).toMatchObject([
      { id: shared.id, status: "included", activityTitles: ["Find the fulcrum", "Compare two loads"] },
      { id: practice.id, status: "included" },
      { id: missing.id, status: "missing" },
    ]);
    expect((await sender.post(libraryUrl + "/export", selection)).status).toBe(409);

    const badFile = join(directory, "assets", practice.hash);
    const goodBytes = readFileSync(badFile);
    writeFileSync(badFile, Buffer.alloc(goodBytes.length));
    expect((await sender.post(reviewPath, selection)).json().assets[1].status).toBe("damaged");
    writeFileSync(badFile, goodBytes);
    const reviewed = await sender.post(reviewPath, { ...selection, omitAssetIds: [practice.id] });
    expect(reviewed.status, reviewed.text).toBe(200);
    const { manifest: share, assets }: PackExportPreview = reviewed.json();
    expect(assets.map(({ status }) => status)).toEqual(["included", "omitted", "missing"]);
    expect(share.id).toMatch(/^share-/);
    expect(share.author).toBe(pack.author);
    expect(share.compatibleHost).toEqual(pack.compatibleHost);
    expect(share.contentHash).toBe(releaseContentHash(share));
    expect(share.contentHash).not.toBe(pack.contentHash);
    expect(share.assets).toEqual([shared]);
    expect(share.activities.map(({ assetIds }) => assetIds)).toEqual([[shared.id], [shared.id]]);
    expect(share.sources).toEqual(pack.sources.filter(({ id }) => id === "guide" || shared.sourceIds.includes(id)));
    expect(JSON.stringify(share)).not.toContain("This private question");
    expect(JSON.stringify(share)).not.toContain("Private attachment");
    expect(JSON.stringify(share)).not.toContain(privateAttachment.hash);
    const withoutShared = await sender.post(reviewPath, { ...selection, omitAssetIds: [shared.id] });
    expect(withoutShared.json().manifest.activities.map(({ assetIds }: { assetIds?: string[] }) => assetIds))
      .toEqual([[practice.id], undefined]);
    expect(withoutShared.json().manifest.id).not.toBe(share.id);
    expect((await sender.post(reviewPath, { ...selection, omitAssetIds: [extra.id] })).status).toBe(404);

    const recipientDirectory = tempDir();
    const recipient = await startHost(recipientDirectory);
    const incompletePack = { ...share, assets: [{ ...shared, data: undefined }] };
    const malformedPack = { ...share, assets: [{ ...shared, data: practice.data }] };
    const tampered = await preview(recipient, file(malformedPack));
    expect(tampered.issues).toContainEqual(expect.stringMatching(/failed content verification/));
    const incomplete = file({ ...incompletePack, contentHash: releaseContentHash(incompletePack) });
    const malformed = file({ ...malformedPack, contentHash: releaseContentHash(malformedPack) });
    for (const [source, issue] of [[incomplete, /missing file/], [malformed, /checksum/]] as const) {
      const staged = await preview(recipient, source);
      expect(staged.issues).toEqual([expect.stringMatching(issue)]);
      expect((await recipient.post(installUrl, command(source, staged.token))).status).toBe(409);
    }
    expect(await library(recipient)).toEqual({ latestSequence: 0, packages: [] });
    expect(await preview(recipient, file(share))).toMatchObject({ manifest: share, issues: [] });
    await install(recipient, file(share));
    const backup = join(tempDir(), "snapshot");
    await backupLibrary({ dataDir: recipientDirectory }, backup);
    expect(readFileSync(join(backup, "assets", shared.hash)).toString("base64")).toBe(shared.data);
    expect((await recipient.get(url + "/lessons")).json()).toEqual({ lessons: [] });
    await install(recipient, catalog(tool));
    for (const activity of share.activities) {
      const opened = await open(recipient, share.id, activity.id);
      expect(opened.status, opened.text).toBe(200);
      const snapshot = await recipient.snapshot(opened.json().lessonId);
      expect(snapshot.messages).toEqual([]);
      expect(snapshot.packMaterial).toMatchObject({ activity, packAuthor: pack.author, sources: share.sources,
        assets: [{ id: shared.id, hash: shared.hash, caption: shared.caption }] });
      expect(snapshot.packMaterial?.assets?.[0]).not.toHaveProperty("data");
    }
    const { latestSequence } = await library(recipient);
    const removed = await recipient.post(libraryUrl + "/uninstall", {
      kind: "capability.uninstall", commandId: cid(), id: tool.id, version: tool.version, after: latestSequence,
    });
    expect(removed.status, removed.text).toBe(200);
    expect((await library(recipient)).packages.map(({ manifest }) => manifest)).toEqual([share]);
    const reopened = await open(recipient, share.id, "find-fulcrum");
    expect(reopened.status, reopened.text).toBe(200);
    expect((await recipient.snapshot(reopened.json().lessonId)).packMaterial?.assets)
      .toMatchObject([{ id: shared.id, hash: shared.hash }]);
    expect((await recipient.get(url + "/assets/" + shared.hash)).status).toBe(200);
    expect(readFileSync(join(recipientDirectory, "assets", shared.hash)).toString("base64")).toBe(shared.data);
    for (const asset of [practice, missing, extra, privateAttachment]) {
      expect((await recipient.get(url + "/assets/" + asset.hash)).status).toBe(404);
    }
  });
});

describe("package swap validation", () => {
  it("rolls back a partially written update, including a newly staged dependency and event", () => {
    const db = new Database(":memory:");
    try {
      db.migrate();
      const packages = new PackageStore(db);
      const v1 = file({ ...pack, requires: [], activities: pack.activities.map((activity) => ({ ...activity, capabilities: [] })) });
      const v2 = file({ ...pack, version: "1.1.0" });
      packages.install(command(v1, packages.preview(v1).token));
      const before = packages.library();
      const upgrade = command(v2, packages.preview(v2).token);
      db.conn.exec(`
        CREATE TRIGGER fail_pack_event BEFORE INSERT ON package_events
        WHEN NEW.kind = 'lesson-pack'
        BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;
      `);
      expect(() => packages.install(upgrade)).toThrow("simulated write failure");
      expect(packages.library()).toEqual(before);
      expect(packages.events(1).events).toEqual([]);
      expect(db.get("SELECT command_id FROM package_receipts WHERE command_id = ?", upgrade.commandId)).toBeUndefined();
      db.conn.exec("DROP TRIGGER fail_pack_event");
      expect(packages.install(upgrade).sequence).toBe(3);
      expect(packages.library().packages.map((p) => p.manifest.version)).toEqual(["1.0.0", "1.1.0"]);
    } finally {
      db.close();
    }
  });

  it("updates a tool within the compatible major and protects dependent packs from incompatible releases", () => {
    const db = new Database(":memory:");
    try {
      db.migrate();
      const minor = { ...tool, version: "1.1.0" };
      const major = { ...tool, version: "2.0.0" };
      const packages = new PackageStore(db, () => [tool, minor, major, pack]);
      const installTo = (source: PackageSource) => packages.install(command(source, packages.preview(source).token));
      installTo(catalog(tool));
      installTo(catalog(pack));
      installTo(catalog(minor));
      expect(packages.resolveCapability(pack.requires[0]!).manifest.version).toBe(minor.version);
      expect(() => installTo(catalog(major))).toThrow("This release is incompatible");
      expect(packages.resolveCapability(pack.requires[0]!).manifest.version).toBe(minor.version);
    } finally {
      db.close();
    }
  });

  it("applies migration 0021 and later fills reserved migration numbers without deleting packages", () => {
    const db = new Database(":memory:");
    try {
      const beforeUninstall = MIGRATIONS.filter(([name]) => name !== "0053_package_uninstall.sql");
      db.migrate(beforeUninstall.filter(([name]) => name !== "0021_packages.sql"));
      expect(db.migrate(beforeUninstall)).toEqual(["0021_packages.sql"]);
      const packages = new PackageStore(db);
      const source = catalog(pack);
      const installed = packages.install(command(source, packages.preview(source).token));
      const before = packages.library();
      const store = new Store(db);
      const selection = { id: pack.id, version: pack.version, activityId: pack.activities[0]!.id };
      const { lessonId } = packages.openActivity(store, selection);
      const savedLesson = store.snapshot(lessonId);
      expect(db.migrate()).toEqual(["0053_package_uninstall.sql"]);
      expect(packages.events(0).events).toMatchObject(installed.result.installed.map(({ manifest, installedAt }) => ({
        type: "package.installed", result: { id: manifest.id, installedAt },
      })));
      const nextVersion = String(db.schemaVersion() + 1).padStart(4, "0");
      const extra = [`${nextVersion}_reserved_order_test.sql`, "CREATE TABLE package_migration_probe (id TEXT PRIMARY KEY)"] as const;
      const withBackfill = [...MIGRATIONS, extra];
      expect(db.migrate(withBackfill)).toEqual([extra[0]]);
      expect(db.migrate(withBackfill)).toEqual([]);
      expect(packages.library()).toEqual(before);
      expect(packages.openActivity(store, selection).lessonId).toBe(lessonId);
      expect(store.snapshot(lessonId)).toEqual(savedLesson);
    } finally {
      db.close();
    }
  });
});

describe("package manifest validation and engine resolution", () => {
  it.each([
    [{ ...tool, schemaVersion: 2 }, "schemaVersion"],
    [{ ...tool, version: "v1.0.0" }, "major.minor.patch"],
    [{ ...tool, compatibleHost: { minimum: "2.0.0", before: "2.0.0" } }, "minimum must be below before"],
    [{ ...tool, compatibleHost: { minimum: "current", before: "2.0.0" } }, "major.minor.patch"],
    [{ ...tool, contentHash: "abc" }, "lowercase SHA-256 digest"],
    [{ ...tool, permissions: ["network"] }, "read_activity"],
    [{ ...tool, permissions: ["read_activity", "read_activity"] }, "duplicate"],
    [{ ...tool, permissions: ["run_engine"] }, "exactly when an engine"],
    [{ ...pack, requires: [...pack.requires, ...pack.requires] }, "duplicate"],
    [{ ...pack, requires: [] }, "undeclared capability"],
    [{ ...pack, activities: [{ ...pack.activities[0], sourceIds: ["missing-credit"] }] }, "unknown source"],
    [{ ...pack, sources: [{ ...pack.sources[0], url: "javascript:alert(1)" }] }, "HTTPS"],
    [{ ...pack, permissions: ["read_activity"] }, "at most 0"],
  ])("rejects invalid manifests (%#)", (input, reason) => {
    expect(() => parsePackageManifest(input)).toThrow(String(reason));
  });

  it("rejects private executable manifests and unsafe engine declarations", async () => {
    const host = await startHost(tempDir());
    expect((await host.post(previewUrl, { type: "file", manifest: tool })).status).toBe(400);
    const engine = { kind: "npm-wasm", package: "@fixture/engine", version: "1.0.0", entry: "engine.wasm" };
    const manifest = { ...tool, permissions: ["run_engine"], engine };
    expect(parsePackageManifest(manifest)).toEqual(manifest);
    for (const entry of ["../engine.wasm", "/engine.wasm", "bin/../../engine.wasm", "engine.js"]) {
      expect(() => parsePackageManifest({ ...manifest, engine: { ...engine, entry } })).toThrow("entry");
    }
    expect(() => parsePackageManifest({ ...manifest, engine: { ...engine, package: "https://example.com/engine" } })).toThrow("npm package");
  });

  it("resolves exact npm and WASM entries, checks contents, and never loads package JavaScript", () => {
    const directory = realpathSync(tempDir());
    const modules = join(directory, "node_modules");
    const root = join(modules, "@fixture", "engine");
    const engine: EngineDependency = { kind: "npm-wasm", package: "@fixture/engine", version: "1.0.0", entry: "bin/engine.wasm" };
    expect(() => resolveEngine(engine, [modules])).toThrow("missing npm dependency");
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: engine.package, version: "2.0.0", exports: {} }));
    expect(() => resolveEngine(engine, [modules])).toThrow("found version 2.0.0");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: engine.package, version: engine.version, exports: {} }));
    expect(() => resolveEngine(engine, [modules])).toThrow("missing or invalid");
    const wasmEntry = join(root, engine.entry);
    writeFileSync(wasmEntry, "not WebAssembly");
    expect(() => resolveEngine(engine, [modules])).toThrow("missing or invalid");
    writeFileSync(wasmEntry, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
    expect(resolveEngine(engine, [modules])).toEqual({ root, entry: wasmEntry });

    const npm = { ...engine, kind: "npm" as const, entry: "index.js" };
    writeFileSync(join(root, npm.entry), 'throw new Error("Must not be evaluated during installation");');
    expect(resolveEngine(npm, [modules]).entry).toBe(join(root, npm.entry));
    symlinkSync(join(root, "..", "..", ".."), join(root, "outside"));
    writeFileSync(join(directory, "external.js"), "external");
    expect(() => resolveEngine({ ...npm, entry: "outside/external.js" }, [modules])).toThrow("missing or invalid");
  });

  it("blocks an unavailable engine and installs only after the host can resolve the registered tool and engine", () => {
    const db = new Database(":memory:");
    try {
      db.migrate();
      const missingEngine: CapabilityManifest = {
        ...tool,
        tool: "engine-backed-grid",
        engine: { kind: "npm-wasm", package: "@fixture/grid-engine", version: "1.0.0", entry: "grid.wasm" },
        permissions: ["read_activity", "run_engine"],
      };
      const modules = join(realpathSync(tempDir()), "node_modules");
      const registered = new Map<string, CapabilityTool>([
        [missingEngine.tool, { permissions: ["read_activity", "run_engine"], run: () => 5 }],
      ]);
      const packages = new PackageStore(db, () => [pack, missingEngine], (manifest) =>
        resolveRuntime(manifest, registered, (engine) => resolveEngine(engine, [modules])));
      const source = catalog(pack);
      const preview = packages.preview(source);
      expect(preview.dependencies).toMatchObject([{
        status: "unavailable", issue: expect.stringContaining("missing npm dependency @fixture/grid-engine@1.0.0"),
      }]);
      expect(() => packages.install(command(source, preview.token))).toThrow("Measure the diagonal");
      expect(packages.library()).toEqual({ packages: [], latestSequence: 0 });

      const engine = missingEngine.engine!;
      const root = join(modules, engine.package);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: engine.package, version: engine.version }));
      const entry = join(root, engine.entry);
      writeFileSync(entry, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
      const ready = packages.preview(source);
      expect(ready.dependencies[0]?.status).toBe("available");
      expect(() => packages.install(command(source, preview.token))).toThrow("dependencies changed");
      expect(packages.install(command(source, ready.token)).sequence).toBe(2);
      expect(packages.resolveCapability(pack.requires[0]!).engine).toEqual({ root, entry });
      expect(() => resolveRuntime({ ...missingEngine, permissions: ["run_engine"] }, registered)).toThrow("compatible tool");
    } finally {
      db.close();
    }
  });
});
