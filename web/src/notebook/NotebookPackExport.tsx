import { useEffect, useRef, useState } from "react";
import type { NotebookPage, PackExportPreview } from "@learnt/protocol";
import { api } from "../api.ts";
import { PackExportReview } from "../catalog/PackExport.tsx";

export function NotebookPackExport({ lessonId, lessonTitle, pages, disabled }: {
  lessonId: string;
  lessonTitle: string;
  pages: NotebookPage[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn btn--secondary btn--small notebook-export-button" disabled={disabled}
      onClick={() => setOpen(true)}>Export lesson pack</button>
    {open && <ExportDialog lessonId={lessonId} lessonTitle={lessonTitle} pages={pages} onClose={() => setOpen(false)} />}
  </>;
}

function ExportDialog({ lessonId, lessonTitle, pages, onClose }: {
  lessonId: string;
  lessonTitle: string;
  pages: NotebookPage[];
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(lessonTitle.slice(0, 120));
  const [creditTitle, setCreditTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [pageIds, setPageIds] = useState<string[]>([]);
  const [omitted, setOmitted] = useState<string[]>([]);
  const [preview, setPreview] = useState<PackExportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shareable = pages.filter((page) => page.blocks.some((block) => block.kind === "passage" && block.text.trim()));

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  async function review(omitAssetIds: string[] = []) {
    setOmitted(omitAssetIds);
    setBusy(true);
    setError(null);
    try {
      setPreview(await api.previewLessonPackExport(lessonId, {
        title: title.trim(), pageIds, credit: { title: creditTitle.trim(), author: author.trim() }, omitAssetIds,
      }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not prepare the export.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="attachment-dialog notebook-export" aria-labelledby="notebook-export-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header>
      <div>
        <h2 id="notebook-export-title">Export lesson pack</h2>
        <p className="catalog-meta">Share saved passages, referenced images with captions, and a source credit. Learning history stays in this library.</p>
      </div>
      <button type="button" className="btn btn--secondary btn--small" onClick={onClose}>Close</button>
    </header>
    <div className="notebook-export__body catalog-export">
      {error && <p role="alert" className="catalog-notice catalog-notice--error">{error}</p>}
      {preview ? <>
        <PackExportReview preview={preview} omitted={omitted} busy={busy} error={error} showPassages
          onOmit={(id, include) => void review(include ? omitted.filter((key) => key !== id) : [...omitted, id])}
          onRetry={() => void review(omitted)} />
        <button type="button" className="btn btn--secondary" disabled={busy}
          onClick={() => { setPreview(null); setError(null); }}>Edit selection</button>
      </> : <form onSubmit={(event) => { event.preventDefault(); void review(); }}>
        <fieldset disabled={busy} className="notebook-export__details">
          <legend>Pack details and credit</legend>
          <label>Pack title <input value={title} onChange={(event) => setTitle(event.currentTarget.value)} required maxLength={120} /></label>
          <label>Source title <input value={creditTitle} onChange={(event) => setCreditTitle(event.currentTarget.value)} required maxLength={200} /></label>
          <label>Author or creator <input value={author} onChange={(event) => setAuthor(event.currentTarget.value)} required maxLength={120} /></label>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Notebook pages to share</legend>
          {shareable.map(({ id, title }) => <label key={id}>
            <input type="checkbox" checked={pageIds.includes(id)} disabled={pageIds.length >= 64 && !pageIds.includes(id)}
              onChange={(event) => setPageIds(event.currentTarget.checked ? [...pageIds, id] : pageIds.filter((key) => key !== id))} />
            {title}
          </label>)}
        </fieldset>
        <button type="submit" className="btn btn--primary" disabled={busy || !pageIds.length || !title.trim() || !creditTitle.trim() || !author.trim()}>
          {busy ? "Preparing…" : "Preview export"}
        </button>
      </form>}
    </div>
  </dialog>;
}
