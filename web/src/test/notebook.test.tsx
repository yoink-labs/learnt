// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyEvent, emptyCanvas, fromSnapshot, type Attempt, type CanvasObject, type NotebookPage, type NotebookPageEvent,
} from "@learnt/protocol";
import { App } from "../App.tsx";
import { parseRoute } from "../router.ts";

const mocks = vi.hoisted(() => ({
  command: vi.fn(), label: vi.fn(), position: vi.fn(), savePosition: vi.fn(),
  history: vi.fn(), adopt: vi.fn(), revision: vi.fn(), working: { state: null as unknown },
  feed: { state: null as unknown, connection: "live", error: null },
  getSelected: vi.fn((): string | null => null),
  setSelected: vi.fn(),
  explorations: vi.fn(),
  explorationCommand: vi.fn(),
  resume: {
    restored: { draft: "", selection: null, anchor: null },
    keeper: { revision: 0, change() {}, select() {}, flush() {} },
    noteAnchor() {}, flushAnchor() {},
  },
}));
vi.mock("../useLesson.ts", () => ({ useLesson: () => mocks.feed }));
vi.mock("../useResume.ts", () => ({
  CLIENT_ID: "test-client",
  useResume: () => mocks.resume,
}));
vi.mock("../canvas/useViewState.ts", () => ({
  useViewState: () => ({
    view: { viewport: { x: 0, y: 0, zoom: 1 }, selectedObjectId: mocks.getSelected(), split: null },
    restored: true, setViewport() {}, setSelected: mocks.setSelected, setSplit() {},
  }),
}));
vi.mock("../canvas/useCanvas.ts", () => ({
  useCanvas: () => ({
    state: mocks.working.state, historyView: { preview: null },
    answerView: { questions: [] },
    history: { showVersion: mocks.history, returnToLive: () => {} }, sync: { idle: async () => {}, adopt: mocks.adopt },
  }),
}));
vi.mock("../canvas/CanvasPane.tsx", () => ({
  CanvasPane: ({ notebookLinks, attemptTarget, work }: {
    notebookLinks: React.ReactNode; attemptTarget: { attempt: Attempt } | null;
    work: { state: { objects: Record<string, CanvasObject> } };
  }) => <div aria-label="Test canvas">
    {Object.values(work.state.objects).map((obj) => <span key={obj.id}>{obj.text} · {obj.createdBy}</span>)}
    {notebookLinks}
    {attemptTarget && <span>Attempt {attemptTarget.attempt.number}</span>}
  </div>,
}));
vi.mock("../api.ts", async (original) => {
  const actual = await original<typeof import("../api.ts")>();
  return {
    ...actual,
    libraryApi: () => ({ explorationCommand: mocks.explorationCommand }),
    api: {
      command: mocks.command,
      session: async () => ({ demo: true }),
      tutor: async () => null,
      observations: async () => null,
      lessonCards: async () => ({ cards: [] }),
      concepts: async () => ({ connections: [] }),
      explorations: mocks.explorations,
      explorationCommand: mocks.explorationCommand,
      notebookPosition: mocks.position,
      notebookRevision: mocks.revision,
      saveNotebookPosition: mocks.savePosition,
    },
  };
});
vi.mock("../canvas/canvasApi.ts", () => ({ canvasApi: { command: mocks.label } }));
vi.mock("../math/typesetQueue.ts", async () => {
  const { typeset } = await import("../math/typeset.ts");
  return { queueTypeset: (job: { latex: string; display: boolean; done(value: string | null): void }) => {
    job.done(typeset(job.latex, job.display));
    return () => {};
  } };
});

const id = "lesson-1";
const date = "2026-12-04T00:00:00Z";
const source = { turnId: "turn-1", messageId: "message-1", canvasSequence: 1 };
const page: NotebookPage = {
  id: "rings", title: "Distance rings", revision: 1, createdBy: "tutor", author: "tutor", source, updatedAt: date,
  blocks: [
    { kind: "passage", id: "explanation", text: "A radius $r$ follows $$r=ct$$", createdBy: "tutor", author: "tutor", source },
    { kind: "diagram", id: "placement", objectIds: ["ring-a"], createdBy: "tutor", author: "tutor", source },
  ],
};
const ring: CanvasObject = {
  id: "ring-a", lessonId: id, kind: "ring", x: 10, y: 20, width: 200, height: 200, text: "Satellite A",
  revision: 1, deleted: false, author: "tutor", createdBy: "tutor", createdAt: date, updatedAt: date,
};
const starter = fromSnapshot({
  schemaVersion: 1, lesson: { id, title: "GPS", createdAt: date, updatedAt: date, latestSequence: 1 },
  latestSequence: 1, messages: [], turns: [], objects: [ring],
});

let root: Root;
let mount: HTMLElement;
const get = <T extends HTMLElement = HTMLElement>(selector: string) => {
  const el = mount.querySelector<T>(selector);
  expect(el, selector).toBeTruthy();
  return el!;
};
const click = async (element: HTMLElement) => { await act(async () => { element.click(); }); };
const button = (text: string, parent: ParentNode = mount) => {
  const el = [...parent.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
  expect(el, text).toBeTruthy();
  return el!;
};
const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const render = () => act(async () => { root.render(<App />); });
const follow = (hash: string) => act(async () => {
  history.pushState(null, "", hash);
  window.dispatchEvent(new Event("hashchange"));
});
const workspace = () => get("main.classroom");
const notebook = () => get('[aria-label="Lesson notebook"]');

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  history.replaceState(null, "", `#/lessons/${id}`);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  });
  mocks.position.mockResolvedValue({ position: null });
  mocks.revision.mockResolvedValue({ page });
  mocks.savePosition.mockResolvedValue({});
  mocks.command.mockResolvedValue({ result: {} });
  mocks.explorations.mockResolvedValue({ origin: null, branches: [], suggestions: {}, pending: null });
  mocks.getSelected.mockReturnValue(null);
  mocks.feed.state = starter;
  mocks.working.state = { ...emptyCanvas(id), objects: { [ring.id]: ring } };
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
});

it("keeps a picked file with the original lesson after exploring and returning", async () => {
  const childId = "detour";
  const message = { id: "original", lessonId: id, turnId: "original-turn", author: "learner" as const, text: "Original question", createdAt: date, position: 1 };
  mocks.feed.state = { ...starter, messages: [message] };
  mocks.explorations.mockImplementation(async (lessonId: string) => ({
    origin: lessonId === childId ? { lessonId: childId, parentId: id, anchor: message } : null,
    branches: [], suggestions: {}, pending: null,
  }));
  mocks.explorationCommand.mockResolvedValueOnce({ result: { lessonId: childId } })
    .mockResolvedValueOnce({ result: { parentId: id } });
  await render();
  const photo = get('[aria-label="Add photo"]');
  expect(photo.textContent).toBe("Add photo");
  await click(photo);
  const options = get('[aria-label="Photo and file options"]');
  expect([...options.querySelectorAll("strong")].map((item) => item.textContent)).toEqual(["Take photo", "Photo library", "Choose file"]);
  await act(async () => {
    options.querySelector("button")!.focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(photo.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(photo);

  const picker = get<HTMLInputElement>('[aria-label="Choose attachment files"]');
  Object.defineProperty(picker, "files", { value: [new File(["image"], "working.png", { type: "image/png" })] });
  await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(get('[aria-label="Attachments"]').textContent).toContain("working.png");

  await click(get('button[aria-label="Message actions"]'));
  await click(button("Explore here"));
  expect(mocks.explorationCommand).toHaveBeenCalledWith(id, expect.objectContaining({ kind: "exploration.start", messageId: message.id }));
  expect(location.hash).toBe(`#/lessons/${childId}`);
  await act(async () => { window.dispatchEvent(new Event("hashchange")); });
  expect(mount.querySelector('[aria-label="Attachments"]')).toBeNull();
  expect(get('nav[aria-label="Explorations"] [aria-current="page"]').textContent).toBe("Current exploration");
  expect(get<HTMLAnchorElement>('nav[aria-label="Explorations"] a').hash).toBe(`#/lessons/${id}`);

  await click(button("Save tangent & return"));
  expect(location.hash).toBe(`#/lessons/${id}`);
  await act(async () => { window.dispatchEvent(new Event("hashchange")); });
  expect(get('[aria-label="Attachments"]').textContent).toContain("working.png");
});

it("passes only the selected message text to the connection form and returns focus", async () => {
  const message = { id: "original", lessonId: id, turnId: "original-turn", author: "learner" as const,
    text: "Angles share a vertex.", createdAt: date, position: 1 };
  mocks.feed.state = { ...starter, messages: [message] };
  await render();
  const text = get(".msg__bubble [data-source-start]").firstChild!;
  await act(async () => {
    const range = document.createRange();
    range.setStart(text, 7);
    range.setEnd(text, 12);
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  const actions = get('[aria-label="Selected passage"]');
  const connect = button("Connect passage", actions);
  await act(async () => {
    connect.focus();
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  await click(connect);
  expect(get(".concept-form blockquote").textContent).toBe("share");
  await click(button("Close", get(".concept-peek--lesson")));
  expect(document.activeElement).toBe(get('button[aria-label="Message actions"]'));
});

describe("notebook in the classroom", () => {
  it("keeps the same chat input, draft, cursor and canvas view when a tutor edit is replayed, then offers Undo", async () => {
    await render();
    const input = get<HTMLTextAreaElement>(".composer__input");
    input.focus();
    await type(input, "My follow-up draft");
    input.setSelectionRange(3, 8);
    const event: NotebookPageEvent = {
      schemaVersion: 1, sequence: 2, type: "notebook.page_changed", lessonId: id, commandId: "tutor-edit",
      result: { pageId: page.id, page },
    };
    mocks.feed.state = applyEvent(starter, event);
    await render();

    expect(workspace().classList.contains("classroom--notebook")).toBe(false);
    expect(get(".composer__input")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["My follow-up draft", 3, 8]);
    await click(button("Notebook"));
    expect(get(".composer__input")).toBe(input);
    expect(input.value).toBe("My follow-up draft");
    expect(get('section[aria-label="Tutor edit"]').textContent).toContain("Composed this page");
    await click(button("Undo", notebook()));
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({ kind: "notebook.undo", pageId: page.id, expectedRevision: 1 }));
  });

  it("closes tutor review when switching between pages at the same revision", async () => {
    mocks.feed.state = { ...starter, notebook: [page, { ...page, id: "second", title: "Second" }] };
    await render();
    await click(button("Notebook"));
    await click(button("Review edit", notebook()));
    expect(button("Review edit", notebook()).getAttribute("aria-expanded")).toBe("true");
    await click(get('[data-page-id="second"]'));
    expect(button("Review edit", notebook()).getAttribute("aria-expanded")).toBe("false");
  });

  it("preserves label edits made while an earlier label save is pending", async () => {
    mocks.feed.state = { ...starter, notebook: [page] };
    let finish!: (value: unknown) => void;
    mocks.label.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await render();
    await click(button("Notebook"));
    await click(button("Edit label", notebook()));
    const input = get<HTMLInputElement>('[aria-label="Diagram label"]');
    await type(input, "First label");
    await click(button("Save label", notebook()));
    await type(input, "Newer label");
    await act(async () => finish({ result: { object: { ...ring, revision: 2, text: "First label" } } }));
    expect(get<HTMLInputElement>('[aria-label="Diagram label"]').value).toBe("Newer label");
  });

  it("places editable diagrams beside passages, uses the math renderer and links both live views and the source exchange", async () => {
    mocks.feed.state = { ...starter, notebook: [page] };
    mocks.getSelected.mockReturnValue(ring.id);
    await render();
    await click(button("Notebook"));
    expect(get(".notebook-sheet__split").querySelector("figure")).toBeTruthy();
    expect(get(".notebook-prose").querySelectorAll("math")).toHaveLength(2);
    expect(get(".equation--block math").getAttribute("display")).toBe("block");

    await click(button("Edit label", notebook()));
    await type(get<HTMLInputElement>('[aria-label="Diagram label"]'), "Measured range A");
    const updated = { ...ring, text: "Measured range A", revision: 2, author: "learner" as const };
    mocks.label.mockResolvedValue({ result: { object: updated } });
    await click(button("Save label", notebook()));
    expect(mocks.label).toHaveBeenCalledWith(id, expect.objectContaining({ kind: "object.label", objectId: ring.id, expectedRevision: 1, text: updated.text }));
    expect(mocks.adopt).toHaveBeenCalledWith([updated]);
    mocks.working.state = { ...emptyCanvas(id), objects: { [ring.id]: updated } };
    await render();
    expect(get(".notebook-diagram__caption").textContent).toContain("Measured range ATutor");
    await click(button("Open on canvas ↗", notebook()));
    expect(workspace().classList.contains("classroom--notebook")).toBe(false);
    expect(get('[aria-label="Test canvas"]').textContent).toContain("Measured range A · tutor");
    await click(button("Notebook · Distance rings ↗"));
    expect(document.activeElement).toBe(get("figure"));
    const link = get<HTMLAnchorElement>('.notebook-tutor a');
    expect(link.textContent).toContain("From this exchange");
    const route = parseRoute(link.hash);
    expect(route).toEqual({ name: "lesson", lessonId: id, target: { kind: "message", id: source.messageId, canvasSequence: 1 } });
    await follow(link.hash);
    expect(mocks.history).toHaveBeenCalledWith(1);
    expect(workspace().classList.contains("classroom--notebook")).toBe(false);
  });

  it("lands on a search result by page and block ID after the page is renamed", async () => {
    const renamed = { ...page, title: "Receiver geometry", revision: 2, author: "learner" as const, source: null };
    const first = { ...renamed, id: "first", title: "Measurements" };
    mocks.feed.state = { ...starter, notebook: [first, renamed] };
    mocks.position.mockResolvedValue({ position: { pageId: first.id, scrollTop: 240 } });
    history.replaceState(null, "", `#/lessons/${id}?notebook=${page.id}&block=explanation`);
    await render();

    expect(get("h1").textContent).toBe(renamed.title);
    expect(document.activeElement).toBe(get('[data-notebook-block="explanation"]'));
    expect(get<HTMLAnchorElement>('[data-notebook-block="explanation"] a').hash).toBe(
      `#/lessons/${id}?message=${source.messageId}&at=1`,
    );
    await follow(`#/lessons/${id}?notebook=${page.id}&block=placement`);
    expect(document.activeElement).toBe(get('[data-notebook-block="placement"]'));
  });

  it("creates from the keyboard, moves by stable ID, and restores the saved page and scroll position", async () => {
    const second = { ...page, id: "second", title: "Second page" };
    mocks.feed.state = { ...starter, notebook: [page, second] };
    mocks.position.mockResolvedValue({ position: { pageId: second.id, scrollTop: 240 } });
    localStorage.setItem(`learnt:workspace:${id}`, "notebook");
    await render();
    expect(get("h1").textContent).toBe("Second page");
    expect(get(".notebook__scroll").scrollTop).toBe(240);
    const item = button("2Second page", notebook());
    item.focus();
    await act(async () => { item.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true })); });
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({ kind: "notebook.reorder", pageId: second.id, direction: -1, expectedOrder: [page.id, second.id] }));
    // Synthesized activation is the same click emitted by a native button on Enter/Space.
    const create = button("+ Page", notebook());
    create.focus();
    await click(create);
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({ kind: "notebook.compose", title: "Untitled page" }));
  });

  it("adds a live placement after a written explanation", async () => {
    const custom = { ...page, blocks: [page.blocks[0]!] };
    mocks.feed.state = { ...starter, notebook: [custom] };
    await render();
    await click(button("Notebook"));
    await click(button("Place diagram beside passage", notebook()));
    await click(get('fieldset input[type="checkbox"]'));
    await click(button("Place diagram", notebook()));
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({
      kind: "notebook.compose", pageId: page.id, expectedRevision: page.revision,
      blocks: [
        { id: "explanation", kind: "passage", text: expect.any(String) },
        { id: expect.any(String), kind: "diagram", objectIds: [ring.id] },
      ],
    }));
  });

  it("replaces only the equation at the passage cursor and saves its LaTeX", async () => {
    mocks.feed.state = { ...starter, notebook: [page] };
    await render();
    await click(button("Notebook"));
    await click(button("Edit passage", notebook()));
    const passage = get<HTMLTextAreaElement>(".notebook-editor textarea");
    passage.setSelectionRange(10, 10);
    await click(button("Equation editor", notebook()));
    const dialog = get<HTMLDialogElement>(".equation-dialog");
    const sourceInput = get<HTMLTextAreaElement>(".equation-dialog textarea");
    expect(sourceInput.value).toBe("r");
    await type(sourceInput, String.raw`\frac{1}{2}`);
    await click(button("Save equation", dialog));
    const text = String.raw`A radius $\frac{1}{2}$ follows $$r=ct$$`;
    expect(passage.value).toBe(text);
    expect(get(".notebook-editor__preview .equation__typeset")).toBeTruthy();
    await click(button("Save passage", notebook()));
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({
      kind: "notebook.compose", pageId: page.id, expectedRevision: page.revision,
      blocks: [{ id: "explanation", kind: "passage", text }, expect.objectContaining({ id: "placement" })],
    }));
  });

  it("keeps a passage draft visible when a tutor edits the same passage and waits for explicit review", async () => {
    mocks.feed.state = { ...starter, notebook: [page] };
    await render();
    await click(button("Notebook"));
    await click(button("Edit passage", notebook()));
    const editor = get<HTMLTextAreaElement>(".notebook-editor textarea");
    await type(editor, "My explanation");
    editor.setSelectionRange(3, 8);
    mocks.feed.state = {
      ...starter, sequence: 2, notebook: [{
        ...page, revision: 2,
        blocks: page.blocks.flatMap((block) => block.kind === "passage" ? [{ ...block, text: "Tutor changed this" }] : []),
      }],
    };
    await render();
    expect(get(".notebook-editor textarea")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual(["My explanation", 3, 8]);
    expect(get(".notebook-editor__conflict").textContent).toContain("Tutor changed this");
    expect(button("Save passage", notebook()).disabled).toBe(true);
    await click(button("Review edit", notebook()));
    expect(get(".notebook-tutor__review").textContent).toContain("Undo restores revision 1 as a new revision.");
    expect(get(".notebook-tutor__review").textContent).toContain("Tutor changed this");
    expect(get(".notebook-tutor__review").textContent).toContain("Removed 1 passage or placement.");
    await click(button("Keep my draft", notebook()));
    await click(button("Save passage", notebook()));
    expect(mocks.command).toHaveBeenCalledWith(id, expect.objectContaining({
      kind: "notebook.compose", expectedRevision: 2, blocks: [
        { id: "explanation", kind: "passage", text: "My explanation" },
      ],
    }));
  });

  it("keeps editing the same page when another client reorders the outline", async () => {
    const second = { ...page, id: "second", title: "Second" };
    mocks.feed.state = { ...starter, notebook: [page, second] };
    await render();
    await click(button("Notebook"));
    await click(button("Edit passage", notebook()));
    const editor = get<HTMLTextAreaElement>(".notebook-editor textarea");
    await type(editor, "Unfinished explanation");
    editor.setSelectionRange(2, 6);
    mocks.feed.state = { ...starter, sequence: 2, notebook: [second, page] };
    await render();
    expect(get(".notebook-editor textarea")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual(["Unfinished explanation", 2, 6]);
  });

  it("keeps the draft mounted when undo removes a tutor-created page", async () => {
    mocks.feed.state = { ...starter, notebook: [page] };
    await render();
    await click(button("Notebook"));
    await click(button("Edit passage", notebook()));
    const editor = get<HTMLTextAreaElement>(".notebook-editor textarea");
    await type(editor, "My draft on the tutor’s page");
    editor.setSelectionRange(3, 8);
    mocks.feed.state = { ...starter, sequence: 2, notebook: [] };
    await render();
    expect(get(".notebook-editor textarea")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual(["My draft on the tutor’s page", 3, 8]);
    expect(notebook().textContent).toContain("The page is unavailable. Your draft is still here.");
    expect(button("Save passage", notebook()).disabled).toBe(true);
  });
});
