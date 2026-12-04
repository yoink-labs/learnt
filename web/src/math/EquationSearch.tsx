import { useEffect, useRef, useState, type FormEvent } from "react";
import type { EquationMatch } from "@learnt/protocol";
import { api } from "../api.ts";
import { Equation } from "./MathText.tsx";

export function EquationSearch({ lessonId, onSelect, onClose }: {
  lessonId: string;
  onSelect: (match: EquationMatch) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<EquationMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !query.trim()) return;
    setBusy(true);
    setMatches(null);
    setError("");
    try {
      setMatches((await api.equations(lessonId, query)).matches);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Equation search failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="equation-dialog" aria-labelledby="equation-search-title" onCancel={onClose}>
      <div className="equation-dialog__header">
        <h2 id="equation-search-title">Find equation in lesson</h2>
        <button className="btn btn--secondary btn--small" type="button" onClick={onClose}>Close</button>
      </div>
      <div className="equation-search">
        <form onSubmit={search}>
          <input autoFocus aria-label="Search LaTeX" placeholder="LaTeX, e.g. x^2" maxLength={2000} value={query}
            onChange={(e) => setQuery(e.target.value)} />
          <button className="btn btn--primary btn--small" disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
        </form>
        {error && <div role="alert">{error}</div>}
        {matches && <p role="status">{matches.length === 0 ? "No matching equations." : `${matches.length} result${matches.length === 1 ? "" : "s"}`}</p>}
        {!!matches?.length && (
          <ul>
            {matches.map((match, i) => (
              <li key={`${match.id}-${i}`}>
                <button className="btn btn--secondary btn--small" type="button" onClick={() => onSelect(match)}>
                  {match.kind === "message" ? "Go to message" : "Go to canvas object"}
                </button>
                {" "}<Equation latex={match.latex} display={match.display} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
