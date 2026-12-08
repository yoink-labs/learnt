/**
 * Search library (S14): words, a remembered description or an equation.
 *
 * Results show their kind, the matching text and the lesson they belong to;
 * diagram results carry a preview of the object among what surrounds it, so
 * the learner can recognise it. Selecting a result previews it in place;
 * Open goes to its stable location (lesson, message, canvas object at its
 * revision, or saved card). When nothing matches, the query stays in the box
 * and can be asked as a new question.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from "react";
import {
  HIT_LABEL,
  noMatchText,
  literalDiagramTitle,
  SEARCH_FILTERS,
  SEARCH_QUERY_MAX,
  searchLink,
  snippetParts,
  type SearchFilter,
  type SearchResponse,
  type SearchResult,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { FrozenDiagram } from "../bank/FrozenDiagram.tsx";
import { Equation, MathText } from "../math/MathText.tsx";
import "./search.css";

export const FILTER_LABEL: Record<SearchFilter, string> = { all: "All", lessons: "Lessons", diagrams: "Diagrams", cards: "Cards" };

/** Wait this long after typing stops before searching. */
export const SEARCH_DEBOUNCE_MS = 200;

export function Snippet({ text }: { text: string }) {
  return (
    <>
      {snippetParts(text).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
    </>
  );
}

function DiagramThumb({ result, size }: { result: SearchResult; size: "small" | "large" }) {
  if (!result.preview) return null;
  return (
    <div className={`search-thumb search-thumb--${size}`}>
      <FrozenDiagram
        objects={result.preview.objects}
        attempt={null}
        focusId={result.preview.focusId}
        label={`Preview of ${result.title} in ${result.lessonTitle}`}
        testId={size === "small" ? "search-thumb" : "search-preview-diagram"}
      />
    </div>
  );
}

/** Where Open goes, in words. */
export function openLabel(result: SearchResult): string {
  switch (result.location.kind) {
    case "lesson":
      return "Open lesson";
    case "message":
      return result.kind === "asset" ? "Go to attachment in chat" : "Go to exchange";
    case "question":
      return "Open question";
    case "object":
      return result.location.revision === undefined ? "Go to photo on canvas" : `Go to diagram (rev ${result.location.revision})`;
    case "card":
      return "Revisit card";
    case "notebook":
      return result.location.blockId ? "Go to match in notebook" : "Open notebook page";
  }
}

/** A result previewed in place: the larger diagram, the equation or the full match, and Open. */
export function ResultPreview({ result, onOpen, onUse, useLabel = "Use this passage" }: {
  result: SearchResult;
  onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
  onUse?(result: SearchResult): void;
  useLabel?: string;
}) {
  return (
    <div className="search-preview" data-testid="search-preview">
      <div className="search-preview__head">
        <span className="badge search-badge">{HIT_LABEL[result.kind]}</span>
        <strong>{result.title}</strong>
      </div>
      <div className="meta">in {result.lessonTitle}</div>
      <DiagramThumb result={result} size="large" />
      {result.equation && (
        <div className="search-preview__equation">
          <Equation latex={result.equation.latex} display={result.equation.display} />
        </div>
      )}
      {!result.equation && result.snippet && (
        <p className="search-preview__text"><Snippet text={result.snippet} /></p>
      )}
      {onUse ? (
        <button type="button" className="btn btn--primary btn--small" onClick={() => onUse(result)}>{useLabel}</button>
      ) : (
        <a className="btn btn--primary btn--small" href={`#${searchLink(result.location)}`} data-testid="search-open" onClick={onOpen}>
          {openLabel(result)}
        </a>
      )}
    </div>
  );
}

export interface SearchResultsProps {
  query: string;
  response: SearchResponse | null;
  loading: boolean;
  error: string | null;
  selected: string | null;
  layout: "panel" | "page";
  asking: boolean;
  listRef?: Ref<HTMLUListElement>;
  onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
  onSelect(key: string | null): void;
  onAsk?(query: string): void;
  onUse?(result: SearchResult): void;
  useLabel?: string;
}

/** The result list, the no-match offer and the in-place preview. Presentational. */
export function SearchResults({ query, response, loading, error, selected, layout, asking, listRef, onOpen, onSelect, onAsk, onUse, useLabel }: SearchResultsProps) {
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!query.trim()) {
    return <p className="meta search-hint">Search lesson titles, chat, notebook passages, captions on diagrams, question cards and equations such as <code>$x^2$</code>.</p>;
  }
  if (!response) return <p className="meta search-hint" role="status">{loading ? "Searching…" : ""}</p>;
  if (!response.results.length) {
    return (
      <div className="search-empty" role="status" data-testid="search-no-match">
        <p>{noMatchText(response.query)}</p>
        {onAsk && <>
          <p className="meta">Ask it as a new question and the tutor will start a lesson on it.</p>
          <button type="button" className="btn btn--primary btn--small" data-testid="search-ask" disabled={asking} onClick={() => onAsk(response.query)}>
            {asking ? "Starting…" : `Ask “${response.query}” as a new question`}
          </button>
        </>}
      </div>
    );
  }
  const chosen = response.results.find((r) => r.key === selected) ?? null;
  const list = (
    <ul ref={listRef} className="search-results" aria-label="Search results" data-testid="search-results">
      {response.results.map((r) => (
        <li key={r.key} className={`search-hit${r.key === selected ? " search-hit--selected" : ""}`} data-testid="search-hit" data-kind={r.kind}>
          <button type="button" className="search-hit__main" aria-expanded={r.key === selected} onClick={() => onSelect(r.key === selected ? null : r.key)}>
            <span className="search-hit__top">
              <span className="search-hit__title">{literalDiagramTitle(r) ? r.title : <MathText text={r.title} />}</span>
              <span className="badge search-badge">{HIT_LABEL[r.kind]}</span>
            </span>
            {r.kind !== "lesson" && r.snippet && <span className="search-hit__snippet"><Snippet text={r.snippet} /></span>}
            <span className="search-hit__lesson">{r.kind === "lesson" ? "Lesson" : `in ${r.lessonTitle}`}</span>
          </button>
          {r.preview && r.key !== selected && <DiagramThumb result={r} size="small" />}
          {layout === "panel" && r.key === selected && <ResultPreview result={r} onUse={onUse} useLabel={useLabel} />}
        </li>
      ))}
    </ul>
  );
  if (layout === "panel") return list;
  return (
    <div className="search-page__split">
      {list}
      <aside className="search-page__preview" aria-label="Preview">
        {chosen ? <ResultPreview result={chosen} onOpen={onOpen} onUse={onUse} /> : <p className="meta">Select a result to preview it here.</p>}
      </aside>
    </div>
  );
}

export function FilterPills({ filter, onFilter }: { filter: SearchFilter; onFilter(f: SearchFilter): void }) {
  return (
    <div className="search-filters" role="group" aria-label="Show">
      {SEARCH_FILTERS.map((f) => (
        <button key={f} type="button" className={`filter-chip${filter === f ? " filter-chip--active" : ""}`} aria-pressed={filter === f} onClick={() => onFilter(f)}>
          {FILTER_LABEL[f]}
        </button>
      ))}
    </div>
  );
}

/**
 * The search box, filters and results, querying the host as the learner types.
 * Answers to an older query are dropped, so a slow response never replaces a newer one.
 */
export function LibrarySearch({ initialQuery = "", initialFilter = "all", layout, autoFocus, onAsk, asking = false, onChange, pick }: {
  initialQuery?: string;
  initialFilter?: SearchFilter;
  layout: "panel" | "page";
  autoFocus?: boolean;
  onAsk?(query: string): void;
  pick?: { accepts(result: SearchResult): boolean; choose(result: SearchResult): void; useLabel?: string };
  asking?: boolean;
  onChange?(query: string, filter: SearchFilter): void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<SearchFilter>(initialFilter);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restored] = useState(() => layout === "page" ? history.state?.librarySearch as {
    query: string; filter: SearchFilter; selected: string | null; scroll: number;
  } | undefined : undefined);
  const [selected, setSelected] = useState<string | null>(restored?.selected ?? null);
  const list = useRef<HTMLUListElement>(null);
  const restoreScroll = useRef(restored);
  useLayoutEffect(() => {
    const previous = restoreScroll.current;
    if (!list.current || !response || !previous) return;
    restoreScroll.current = undefined;
    if (response.query === previous.query && response.filter === previous.filter) list.current.scrollTop = previous.scroll;
  }, [response]);
  const latest = useRef(0);

  useEffect(() => {
    onChange?.(query, filter);
    const text = query.trim();
    const ticket = ++latest.current;
    setError(null);
    if (!text) {
      setResponse(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      api.search(text, filter).then(
        (r) => {
          if (ticket !== latest.current) return;
          setResponse(r);
          setLoading(false);
          setSelected((key) => (r.results.some((x) => x.key === key) ? key : layout === "page" ? (r.results[0]?.key ?? null) : null));
        },
        (err: unknown) => {
          if (ticket !== latest.current) return;
          setError(err instanceof Error ? err.message : "Search failed.");
          setLoading(false);
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      latest.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, filter]);

  const visible = response && response.query === query.trim() && response.filter === filter
    ? pick ? { ...response, results: response.results.filter(pick.accepts) } : response
    : null;

  return (
    <div className={`library-search library-search--${layout}`}>
      <label className="search-input">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><line x1="20" y1="20" x2="16.65" y2="16.65" /></svg>
        <span className="sr-only">Search library</span>
        <input
          type="search"
          autoFocus={autoFocus}
          aria-label="Search library"
          data-testid="search-input"
          maxLength={SEARCH_QUERY_MAX}
          placeholder="Search lessons, diagrams, or “two overlapping circles”…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <FilterPills filter={filter} onFilter={setFilter} />
      <SearchResults
        query={query}
        response={visible}
        loading={loading}
        error={error}
        selected={selected}
        layout={layout}
        asking={asking}
        listRef={list}
        onOpen={layout === "page" ? (event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          history.replaceState({ ...history.state, librarySearch: { query: query.trim(), filter, selected, scroll: list.current?.scrollTop ?? 0 } }, "");
        } : undefined}
        onSelect={setSelected}
        onAsk={onAsk}
        onUse={pick?.choose}
        useLabel={pick?.useLabel}
      />
    </div>
  );
}
