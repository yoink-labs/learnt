/** The Library page (S14): search the whole library, filter by kind and preview results beside the list. */
import { useEffect, useRef, useState } from "react";
import type { SearchFilter } from "@learnt/protocol";
import { newCommandId, startLesson } from "../api.ts";
import { AppSidebar } from "../components/AppSidebar.tsx";
import { libraryPath, navigate } from "../router.ts";
import { LibrarySearch } from "./LibrarySearch.tsx";

export function LibraryPage({ query, filter, demo }: { query: string; filter: SearchFilter; demo: boolean }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ text: string; lesson: string; message: string } | null>(null);

  useEffect(() => {
    document.title = "Search library · learnt";
  }, []);

  const ask = async (text: string) => {
    if (asking) return;
    if (attempt.current?.text !== text) {
      attempt.current = { text, lesson: newCommandId(), message: newCommandId() };
    }
    setAsking(true);
    setError(null);
    try {
      const lesson = await startLesson(text, attempt.current);
      attempt.current = null;
      navigate(`/lessons/${encodeURIComponent(lesson)}`);
    } catch (err) {
      setError(`${err instanceof Error ? err.message : "Could not start the lesson."} Your search is still here — try again.`);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="app-shell">
      <AppSidebar active="library" demo={demo} />
      <main className="search-page">
        <header className="topbar">
          <nav className="crumbs" aria-label="Breadcrumb">
            <a className="crumb" href="#/">Library</a>
            <span className="crumb-sep">/</span>
            <span className="crumb crumb--current">Search</span>
          </nav>
        </header>
        <div className="search-page__body">
          {error && <p className="form-error" role="alert">{error}</p>}
          <LibrarySearch
            key={`${query}\0${filter}`}
            layout="page"
            autoFocus
            initialQuery={query}
            initialFilter={filter}
            asking={asking}
            onAsk={(q) => void ask(q)}
            // Keep the query in the address without a navigation, so Back and reload return to it.
            onChange={(q, f) => history.replaceState(null, "", `#${libraryPath(q.trim(), f)}`)}
          />
        </div>
      </main>
    </div>
  );
}
