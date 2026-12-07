import { useEffect, useRef } from "react";
import { searchLink, type GlossaryExchange } from "@learnt/protocol";
import { Prose } from "../markdown/Prose.tsx";
import "./glossary.css";

export function GlossaryEntries({ exchanges, onSource }: {
  exchanges: GlossaryExchange[];
  onSource?: (messageId: string) => void;
}) {
  return <ul className="glossary-entries">
    {exchanges.flatMap(({ lessonId, messageId, terms }) => terms.map(({ term, definition, example }) =>
      <li key={`${messageId}/${term}`}>
        <strong>{term}</strong>
        <Prose text={definition} />
        <div className="glossary-example"><span className="meta">Example</span><Prose text={example} /></div>
        {onSource
          ? <button type="button" className="link-btn" onClick={() => onSource(messageId)}>Original exchange</button>
          : <a className="link-btn" href={`#${searchLink({ kind: "message", lessonId, messageId })}`}>Original exchange</a>}
      </li>
    ))}
  </ul>;
}

export function GlossaryDialog({ exchanges, onSource, onClose }: {
  exchanges: GlossaryExchange[];
  onSource: (messageId: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="attachment-dialog glossary-dialog" aria-labelledby="lesson-glossary-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header>
      <h2 id="lesson-glossary-title">Lesson glossary</h2>
      <button type="button" className="btn btn--secondary btn--small" onClick={onClose}>Close</button>
    </header>
    <GlossaryEntries exchanges={exchanges} onSource={onSource} />
  </dialog>;
}

export function AssessmentGlossary({ exchange }: { exchange?: GlossaryExchange }) {
  return exchange && <details className="assessment-support">
    <summary>Source glossary</summary>
    <GlossaryEntries exchanges={[exchange]} />
  </details>;
}
