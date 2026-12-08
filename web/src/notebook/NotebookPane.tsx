import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  NOTEBOOK_BLOCK_LIMIT, NOTEBOOK_DIAGRAM_OBJECT_LIMIT, NOTEBOOK_PAGE_LIMIT, NOTEBOOK_PASSAGE_LIMIT, NOTEBOOK_TITLE_LIMIT,
  equationAt, groupNotebookBlocks, notebookBlockInput, notebookEditChanges, notebookSourceLink, searchLink,
  type CanvasObject, type ComposeNotebookCommand, type NotebookBlock, type NotebookCommand, type NotebookPage,
  type NotebookSource,
} from "@learnt/protocol";
import { api, newCommandId } from "../api.ts";
import { errorText } from "../chat.ts";
import type { ConnectionSeed } from "../concepts/Concepts.tsx";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { replaceEquation, type EquationTarget } from "../math/equationEdit.ts";
import { DiagramArt, DiagramCaption } from "./Diagram.tsx";
import { currentPassage, passagePatch, type PassageDraft } from "./model.ts";
import { NotebookPackExport } from "./NotebookPackExport.tsx";
import { PassageHistory } from "./PassageHistory.tsx";
import { useNotebookPosition } from "./useNotebookPosition.ts";
import "./notebook.css";

export type NotebookTarget = { pageId: string; objectId?: string; blockId?: string };
type WithoutCommandId<T> = T extends NotebookCommand ? Omit<T, "commandId"> : never;
export type NotebookIntent = WithoutCommandId<NotebookCommand>;

interface Props {
  active: boolean;
  lessonId: string;
  lessonTitle: string;
  pages: NotebookPage[] | undefined;
  objects: CanvasObject[];
  target: NotebookTarget | null;
  busy: boolean;
  mathKeyboard: boolean;
  error: string | null;
  run(command: NotebookIntent): Promise<boolean>;
  label(objectId: string, revision: number, text: string): Promise<boolean>;
  openCanvas(objectId: string): void;
  connect(seed: ConnectionSeed, trigger: HTMLButtonElement): void;
}

const ident = () => newCommandId();

export function NotebookPane({ active, lessonId, lessonTitle, pages, objects, target, busy, mathKeyboard, error, run, label, openCanvas, connect }: Props) {
  const { initial, save } = useNotebookPosition(lessonId);
  const [selected, setSelected] = useState<{ id: string; scrollTop: number }>();
  const [draft, setDraft] = useState<PassageDraft | null>(null);
  const [equation, setEquation] = useState<{
    draft: PassageDraft; target: EquationTarget; saved?: boolean; trigger?: HTMLButtonElement;
  } | null>(null);
  const passageInput = useRef<HTMLTextAreaElement>(null);
  const equationReturn = useRef<{ trigger?: HTMLButtonElement } | null>(null);
  const closeEquation = () => {
    equationReturn.current = { trigger: equation?.trigger };
    setEquation(null);
  };
  // A save closes the editor after an await, so its render can land after the next frame.
  // The page stays inert until the modal is gone: return focus in the commit that removes it.
  useLayoutEffect(() => {
    if (equation || !equationReturn.current) return;
    const { trigger } = equationReturn.current;
    equationReturn.current = null;
    (trigger?.isConnected ? trigger : passageInput.current)?.focus({ preventScroll: true });
  }, [equation]);
  const [addingDiagram, setAddingDiagram] = useState<{ pageId: string; id: string; after?: string; ids: string[] } | null>(null);
  const pendingPageId = useRef<string>();
  const outline = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const handledTarget = useRef<NotebookTarget | null>(null);
  const restoredPage = useRef<string | null>(null);

  const selection = selected ?? (initial ? { id: initial.pageId, scrollTop: initial.scrollTop } : undefined);
  const page = pages?.find((entry) => entry.id === selection?.id) ?? pages?.[0];
  const scrollTop = selection?.id === page?.id ? selection?.scrollTop ?? 0 : 0;
  const order = pages?.map((entry) => entry.id) ?? [];
  const indices = new Map(order.map((id, index) => [id, index]));
  const objectMap = new Map(objects.map((object) => [object.id, object]));

  const startDraft = (edit: PassageDraft) => {
    setSelected({ id: edit.pageId, scrollTop: scroller.current?.scrollTop ?? 0 });
    setDraft(edit);
  };

  const choose = (id: string) => {
    if (page?.id === id) return;
    setSelected({ id, scrollTop: 0 });
  };

  useLayoutEffect(() => {
    if (!active || !page || !scroller.current || initial === undefined && !selected) return;
    if (restoredPage.current === page.id) return;
    restoredPage.current = page.id;
    scroller.current.scrollTop = scrollTop;
    save({ pageId: page.id, scrollTop: Math.round(scroller.current.scrollTop) });
  }, [active, initial, page?.id, scrollTop, selected]);

  useLayoutEffect(() => {
    if (!active || !target || handledTarget.current === target || !pages?.some((entry) => entry.id === target.pageId)) return;
    setSelected({ id: target.pageId, scrollTop: page?.id === target.pageId ? scroller.current?.scrollTop ?? 0 : 0 });
    if (page?.id !== target.pageId) return;
    handledTarget.current = target;
    const selector = target.blockId ? `[data-notebook-block="${CSS.escape(target.blockId)}"]`
      : target.objectId ? `[data-placed-object~="${CSS.escape(target.objectId)}"]` : "h1";
    const element = scroller.current?.querySelector<HTMLElement>(selector) ?? scroller.current?.querySelector<HTMLElement>("h1");
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  }, [active, page?.id, pages, target]);


  const create = async () => {
    const pageId = pendingPageId.current ??= ident();
    if (await run({ kind: "notebook.compose", pageId, title: "Untitled page" })) {
      pendingPageId.current = undefined;
      setSelected({ id: pageId, scrollTop: 0 });
      setDraft({ kind: "title", pageId, text: "Untitled page", base: "Untitled page" });
    }
  };

  const move = (id: string, direction: -1 | 1) => {
    const index = indices.get(id);
    if (index === undefined || index + direction < 0 || index + direction >= order.length) return;
    void run({ kind: "notebook.reorder", pageId: id, direction, expectedOrder: order });
  };

  const onOutlineKey = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const index = indices.get(id);
    if (index === undefined) return;
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === "ArrowUp" ? -1 : 1;
    if (event.altKey && event.key.startsWith("Arrow")) {
      move(id, direction);
      return;
    }
    const next = event.key === "Home" ? 0 : event.key === "End" ? order.length - 1 : index + direction;
    const nextId = order[next];
    if (!nextId) return;
    choose(nextId);
    outline.current?.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(nextId)}"]`)?.focus();
  };

  const compose = (fields: Pick<ComposeNotebookCommand, "title" | "blocks">) => page
    ? run({ kind: "notebook.compose", pageId: page.id, expectedRevision: page.revision, ...fields })
    : Promise.resolve(false);

  const savePassage = (edit: PassageDraft) => {
    if (!page || currentPassage(page, edit) !== edit.base || edit.pageId !== page.id) return Promise.resolve(false);
    return compose(passagePatch(page, edit));
  };

  const saveDraft = async (event: FormEvent) => {
    event.preventDefault();
    if (draft && await savePassage(draft)) setDraft((current) => current === draft ? null : current);
  };

  const renderEditor = (edit: PassageDraft, current: string | null, editable: boolean) => (
    <form className="notebook-editor" onSubmit={(event) => void saveDraft(event)}>
      <label>
        <span className="notebook-editor__label">{edit.kind === "title" ? "Page title" : "Passage"}</span>
        {edit.kind === "title" ? (
          <input value={edit.text} maxLength={NOTEBOOK_TITLE_LIMIT} autoFocus
            onFocus={(event) => { if (event.currentTarget.value === "Untitled page") event.currentTarget.select(); }}
            onChange={(event) => setDraft({ ...edit, text: event.target.value })} />
        ) : (
          <textarea ref={passageInput} rows={5} autoFocus value={edit.text} maxLength={NOTEBOOK_PASSAGE_LIMIT}
            onChange={(event) => setDraft({ ...edit, text: event.target.value })} />
        )}
      </label>
      {editable && edit.base !== current && (
        <div className="notebook-editor__conflict" role="status">
          <strong>A newer revision is saved</strong>
          <div className="notebook-prose">{current === null ? "The passage was removed." : <Prose text={current} />}</div>
          <button type="button" className="link-btn" onClick={() => {
            if (edit.kind === "title") setDraft({ ...edit, base: current ?? "" });
            else setDraft({ ...edit, base: current });
          }}>Keep my draft</button>
        </div>
      )}
      {edit.kind === "passage" && <div className="notebook-prose notebook-editor__preview"><Prose text={edit.text} provisional
        onEditEquation={editable ? (target, trigger) => setEquation({ draft: edit, target, trigger }) : undefined} /></div>}
      <div className="notebook__actions">
        {edit.kind === "passage" && <button type="button" className="btn btn--secondary btn--small"
          onClick={() => {
            const field = passageInput.current;
            if (field) setEquation({ draft: edit, target: equationAt(edit.text, field.selectionStart, field.selectionEnd) });
          }}>Equation editor</button>}
        <button className="btn btn--primary btn--small" disabled={!editable || busy || !edit.text.trim() || edit.base !== current}>Save {edit.kind}</button>
        <button type="button" className="link-btn" onClick={() => setDraft(null)}>Cancel</button>
      </div>
    </form>
  );

  const addDiagram = async (event: FormEvent) => {
    event.preventDefault();
    if (!page || addingDiagram?.pageId !== page.id || !addingDiagram.ids.length) return;
    const blocks = page.blocks.map(notebookBlockInput);
    if (blocks.some((block) => block.id === addingDiagram.id)) {
      setAddingDiagram(null);
      return;
    }
    const after = addingDiagram.after ? blocks.findIndex((entry) => entry.id === addingDiagram.after) : blocks.length - 1;
    blocks.splice(after + 1, 0, { id: addingDiagram.id, kind: "diagram", objectIds: addingDiagram.ids });
    if (await compose({ blocks })) setAddingDiagram(null);
  };

  const diagramPicker = page && addingDiagram?.pageId === page.id && (
    <form className="notebook-picker" onSubmit={(event) => void addDiagram(event)}>
      <fieldset>
        <legend>Choose canvas objects</legend>
        {objects.length === 0 && <p className="meta">Add an object on the canvas first.</p>}
        {objects.map((o) => (
          <label key={o.id}>
            <input type="checkbox" checked={addingDiagram.ids.includes(o.id)}
              disabled={!addingDiagram.ids.includes(o.id) && addingDiagram.ids.length >= NOTEBOOK_DIAGRAM_OBJECT_LIMIT}
              onChange={(event) => setAddingDiagram({
                ...addingDiagram,
                ids: event.target.checked ? [...addingDiagram.ids, o.id] : addingDiagram.ids.filter((id) => id !== o.id),
              })} />
            <span>{o.text || o.kind}</span>
          </label>
        ))}
      </fieldset>
      {addingDiagram.after && !page.blocks.some((block) => block.id === addingDiagram.after) && <p className="meta">The original passage was removed.</p>}
      <div className="notebook__actions">
        <button className="btn btn--primary btn--small" disabled={busy || !addingDiagram.ids.length || (!!addingDiagram.after && !page.blocks.some((block) => block.id === addingDiagram.after))}>Place diagram</button>
        <button type="button" className="link-btn" onClick={() => setAddingDiagram(null)}>Cancel</button>
      </div>
    </form>
  );

  const startDiagram = (after?: string) => {
    if (page) setAddingDiagram({ pageId: page.id, id: ident(), after, ids: [] });
  };

  const renderBlock = (block: NotebookBlock) => {
    if (!page) return null;
    const source = block.source && (
      page.author !== "tutor" || block.source.turnId !== page.source?.turnId ||
      block.source.canvasSequence !== page.source.canvasSequence
    ) ? block.source : null;
    if (block.kind === "passage") {
      const edit: PassageDraft = { kind: "passage", pageId: page.id, id: block.id, text: block.text, base: block.text };
      return (
        <section className="notebook-passage" key={block.id} tabIndex={-1} data-notebook-block={block.id} aria-label="Notebook passage">
          {block.createdBy === "tutor" || block.author === "tutor" ? (
            <div className="notebook-passage__byline"><span className="badge badge--tutor">Tutor</span>{block.author === "learner" && <small>Edited by you</small>}</div>
          ) : null}
          <div className="notebook-prose">{block.text ? <Prose text={block.text} copy onEditEquation={!draft ? (target, trigger) => {
            if (!busy) setEquation({ draft: edit, target, trigger, saved: true });
          } : undefined} /> : "Empty passage"}</div>
          <div className="notebook__actions">
            <button type="button" className="link-btn" disabled={!!draft} onClick={() => startDraft(edit)}>Edit passage</button>
            <button type="button" className="link-btn" disabled={busy || !block.text.trim()} onClick={(event) => connect({
              source: { kind: "notebook", lessonId, pageId: page.id, blockId: block.id, revision: page.revision },
              preview: block.text.slice(0, 250),
            }, event.currentTarget)}>Connect</button>
            {!addingDiagram && <button type="button" className="link-btn" disabled={page.blocks.length >= NOTEBOOK_BLOCK_LIMIT} onClick={() => startDiagram(block.id)}>Place diagram beside passage</button>}
            {source && <SourceLink lessonId={lessonId} pageId={page.id} blockId={block.id} source={source} />}
          </div>
          {page.revision > 1 && (
            <PassageHistory key={`${lessonId}:${page.id}:${page.revision}`}
              lessonId={lessonId} pageId={page.id} blockId={block.id} revision={page.revision} />
          )}
          {addingDiagram?.after === block.id && diagramPicker}
        </section>
      );
    }

    const live = block.objectIds.flatMap((id) => {
      const object = objectMap.get(id);
      return object ? [object] : [];
    });
    return (
      <figure className="notebook-diagram" key={block.id} tabIndex={-1} data-notebook-block={block.id} data-placed-object={block.objectIds.join(" ")}>
        <DiagramArt objects={live} />
        <figcaption>
          {live.length !== block.objectIds.length && <p className="meta">Some objects in this diagram were removed from the canvas.</p>}
          {source && <div className="notebook-diagram__caption"><SourceLink lessonId={lessonId} pageId={page.id} blockId={block.id} source={source} /></div>}
          {live.map((object) => <DiagramCaption key={object.id} object={object} busy={busy} save={label} open={openCanvas} />)}
          <button type="button" className="link-btn notebook-diagram__remove" disabled={busy}
            onClick={() => void compose({ blocks: page.blocks.filter((entry) => entry.id !== block.id).map(notebookBlockInput) })}>Remove placement</button>
        </figcaption>
      </figure>
    );
  };

  const draftPage = page && draft?.pageId === page.id ? page : null;
  const draftPageMissing = !!pages && !!draft && !pages.some((entry) => entry.id === draft.pageId);
  return (
    <section className="notebook" aria-label="Lesson notebook">
      <nav ref={outline} className="notebook-outline" aria-label="Notebook pages">
        <header>
          <h2>Pages</h2>
          <button type="button" className="btn btn--secondary btn--small" disabled={busy || !!draft || !pages || pages.length >= NOTEBOOK_PAGE_LIMIT} onClick={() => void create()}>+ Page</button>
        </header>
        <ol>
          {pages?.map((entry, index) => (
            <li key={entry.id}>
              <button type="button" data-page-id={entry.id} aria-current={entry.id === page?.id ? "page" : undefined}
                aria-keyshortcuts="ArrowUp ArrowDown Home End Alt+ArrowUp Alt+ArrowDown"
                onClick={() => choose(entry.id)} onKeyDown={(event) => onOutlineKey(event, entry.id)}>
                <span className="notebook-outline__index" aria-hidden="true">{index + 1}</span><span>{entry.title}</span>
                {entry.author === "tutor" && <span className="notebook-outline__dot" title="Tutor edit" aria-label="Tutor edit" />}
              </button>
            </li>
          ))}
        </ol>
        {page && <div className="notebook-outline__move" role="group" aria-label="Reorder current page">
          <button type="button" className="btn btn--secondary btn--small" aria-label="Move page up" disabled={busy || indices.get(page.id) === 0} onClick={() => move(page.id, -1)}>↑</button>
          <button type="button" className="btn btn--secondary btn--small" aria-label="Move page down" disabled={busy || indices.get(page.id) === order.length - 1} onClick={() => move(page.id, 1)}>↓</button>
        </div>}
        {pages?.some((page) => page.blocks.some((block) => block.kind === "passage" && block.text.trim())) &&
          <NotebookPackExport lessonId={lessonId} lessonTitle={lessonTitle} pages={pages} disabled={busy || !!draft} />}
      </nav>
      <div className="notebook__scroll" ref={scroller} onScroll={(event) => {
        if (active && page && restoredPage.current === page.id) save({ pageId: page.id, scrollTop: Math.max(0, Math.round(event.currentTarget.scrollTop)) });
      }}>
        <article className="notebook-sheet">
          {error && <div className="turn-status turn-status--failed" role="alert">{error}</div>}
          <header className="notebook-sheet__head">
            {page && <div className="notebook-sheet__meta">
              <span>Page {(indices.get(page.id) ?? 0) + 1} of {order.length}</span>
              <span>{busy ? "Saving…" : `Saved · Revision ${page.revision}`}</span>
            </div>}
            {page && <div className="notebook-sheet__title">
              <h1 tabIndex={-1}>{page.title}</h1>
              <button type="button" className="link-btn" disabled={!!draft} onClick={() => startDraft({ kind: "title", pageId: page.id, base: page.title, text: page.title })}>Rename</button>
            </div>}
            {draftPageMissing && <p role="status">The page is unavailable. Your draft is still here.</p>}
            {draft && (draftPage || draftPageMissing) && renderEditor(draft, draftPage ? currentPassage(draftPage, draft) : null, !!draftPage)}
          </header>
          {!page ? <p className="empty">{pages ? "Add a page to start your notebook." : "Loading notebook…"}</p> : (
            <>
              {page.author === "tutor" && page.source && (
                <TutorEdit key={`${page.id}:${page.revision}`} page={page} lessonId={lessonId} busy={busy}
                  undo={() => void run({ kind: "notebook.undo", pageId: page.id, expectedRevision: page.revision })}
                />
              )}
              {groupNotebookBlocks(page.blocks).map((group) => (
                <div key={group[0]!.id} className={group.length > 1 ? "notebook-sheet__split" : "notebook-sheet__block"}>{group.map(renderBlock)}</div>
              ))}
              {addingDiagram && (!addingDiagram.after || !page.blocks.some((block) => block.id === addingDiagram.after)) && diagramPicker}
              <div className="notebook-sheet__add notebook__actions">
                <button type="button" className="btn btn--secondary btn--small" disabled={!!draft || page.blocks.length >= NOTEBOOK_BLOCK_LIMIT}
                  onClick={() => startDraft({ kind: "passage", pageId: page.id, id: ident(), text: "", base: null })}>+ Passage</button>
                <button type="button" className="btn btn--secondary btn--small" disabled={!!addingDiagram || page.blocks.length >= NOTEBOOK_BLOCK_LIMIT}
                  onClick={() => startDiagram()}>+ Diagram</button>
              </div>
            </>
          )}
        </article>
      </div>
      {equation && (equation.saved || draft === equation.draft) && <EquationEditor latex={equation.target.latex} display={equation.target.display}
        mathKeyboard={mathKeyboard}
        quotePrefixes={equation.target.quotePrefixes}
        saving={equation.saved && busy}
        maxLength={NOTEBOOK_PASSAGE_LIMIT - equation.draft.text.length + equation.target.end - equation.target.start}
        onClose={closeEquation} onSave={async (latex, display) => {
          const edit = replaceEquation(equation.draft.text, equation.target, latex, display);
          const updated = { ...equation.draft, text: edit.text };
          if (equation.saved) {
            if (edit.text !== equation.draft.text && !await savePassage(updated)) startDraft(updated);
          } else {
            setDraft(updated);
            requestAnimationFrame(() => passageInput.current?.setSelectionRange(edit.start, edit.end));
          }
          closeEquation();
        }} />}
    </section>
  );
}

function SourceLink({ lessonId, pageId, blockId, source }: {
  lessonId: string; pageId: string; blockId?: string; source: NotebookSource;
}) {
  return (
    <a className="link-btn" href={`#${notebookSourceLink(lessonId, source)}`} onClick={(event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      // Back should return to this page even when it was opened from the outline rather than search.
      const currentPage = new URLSearchParams(location.hash.split("?")[1]).get("notebook");
      if (!blockId && currentPage === pageId) return;
      const notebook = searchLink({ kind: "notebook", lessonId, pageId, blockId });
      history.replaceState(history.state, "", `#${notebook}`);
    }}>From this exchange ↗</a>
  );
}

function TutorEdit({ page, lessonId, busy, undo }: {
  page: NotebookPage; lessonId: string; busy: boolean; undo(): void;
}) {
  const [review, setReview] = useState(false);
  const [before, setBefore] = useState<NotebookPage | null | undefined>(page.revision === 1 ? null : undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!review || before !== undefined) return;
    let active = true;
    setError(null);
    void api.notebookRevision(lessonId, page.id, page.revision - 1).then(
      (revision) => { if (active) setBefore(revision.page); },
      (failure: unknown) => { if (active) setError(errorText(failure)); },
    );
    return () => { active = false; };
  }, [review, before, lessonId, page.id, page.revision]);
  const changes = before === undefined ? null : notebookEditChanges(page, before);
  return (
    <section className="notebook-tutor" aria-label="Tutor edit">
      <div className="notebook-tutor__head">
        <div className="notebook__actions"><span className="badge badge--tutor">Tutor</span><strong>{page.revision === 1 ? "Composed this page" : "Edited this page"}</strong></div>
        <div className="notebook__actions">
          <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={undo}>Undo</button>
          <button type="button" className="btn btn--secondary btn--small" aria-expanded={review} onClick={() => setReview(!review)}>Review edit</button>
        </div>
      </div>
      {review && <div className="notebook-tutor__review">
        {error && <p role="alert">{error}</p>}
        {!changes && !error && <p role="status">Loading the previous revision…</p>}
        {changes && <p>{before ? `Undo restores revision ${before.revision} as a new revision.` : "Undo removes this page."}</p>}
        {before && before.title !== page.title && <p>Renamed from “{before.title}”.</p>}
        {changes?.changed.map((block) => block.kind === "passage"
          ? <div className="notebook-prose" key={block.id}><Prose text={block.text} /></div>
          : <p key={block.id}>Placed {block.objectIds.length} canvas {block.objectIds.length === 1 ? "object" : "objects"}.</p>)}
        {changes?.reordered && <p>Reordered the passages or placements.</p>}
        {!!changes?.removed.length && <p>Removed {changes.removed.length} {changes.removed.length === 1 ? "passage or placement" : "passages or placements"}.</p>}
      </div>}
      {page.source && <SourceLink lessonId={lessonId} pageId={page.id} source={page.source} />}
    </section>
  );
}
