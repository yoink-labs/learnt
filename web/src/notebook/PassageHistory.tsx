import { useEffect, useState } from "react";
import type { NotebookPassageHistory } from "@learnt/protocol";
import { api } from "../api.ts";
import { errorText } from "../chat.ts";
import { Prose } from "../markdown/Prose.tsx";

type Props = { lessonId: string; pageId: string; blockId: string; revision: number };

export function PassageHistory(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="notebook-history" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="link-btn">Passage history</summary>
      {open && <HistoryVersions {...props} />}
    </details>
  );
}

function HistoryVersions({ lessonId, pageId, blockId, revision }: Props) {
  const [request, setRequest] = useState({ beforeRevision: revision });
  const [history, setHistory] = useState<NotebookPassageHistory>({ versions: [], beforeRevision: null });
  const [status, setStatus] = useState<{ request: typeof request; error?: string }>();
  const loading = status?.request !== request;
  const error = !loading ? status.error : undefined;
  const { versions, beforeRevision } = history;

  useEffect(() => {
    const controller = new AbortController();
    void api.notebookPassageHistory(lessonId, pageId, blockId, revision, request.beforeRevision, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setHistory((previous) => ({ ...result, versions: [...previous.versions, ...result.versions] }));
        setStatus({ request });
      },
      (failure: unknown) => {
        if (!controller.signal.aborted) setStatus({ request, error: errorText(failure) });
      },
    );
    return () => controller.abort();
  }, [lessonId, pageId, blockId, revision, request]);

  return (
    <section className="notebook-history__versions" aria-label="Earlier passage wording">
      {versions.map(({ revision, author, text }) => (
        <div className="notebook-history__version" key={revision}>
          <div className="notebook-passage__byline">
            {author === "tutor" ? <span className="badge badge--tutor">Tutor</span> : <small>You</small>}
            <small>Revision {revision}</small>
          </div>
          <div className="notebook-prose">{text ? <Prose text={text} /> : "Empty passage"}</div>
        </div>
      ))}
      {loading && <p role="status">Loading earlier wording…</p>}
      {error && <div role="alert">
        <p>{error}</p>
        <button type="button" className="link-btn" onClick={() => setRequest({ ...request })}>Retry history</button>
      </div>}
      {!loading && !error && versions.length === 0 && <p>No earlier wording for this passage.</p>}
      {!loading && !error && beforeRevision !== null && (
        <button type="button" className="link-btn" onClick={() => setRequest({ beforeRevision })}>Show older versions</button>
      )}
    </section>
  );
}
