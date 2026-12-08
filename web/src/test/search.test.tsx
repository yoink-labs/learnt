/** S14 web: Search library results, diagram previews, the no-match offer, filters, routes and landing on a result. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  inFilter,
  noMatchText,
  searchLink,
  snippetParts,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
  type CanvasObject,
  type SearchResponse,
  type SearchResult,
} from "@learnt/protocol";
import { FilterPills, openLabel, ResultPreview, SearchResults, type SearchResultsProps } from "../search/LibrarySearch.tsx";
import { jumpNotice } from "../search/jump.ts";
import { libraryPath, parseRoute } from "../router.ts";

const noop = () => {};

const ring = (id: string, x: number, text: string): CanvasObject => ({
  id, lessonId: "lsn_1", kind: "ring", x, y: 0, width: 200, height: 200, text,
  revision: 2, deleted: false, author: "tutor", createdBy: "tutor", createdAt: "t", updatedAt: "t",
});

const diagram: SearchResult = {
  key: "diagram:ring_a",
  kind: "diagram",
  title: "Ring · Satellite A",
  snippet: `${SNIPPET_OPEN}Satellite${SNIPPET_CLOSE} A`,
  lessonId: "lsn_1",
  lessonTitle: "How GPS finds you",
  location: { kind: "object", lessonId: "lsn_1", objectId: "ring_a", revision: 2 },
  preview: { focusId: "ring_a", objects: [ring("ring_a", 0, "Satellite A"), ring("ring_b", 120, "Satellite B")] },
};
const lesson: SearchResult = {
  key: "lesson:lsn_1", kind: "lesson", title: "How GPS finds you", snippet: `How ${SNIPPET_OPEN}GPS${SNIPPET_CLOSE} finds you`,
  lessonId: "lsn_1", lessonTitle: "How GPS finds you", location: { kind: "lesson", lessonId: "lsn_1" },
};
const card: SearchResult = {
  key: "card:card_1", kind: "card", title: "Where do the rings cross?", snippet: "Where do the rings cross?",
  lessonId: "lsn_1", lessonTitle: "How GPS finds you", location: { kind: "card", lessonId: "lsn_1", cardId: "card_1", questionVersion: 1 },
};
const equation: SearchResult = {
  key: "message:msg_1", kind: "message", title: "You asked", snippet: "Why is $x^2+1$ positive?",
  lessonId: "lsn_2", lessonTitle: "Quadratics", location: { kind: "message", lessonId: "lsn_2", messageId: "msg_1" },
  equation: { latex: "x^2+1", display: false },
};

const response = (results: SearchResult[], query = "satellite"): SearchResponse => ({ query, filter: "all", results });

const render = (props: Partial<SearchResultsProps>) =>
  renderToStaticMarkup(
    <SearchResults query="satellite" response={response([diagram, lesson, card])} loading={false} error={null} selected={null}
      layout="panel" asking={false} onSelect={noop} onAsk={noop} {...props} />,
  );

describe("search results", () => {
  it("lists each match with its kind, highlighted text and lesson, and a preview for diagrams", () => {
    const html = render({});
    expect(html.match(/data-testid="search-hit"/g)).toHaveLength(3);
    expect(html).toContain("Ring · Satellite A");
    expect(html).toContain("<mark>Satellite</mark>");
    expect(html).toContain("in How GPS finds you");
    expect(html).toContain('data-kind="diagram"');
    expect(html).toContain(">Diagram<");
    expect(html).toContain(">Card<");
    // Only the diagram carries a preview, with the found object outlined among its neighbours.
    expect(html.match(/data-testid="search-thumb"/g)).toHaveLength(1);
    expect(html).toContain('data-testid="frozen-focus"');
    expect(html).toContain("Preview of Ring · Satellite A in How GPS finds you");
  });

  it("preserves literal transcription markup in search titles and frozen previews", () => {
    const text = "Write **these** $$symbols$$";
    const photo = { ...ring("photo", 0, ""), kind: "image" as const };
    const line: CanvasObject = { ...ring("line", 210, text), kind: "text", anchorId: photo.id,
      transcription: { format: "text", photoRevision: 1, line: 1 } };
    for (const focusId of [line.id, photo.id]) {
      const html = render({ response: response([{ ...diagram, title: text, preview: { focusId, objects: [photo, line] } }]) });
      expect(html).toContain(`class="search-hit__title">${text}<`);
      expect(html).toContain(`class="cobj__line-text">${text}<`);
      expect(html).not.toContain("katex");
    }
  });

  it("previews the selected result in place, with Open going to its stable location", () => {
    const html = render({ selected: "diagram:ring_a" });
    expect(html).toContain('data-testid="search-preview"');
    expect(html).toContain('data-testid="search-preview-diagram"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('href="#/lessons/lsn_1?object=ring_a&amp;rev=2"');
    expect(html).toContain("Go to diagram (rev 2)");
  });

  it("on the Library page, previews beside the list", () => {
    const html = render({ layout: "page", selected: "card:card_1" });
    expect(html).toContain("search-page__split");
    expect(html).toContain('href="#/bank/card_1"');
    expect(render({ layout: "page" })).toContain("Select a result to preview it here.");
  });

  it("shows the matched equation in the preview", () => {
    const html = renderToStaticMarkup(<ResultPreview result={equation} />);
    expect(html).toContain("search-preview__equation");
    expect(html).toContain('href="#/lessons/lsn_2?message=msg_1"');
    expect(openLabel(equation)).toBe("Go to exchange");
  });

  it("keeps the query when nothing matches and offers to ask it as a new question", () => {
    const html = render({ query: "why is the sky blue", response: response([], "why is the sky blue") });
    expect(html).toContain('data-testid="search-no-match"');
    expect(html).toContain(noMatchText("why is the sky blue"));
    expect(html).toContain("Ask “why is the sky blue” as a new question");
    expect(render({ query: "sky", response: response([], "sky"), asking: true })).toContain("Starting…");
  });

  it("explains what can be searched before typing, and reports loading and errors", () => {
    expect(render({ query: "", response: null })).toContain("captions on diagrams");
    expect(render({ response: null, loading: true })).toContain("Searching…");
    expect(render({ error: "Can't reach the learnt host." })).toContain('role="alert"');
  });

  it("filters to lessons, diagrams or cards", () => {
    const html = renderToStaticMarkup(<FilterPills filter="diagrams" onFilter={noop} />);
    expect(html).toContain('aria-pressed="true">Diagrams');
    for (const label of ["All", "Lessons", "Cards"]) expect(html).toContain(`aria-pressed="false">${label}`);
    expect(inFilter("question", "lessons")).toBe(true);
    expect(inFilter("diagram", "cards")).toBe(false);
    expect(inFilter("card", "all")).toBe(true);
  });
});

describe("locations and routes", () => {
  it("links each location to the web route that opens it", () => {
    expect(searchLink(lesson.location)).toBe("/lessons/lsn_1");
  });

  it("opens each question in the same exchange by its own ID and indexed version", () => {
    const first = searchLink({ kind: "question", lessonId: "l", questionId: "q/1", version: 1, messageId: "m" });
    const second = searchLink({ kind: "question", lessonId: "l", questionId: "q+2", version: 2, messageId: "m" });
    const noExchange = searchLink({ kind: "question", lessonId: "l", questionId: "q/1", version: 1, messageId: null });
    expect(first).toBe("/lessons/l?question=q%2F1&version=1&message=m");
    expect(second).toBe("/lessons/l?question=q%2B2&version=2&message=m");
    expect(noExchange).toBe("/lessons/l?question=q%2F1&version=1");
    expect(parseRoute(`#${first}`)).toMatchObject({ target: { kind: "question", id: "q/1", version: 1 } });
    expect(parseRoute(`#${second}`)).toMatchObject({ target: { kind: "question", id: "q+2", version: 2 } });
    expect(parseRoute(`#${noExchange}`)).toMatchObject({ target: { kind: "question", id: "q/1", version: 1 } });
    expect(parseRoute("#/lessons/l?question=q&version=-1&message=m")).toMatchObject({ target: { kind: "message", id: "m" } });
  });

  it("parses the Library route with its query and filter, and a canvas target with its revision", () => {
    expect(parseRoute("#/library")).toEqual({ name: "library", query: "", filter: "all" });
    expect(parseRoute("#/library?q=two%20circles&filter=diagrams")).toEqual({ name: "library", query: "two circles", filter: "diagrams" });
    expect(parseRoute("#/library?filter=planets")).toEqual({ name: "library", query: "", filter: "all" });
    expect(libraryPath("two circles", "diagrams")).toBe("/library?q=two+circles&filter=diagrams");
    expect(libraryPath("", "all")).toBe("/library");
    expect(parseRoute("#/lessons/lsn_1?object=ring_a&rev=2")).toEqual({ name: "lesson", lessonId: "lsn_1", target: { kind: "canvas", id: "ring_a", revision: 2 } });
    expect(parseRoute("#/lessons/lsn_1?object=ring_a&rev=zero")).toEqual({ name: "lesson", lessonId: "lsn_1", target: { kind: "canvas", id: "ring_a" } });
  });

  it("says so when the diagram changed after it was found", () => {
    expect(jumpNotice(2, 2)).toBeNull();
    expect(jumpNotice(undefined, 5)).toBeNull();
    expect(jumpNotice(2, 4)).toBe("Found at revision 2; it has changed since (now revision 4).");
  });

  it("splits snippets into plain and highlighted runs", () => {
    expect(snippetParts(`a ${SNIPPET_OPEN}b${SNIPPET_CLOSE} c`)).toEqual([
      { text: "a ", hit: false }, { text: "b", hit: true }, { text: " c", hit: false },
    ]);
  });
});
