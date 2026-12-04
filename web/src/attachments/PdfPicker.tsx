import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { pageRange, pickedFile, type PickedFile } from "./files.ts";
import { loadPdf, renderPage } from "./pdf.ts";

export default function PdfPicker({ file, onClose, onPick }: {
  file: File; onClose(): void; onPick(files: PickedFile[]): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [thumbnails, setThumbnails] = useState<string[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [range, setRange] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let closed = false;
    let document: PDFDocumentProxy | undefined;
    const urls: string[] = [];
    dialog.current?.showModal();
    void (async () => {
      try {
        document = await loadPdf(file);
        if (closed) return void document.destroy();
        setPdf(document);
        if (document.numPages === 1) setSelected([1]);
        for (let page = 1; page <= document.numPages; page++) {
          const blob = await renderPage(document, page, 200, "image/jpeg");
          if (closed) return;
          urls.push(URL.createObjectURL(blob));
          setThumbnails([...urls]);
        }
      } catch (err) {
        if (!closed) setError(err instanceof Error ? err.message : "Could not open this PDF.");
      }
    })();
    return () => {
      closed = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
      void document?.destroy();
    };
  }, [file]);

  const add = async () => {
    if (!pdf || busy || !selected.length) return;
    setBusy(true);
    setError("");
    try {
      const files: PickedFile[] = [];
      for (const page of selected) {
        const image = await renderPage(pdf, page, 1800);
        files.push({ ...pickedFile(new File([image], file.name, { type: image.type }), page) });
      }
      onPick(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add these pages.");
      setBusy(false);
    }
  };

  return <dialog ref={dialog} className="attachment-dialog pdf-picker" aria-labelledby="pdf-picker-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div><h2 id="pdf-picker-title">Choose PDF pages</h2><p className="meta">{file.name}{pdf && ` · ${pdf.numPages} pages`}</p></div>
      <button type="button" className="btn btn--secondary btn--small" aria-label="Close PDF picker" onClick={onClose} disabled={busy}>×</button>
    </header>
    {pdf && <>
      <div className="pdf-picker__controls">
        <button type="button" className="btn btn--secondary btn--small" disabled={busy}
          onClick={() => { setRange(""); setSelected(Array.from({ length: pdf.numPages }, (_, i) => i + 1)); }}>Select all ({pdf.numPages})</button>
        <button type="button" className="link-btn" disabled={busy} onClick={() => { setRange(""); setSelected([]); }}>Clear</button>
        <label>Page range <input value={range} placeholder="e.g. 1, 3–5" disabled={busy} onChange={(event) => {
          const next = event.target.value;
          setRange(next);
          const parsed = next.trim() ? pageRange(next, pdf.numPages) : [];
          if (parsed) setSelected(parsed);
        }} /></label>
      </div>
      {range && !pageRange(range, pdf.numPages) && <p className="meta" role="status">Enter pages between 1 and {pdf.numPages}.</p>}
      <div className="pdf-picker__pages" aria-label="Page thumbnails">
        {Array.from({ length: pdf.numPages }, (_, index) => {
          const page = index + 1;
          return <button type="button" key={page} aria-pressed={selected.includes(page)} disabled={busy}
            onClick={() => {
              setRange("");
              setSelected(selected.includes(page) ? selected.filter((p) => p !== page) : [...selected, page].sort((a, b) => a - b));
            }}>
            <span>{thumbnails[index] && <img src={thumbnails[index]} alt="" />}</span>
            Page {page}
          </button>;
        })}
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
    {!pdf && !error && <p role="status">Opening PDF…</p>}
    <footer>
      <span className="meta">{selected.length} selected</span>
      <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn--primary" disabled={!selected.length || busy || !!(range && pdf && !pageRange(range, pdf.numPages))}
        onClick={() => void add()}>{busy ? "Adding…" : `Add ${selected.length || ""} page${selected.length === 1 ? "" : "s"}`}</button>
    </footer>
  </dialog>;
}
