/**
 * Landing on a search result (S14). A canvas result names the object and the
 * revision it was found at; the jump selects the object by its stable ID, and
 * says so when it has been edited since.
 */
export function jumpNotice(foundRevision: number | undefined, currentRevision: number): string | null {
  if (foundRevision === undefined || foundRevision === currentRevision) return null;
  return `Found at revision ${foundRevision}; it has changed since (now revision ${currentRevision}).`;
}
