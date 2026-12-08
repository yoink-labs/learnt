import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useRef, useState } from "react";
import { errorText, Intents, type LessonExplorations, type RevisedSlot, type SaveViewStateRequest } from "@learnt/protocol";
import { api, libraryApi } from "../api.ts";
import { MathText } from "../math/MathText.tsx";
import { navigate } from "../router.ts";

export function useExplorations(lessonId: string, sequence: number, viewClient: string, library?: string) {
  const [data, setData] = useState<LessonExplorations | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const intents = useRef(new Intents()).current;
  const running = useRef(false);

  useEffect(() => {
    if (!sequence) return;
    let live = true;
    api.explorations(lessonId).then(
      (result) => { if (live) setData(result); },
      (err: unknown) => { if (live) setError(errorText(err)); },
    );
    return () => { live = false; };
  }, [lessonId, sequence, refresh]);

  const run = async (key: string, action: (commandId: string) => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await intents.once(key, action);
    } catch (err) {
      setError(errorText(err));
      setRefresh((value) => value + 1);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const start = (messageId: string, view: SaveViewStateRequest) => run(`explore:${messageId}`, async (commandId) => {
    const { result } = await libraryApi(library).explorationCommand(lessonId, { kind: "exploration.start", commandId, messageId, clientId: viewClient, view });
    navigate(`/lessons/${result.lessonId}`);
  });

  const save = () => run("save", async (commandId) => {
    const { result } = await api.explorationCommand(lessonId, { kind: "exploration.save", commandId });
    navigate(`/lessons/${result.parentId}`);
  });

  const accept = (pending: RevisedSlot) => {
    const { suggestedDate, revision, goalId, activityId } = pending;
    if (!suggestedDate) return;
    void run(`reschedule:${goalId}:${activityId}:${revision}:${suggestedDate}`, async (commandId) => {
      await api.studyCommand({ kind: "study.reschedule", commandId, expectedRevision: revision, goalId, activityId, date: suggestedDate });
      setData((current) => current && { ...current, pending: null });
      setRefresh((value) => value + 1);
    });
  };

  return { data, error, busy, loaded: data !== null || error !== null, start, save, accept };
}

export function Explorations({ explorations }: { explorations: ReturnType<typeof useExplorations> }) {
  const { data, error, busy, save, accept } = explorations;
  const [keepExploring, setKeepExploring] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const origin = data?.origin;
  const branches = data?.branches ?? [];
  const pending = data?.pending;
  const slotKey = pending ? `${pending.goalId}:${pending.activityId}:${pending.date}:${pending.suggestedDate}` : null;
  const dismissedKey = slotKey && `learnt:slot-dismissed:${slotKey}`;
  let showSlot = pending && !keepExploring && dismissed !== slotKey;
  if (showSlot && dismissedKey) {
    try { showSlot = !sessionStorage.getItem(dismissedKey); } catch { /* local dismissal still works */ }
  }

  return <>
    {(origin || branches.length > 0) && (
      <nav className="exploration-card" aria-label="Explorations">
        {origin && <>
          <div className="exploration-card__heading">
            <a className="btn btn--secondary btn--small action-target" href={`#/lessons/${data?.mainLessonId ?? origin.parentId}`}>Main lesson</a>
            <strong aria-current="page">Current exploration</strong>
            <span className="meta">{origin.saved ? "Saved" : "In progress"}</span>
          </div>
          <div className="exploration-card__quote">{origin.anchor.author === "tutor" ? <Prose text={origin.anchor.text} /> : <MathText text={origin.anchor.text} />}</div>
          <div className="exploration-card__actions">
            <button type="button" className="btn btn--secondary btn--small action-target" disabled={busy}
              onClick={() => void save()}>{data?.mainLessonId ? "Save tangent & return to parent" : "Save tangent & return"}</button>
            <a className="btn btn--quiet btn--small action-target" href={`#/lessons/${origin.parentId}?message=${origin.anchor.id}`}>Original turn</a>
          </div>
        </>}
        {branches.length > 0 && <>
          <h2 className="exploration-card__label">Explorations <span className="meta">({branches.length})</span></h2>
          <ul className={`exploration-card__list${branches.length > 3 ? " exploration-card__list--scroll" : ""}`}>
            {branches.map((branch) => (
              <li key={branch.lessonId}>
                <a className="btn btn--quiet btn--small action-target" href={`#/lessons/${branch.lessonId}`}>
                  <span>{branch.title}</span>
                  <span className="meta">{branch.saved ? "Saved" : branch.offeredByTutor ? "Optional detour" : "In progress"}</span>
                </a>
              </li>
            ))}
          </ul>
        </>}
      </nav>
    )}
    {showSlot && pending && (
      <section className="exploration-card exploration-card--pending" aria-label="Pending study activity">
        <strong>{pending.title} is still pending</strong>
        <div className="meta">
          {pending.suggestedDate ? `Suggested slot · ${pending.suggestedDate} · ${pending.minutes} min` : "No free slot before your deadline."}
        </div>
        <div className="exploration-card__actions">
          {origin && <button type="button" className="link-btn" onClick={() => setKeepExploring(true)}>Keep exploring</button>}
          {pending.suggestedDate && <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => accept(pending)}>Accept slot</button>}
          <button type="button" className="link-btn" onClick={() => {
            setDismissed(slotKey);
            if (dismissedKey) {
              try { sessionStorage.setItem(dismissedKey, "1"); } catch { /* local dismissal still works */ }
            }
          }}>Dismiss</button>
          <a className="link-btn" href={`#/study/${pending.goalId}`}>Study plan</a>
        </div>
      </section>
    )}
    {error && <div className="turn-status turn-status--failed" role="alert">{error}</div>}
  </>;
}
