import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  conceptSourceKey, conceptSourceLink, snippetParts,
  type ConceptConnection, type ConceptEvidence, type ConceptGraph, type ConceptNode, type ConceptSource, type SearchResult,
} from "@learnt/protocol";
import { api, newCommandId } from "../api.ts";
import { AppSidebar } from "../components/AppSidebar.tsx";
import { MathText } from "../math/MathText.tsx";
import { LibrarySearch } from "../search/LibrarySearch.tsx";
import "./concepts.css";

export interface ConnectionSeed {
  source: ConceptSource;
  preview: string;
  plainPreview?: boolean;
  fromConceptId?: string;
}

function useConceptGraph(lessonId?: string) {
  const [data, setData] = useState<ConceptGraph>();
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    let current = true;
    api.concepts(lessonId).then(
      (graph) => { if (current) { setData(graph); setError(""); } },
      (err: Error) => { if (current) setError(err.message); },
    );
    return () => { current = false; };
  }, [lessonId, revision]);
  return { data, error, refresh: () => reload((current) => current + 1) };
}

function candidate(result: SearchResult): ConceptSource | null {
  const location = result.location;
  if (result.kind === "asset") return null;
  if (location.kind === "notebook" && location.blockId && location.passageRevision !== undefined) {
    return {
      kind: "notebook", lessonId: location.lessonId, pageId: location.pageId,
      blockId: location.blockId, revision: location.passageRevision,
    };
  }
  if (location.kind === "message") return { kind: "message", lessonId: location.lessonId, messageId: location.messageId };
  if (location.kind === "object" && location.revision !== undefined) {
    return { kind: "object", lessonId: location.lessonId, objectId: location.objectId, revision: location.revision };
  }
  return null;
}

function photoCandidate({ location, preview }: SearchResult): ConceptSource | null {
  if (location.kind !== "object" || !preview) return null;
  const focus = preview.objects.find((object) => object.id === location.objectId);
  const photo = focus?.transcription
    ? preview.objects.find((object) => object.id === focus.anchorId)
    : focus;
  if (photo?.kind !== "image" || !preview.objects.some((object) =>
    object.anchorId === photo.id && object.transcription && object.text.trim())) return null;
  return { kind: "photo", lessonId: location.lessonId, objectId: photo.id };
}

function ConnectForm({ seed, onClose, onSaved }: {
  seed: ConnectionSeed;
  onClose(): void;
  onSaved(id: string): void;
}) {
  const [other, setOther] = useState<SearchResult>();
  const [pickPhoto, setPickPhoto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const attempt = useRef<string | null>(null);
  const addressOf = pickPhoto ? photoCandidate : candidate;
  const target = other && addressOf(other);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !target) return;
    setFeedback(undefined);
    setBusy(true);
    attempt.current ??= newCommandId();
    try {
      const { result } = await api.connectConcepts({ commandId: attempt.current, source: seed.source, target, fromConceptId: seed.fromConceptId });
      if (result.connectionId) onSaved(result.connectionId);
      else setFeedback({ error: false, text: "The tutor found no supported connection between these passages." });
    } catch (err) {
      setFeedback({ error: true, text: err instanceof Error ? err.message : "Could not compare passages." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="concept-form">
      <h3>{pickPhoto ? "Connect a photographed page" : "Connect two passages"}</h3>
      <blockquote className="concept-quote">{seed.plainPreview ? seed.preview : <Prose text={seed.preview} />}</blockquote>
      {other ? (
        <form onSubmit={(event) => void submit(event)}>
          <strong>{other.lessonTitle}</strong>
          <blockquote className="concept-quote"><MathText text={snippetParts(other.snippet).map((part) => part.text).join("") || other.title} /></blockquote>
          <p className="meta">{pickPhoto
            ? "The tutor uses the photo’s transcription to check for a connection."
            : "The tutor compares these passages and saves a connection when both support it."}</p>
          <div className="concept-actions">
            <button type="submit" className="btn btn--primary btn--small" disabled={busy || feedback?.error === false}>
              {busy ? "Comparing passages…" : "Find and save connection"}
            </button>
            <button type="button" className="link-btn" disabled={busy} onClick={() => { setOther(undefined); setFeedback(undefined); attempt.current = null; }}>
              {pickPhoto ? "Change photo" : "Change passage"}
            </button>
          </div>
          {feedback && <p className={feedback.error ? "form-error" : "meta"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
        </form>
      ) : <>
        <p className="meta">{pickPhoto
          ? "Find a photo with an editable transcription by its caption or handwritten work."
          : "Find a second passage or a captioned canvas object."}</p>
        <button type="button" className="link-btn" onClick={() => setPickPhoto(!pickPhoto)}>
          {pickPhoto ? "Search passages instead" : "Find a photographed page"}
        </button>
        <LibrarySearch key={String(pickPhoto)} layout="panel" autoFocus initialFilter={pickPhoto ? "diagrams" : "all"} pick={{
          accepts: (result) => {
            const address = addressOf(result);
            return address !== null && conceptSourceKey(address) !== conceptSourceKey(seed.source);
          },
          choose: setOther,
          useLabel: pickPhoto ? "Use this photo" : undefined,
        }} />
      </>}
      <button type="button" className="link-btn" disabled={busy} onClick={onClose}>Cancel comparison</button>
    </div>
  );
}

function Evidence({ evidence, onExplore }: { evidence: ConceptEvidence; onExplore?(): void }) {
  const { source, lessonTitle, quote, available } = evidence;
  const label = source.kind === "photo" ? "Photographed page"
    : source.kind === "object" ? `Canvas · cited at rev ${source.revision}`
    : source.kind === "notebook" ? "Notebook passage" : "Chat passage";
  const open = source.kind === "photo" ? "Open photo and transcription"
    : source.kind === "object" ? "Open on canvas"
    : source.kind === "notebook" ? "Open in notebook" : "Open passage";
  return (
    <div className="concept-appearance">
      <div className="concept-appearance__head">
        <strong>{lessonTitle}</strong>
        <span className="meta">{label}</span>
      </div>
      <blockquote className="concept-quote">{source.kind === "photo" ? quote : <Prose text={quote} />}</blockquote>
      {available ? <div className="concept-actions">
        <a className="link-btn" href={`#${conceptSourceLink(source)}`}>{open}</a>
        {onExplore && <button className="link-btn" type="button" onClick={onExplore}>Explore from here</button>}
      </div> : <span className="meta">{source.kind === "photo" ? "Photo unavailable"
        : source.kind === "notebook" ? "Notebook passage unavailable" : "Canvas object unavailable"}</span>}
    </div>
  );
}

function Connection({ edge, graph, open = false }: { edge: ConceptConnection; graph: ConceptGraph; open?: boolean }) {
  const from = graph.concepts.find((node) => node.id === edge.from)?.name;
  const to = graph.concepts.find((node) => node.id === edge.to)?.name;
  return (
    <details className="concept-connection" open={open || undefined}>
      <summary><strong>{from}</strong> {edge.relation} <strong>{to}</strong></summary>
      <div className="concept-explanation"><Prose text={edge.explanation} /></div>
      <div className="meta concept-model">Suggested by {edge.model}</div>
      <Evidence evidence={edge.source} />
      <Evidence evidence={edge.target} />
    </details>
  );
}

export function LessonConnections({ lessonId, seed, onSeed, onClose }: {
  lessonId: string;
  seed: ConnectionSeed | null;
  onSeed(seed: ConnectionSeed | null): void;
  onClose(): void;
}) {
  const { data, error, refresh } = useConceptGraph(lessonId);
  const [saved, setSaved] = useState<string>();
  const title = useId();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!seed) close.current?.focus(); }, []);
  const outgoing = data?.connections.filter((edge) => edge.source.source.lessonId === lessonId) ?? [];
  const incoming = data?.connections.filter((edge) => edge.target.source.lessonId === lessonId) ?? [];
  return (
    <aside className="concept-peek concept-peek--lesson" aria-labelledby={title} onKeyDown={(event) => {
      if (event.key === "Escape" && !seed) onClose();
    }}>
      <header className="concept-peek__head">
        <h2 id={title}>Lesson connections</h2>
        <button ref={close} type="button" className="btn btn--secondary btn--small" onClick={onClose}>Close</button>
      </header>
      {seed && <ConnectForm key={JSON.stringify(seed.source)} seed={seed} onClose={() => onSeed(null)} onSaved={(id) => {
        setSaved(id);
        onSeed(null);
        refresh();
        close.current?.focus();
      }} />}
      {saved && <p className="meta" role="status">Connection saved</p>}
      {error && <p className="form-error" role="alert">{error} <button className="link-btn" onClick={refresh}>Retry</button></p>}
      {data && <>
        <section>
          <h3>From this lesson</h3>
          {outgoing.length ? outgoing.map((edge) => <Connection key={edge.id} edge={edge} graph={data} open={edge.id === saved} />)
            : <p className="meta">Use Connect on a notebook passage or canvas object. In chat, select text or open Message actions.</p>}
        </section>
        <section>
          <h3>Backlinks</h3>
          {incoming.length ? incoming.map((edge) => <Connection key={edge.id} edge={edge} graph={data} open={edge.id === saved && edge.source.source.lessonId !== lessonId} />)
            : <p className="meta">Links to this lesson will appear here.</p>}
        </section>
      </>}
      <a className="link-btn" href="#/concepts">Open concept map</a>
    </aside>
  );
}

/** Space for labels and edges is reserved when a concept first appears. */
const NODE_SPACING = 232;
const NODE_COLUMNS = 2;
const radius = (count: number) => Math.min(86, 43 + Math.sqrt(count - 1) * 12);

function ConceptDiagram({ graph, selected, onSelect }: { graph: ConceptGraph; selected?: string; onSelect(node: ConceptNode): void }) {
  const markerId = useId();
  const points = graph.concepts.map((node, index) => ({
    ...node, x: NODE_SPACING * (index % NODE_COLUMNS + .5), y: NODE_SPACING * (Math.floor(index / NODE_COLUMNS) + .5),
    r: radius(node.referenceCount),
  }));
  const byId = new Map(points.map((node) => [node.id, node]));
  const visibleEdges = new Map<string, ConceptConnection>();
  for (const edge of graph.connections) {
    visibleEdges.set(JSON.stringify([edge.from, edge.to, edge.relation]), edge);
  }
  const edges = [...visibleEdges.values()];
  const paths = new Map<string, ConceptConnection[]>();
  for (const edge of edges) {
    const key = JSON.stringify([edge.from, edge.to].sort());
    const group = paths.get(key) ?? [];
    group.push(edge);
    paths.set(key, group);
  }
  const width = NODE_COLUMNS * NODE_SPACING;
  const height = Math.ceil(points.length / NODE_COLUMNS) * NODE_SPACING;
  return (
    <div className="concept-board" aria-label="Concept graph">
      <div className="concept-board__graph" style={{ width, height }}>
        <svg className="concept-board__edges" width={width} height={height} aria-hidden="true">
          <defs><marker id={markerId} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <path d="M 0 0 L 7 3.5 L 0 7 z" />
          </marker></defs>
          {[...paths.values()].flatMap((group) => group.map((edge, index) => {
            const a = byId.get(edge.from)!, b = byId.get(edge.to)!;
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            const x = (b.x - a.x) / length, y = (b.y - a.y) / length;
            const direction = Number(a.id) < Number(b.id) ? 1 : -1;
            // Long links in a column arc around the concepts along that column.
            const columnBend = a.x === b.x && length > NODE_SPACING ? (a.x < width / 2 ? 1 : -1) * 174 : 0;
            const bend = (columnBend + (index - (group.length - 1) / 2) * 55) * direction;
            const sx = a.x + x * (a.r + 4), sy = a.y + y * (a.r + 4);
            const tx = b.x - x * (b.r + 6), ty = b.y - y * (b.r + 6);
            const mx = (sx + tx) / 2, my = (sy + ty) / 2;
            return <g key={edge.id} className={selected === a.id || selected === b.id ? "concept-edge--active" : undefined}>
              <path d={`M ${sx} ${sy} Q ${mx - y * bend} ${my + x * bend} ${tx} ${ty}`} markerEnd={`url(#${markerId})`} />
              <text x={mx - y * bend / 2} y={my + x * bend / 2 - 7}>{edge.relation}</text>
            </g>;
          }))}
        </svg>
        {points.map((node) => (
          <button key={node.id} type="button" className="concept-node" aria-pressed={selected === node.id}
            style={{ left: node.x, top: node.y, width: node.r * 2, height: node.r * 2 }}
            title={node.name} aria-label={`${node.name}, ${node.referenceCount} ${node.referenceCount === 1 ? "reference" : "references"}`}
            onClick={() => onSelect(node)}>
            <strong>{node.name}</strong><span>{node.referenceCount} {node.referenceCount === 1 ? "ref" : "refs"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function ConceptPage({ demo, conceptId }: { demo: boolean; conceptId?: string }) {
  const { data, error, refresh } = useConceptGraph();
  const [selected, select] = useState(conceptId);
  const [seed, setSeed] = useState<ConnectionSeed>();
  const [saved, setSaved] = useState<string>();
  const node = data?.concepts.find((concept) => concept.id === selected);
  const incoming = data?.connections.filter((edge) => edge.to === selected) ?? [];
  const outgoing = data?.connections.filter((edge) => edge.from === selected) ?? [];
  const selectedButton = useRef<HTMLElement | null>(null);
  const selectNode = (concept: ConceptNode) => {
    selectedButton.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    select(concept.id);
    setSeed(undefined);
    setSaved(undefined);
  };
  return (
    <div className="app-shell app-shell--concepts">
      <AppSidebar active="concepts" demo={demo} />
      <main className="concept-page">
        <header className="topbar"><h1>Concept map</h1></header>
        {error && <p className="form-error" role="alert">{error} <button className="link-btn" onClick={refresh}>Retry</button></p>}
        {!data && !error && <p className="concept-empty" role="status">Loading concepts…</p>}
        {data && selected && !node && <p className="concept-empty" role="status">This concept is no longer available.</p>}
        {data && (data.concepts.length === 0
          ? <p className="concept-empty">Connect two passages in a lesson to start your concept map.</p>
          : <div className="concept-workspace">
            <ConceptDiagram graph={data} selected={selected} onSelect={selectNode} />
            {node && <aside className="concept-peek" aria-label={node.name}>
              <header className="concept-peek__head">
                <div><h2>{node.name}</h2><span className="meta">{node.referenceCount} distinct {node.referenceCount === 1 ? "reference" : "references"}</span></div>
                <button type="button" className="btn btn--secondary btn--small" onClick={() => {
                  select(undefined); setSeed(undefined); selectedButton.current?.focus();
                }}>Close</button>
              </header>
              {seed && <ConnectForm key={conceptSourceKey(seed.source)} seed={seed} onClose={() => setSeed(undefined)} onSaved={(id) => {
                setSeed(undefined); setSaved(id); refresh();
              }} />}
              {saved && <p className="meta" role="status">Connection saved</p>}
              <section>
                <h3>Appearances</h3>
                {node.appearances.map((evidence) => <Evidence key={conceptSourceKey(evidence.source)} evidence={evidence} onExplore={() => setSeed({
                  source: evidence.source, preview: evidence.quote, plainPreview: evidence.source.kind === "photo", fromConceptId: node.id,
                })} />)}
              </section>
              {outgoing.length > 0 && <section>
                <h3>Connections</h3>
                {outgoing.map((edge) => <Connection key={edge.id} edge={edge} graph={data} open={edge.id === saved} />)}
              </section>}
              {incoming.length > 0 && <section>
                <h3>Backlinks</h3>
                {incoming.map((edge) => <Connection key={edge.id} edge={edge} graph={data} open={edge.id === saved} />)}
              </section>}
            </aside>}
          </div>)}
      </main>
    </div>
  );
}
