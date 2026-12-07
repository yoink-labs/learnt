import { useEffect, useId, useRef, useState } from "react";
import type { PdfCitation } from "@learnt/protocol";
import { assetUrl } from "../api.ts";
import { attachmentTitle } from "./AssetsPanel.tsx";

export function PdfCitations({ citations }: { citations: PdfCitation[] }) {
  const [selected, setSelected] = useState<PdfCitation | null>(null);
  return <>
    <ul className="pdf-citations" aria-label="PDF sources">
      {citations.map((citation) => <li key={JSON.stringify(citation)}>
        <button type="button" className="link-btn" onClick={() => setSelected(citation)}>{attachmentTitle(citation)}</button>
      </li>)}
    </ul>
    {selected && <SavedPage citation={selected} onClose={() => setSelected(null)} />}
  </>;
}

function SavedPage({ citation, onClose }: { citation: PdfCitation; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const title = attachmentTitle(citation);
  const close = () => { dialog.current?.close(); onClose(); };
  return <dialog ref={dialog} className="attachment-dialog saved-page" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header>
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="btn btn--secondary btn--small" aria-label="Close saved page" onClick={close}>×</button>
    </header>
    {unavailable ? <p role="status">This saved page is unavailable.</p>
      : <img src={assetUrl(citation.hash)} alt={title} onError={() => setUnavailable(true)} />}
  </dialog>;
}
