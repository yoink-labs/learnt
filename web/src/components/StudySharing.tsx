import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useState } from "react";
import {
  errorText, FOCUS_BUNDLE_PROMPT_LIMIT, initialFocusBundleSelection, initialSharedStudyTiming, sharedStudyPrompts,
  STUDY_DAYS, STUDY_SHARE_MAX_BYTES, studyDate, studyPrerequisiteSummary, studySourceDates, toggleFocusBundleLesson,
  type FocusBundleOptions, type StudyActivity, type StudyPlan, type StudyShare, type StudySchedule, type StudyTiming,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { downloadJson } from "../downloadJson.ts";
import { StudyCitations } from "./StudyCitations.tsx";

function Contents({ share, original }: { share: StudyShare; original?: readonly StudyActivity[] }) {
  const dates = share.timeline.kind === "fixed" ? share.timeline.dates : null;
  const milestones = share.version === 2 ? share.milestoneIds : [];
  const activePrompt = share.version === 2 ? share.activePrompt : 0;
  return <div className="study-share__contents">
    <h3>{share.target.title}</h3>
    <p>{dates ? `Fixed calendar · Target ${share.target.deadline} · ${share.target.timezone}`
      : "Flexible schedule · Activities are placed before the recipient’s deadline."}</p>
    <ol className="study-share__items">
      {share.proposal.activities.map((item) => <li key={item.id}>
        <strong>{item.title}</strong><span className="meta">{item.minutes} min{dates && ` · ${dates[item.id] ?? "Unscheduled"}`}{milestones.includes(item.id) && " · Milestone"}</span>
        {studyPrerequisiteSummary(item, share.proposal.activities, original).map((line) => <div className="meta" key={line}>{line}</div>)}
        <StudyCitations item={item} sources={share.proposal.sources} />
      </li>)}
    </ol>
    <details>
      <summary>Plan details and sources</summary>
      <p>{share.target.description}</p><Prose text={share.proposal.summary} />
      <ul>{share.proposal.activities.map((item) => <li key={item.id}><strong><Prose compact text={item.title} /></strong><Prose text={item.description} /></li>)}</ul>
      <ul>{share.proposal.sources.map((source, index) => <li key={index}>
        {[source.title, studySourceDates(source), source.url].filter(Boolean).join(" · ")}
      </li>)}</ul>
    </details>
    {sharedStudyPrompts(share).map((prompt, index) => <details key={index}>
      <summary>{prompt.title}{index === activePrompt ? " · Active prompt" : " · Library prompt"}</summary><p>{prompt.text}</p>
    </details>)}
    {share.guidance && <details><summary>Focus guidance</summary><p>{share.guidance}</p></details>}
  </div>;
}

export function ExportStudy({ plan, close }: { plan: StudyPlan; close(): void }) {
  const [selection, setSelection] = useState(() => initialFocusBundleSelection(plan));
  const [options, setOptions] = useState<FocusBundleOptions | null>(null);
  const [optionsError, setOptionsError] = useState("");
  const [share, setShare] = useState<StudyShare | null>(null);
  const [error, setError] = useState("");
  const goalId = plan.id;

  useEffect(() => {
    let current = true;
    void api.focusBundleOptions(goalId).then(
      (value) => { if (current) setOptions(value); },
      (failure: unknown) => { if (current) setOptionsError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [goalId]);

  useEffect(() => {
    if (!selection.activityIds.length) return;
    let current = true;
    void api.exportFocusBundle(goalId, selection).then(
      (value) => { if (current) setShare(value); },
      (failure: unknown) => { if (current) setError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [goalId, selection]);

  function change(next: typeof selection) {
    setShare(null);
    setError("");
    setSelection(next);
  }

  return <section className="study-panel study-share" aria-label="Export focus bundle">
    <h2>Export focus bundle</h2>
    <div className="study-share__options">
      <label>Schedule <select value={selection.schedule} onChange={(event) => change({ ...selection, schedule: event.target.value as StudySchedule })}>
        <option value="flexible">Flexible</option><option value="fixed">Fixed dates</option>
      </select></label>
      {options?.hasGuidance && <label><input type="checkbox" checked={selection.guidance}
        onChange={(event) => change({ ...selection, guidance: event.target.checked })} /> Include focus guidance</label>}
    </div>
    <fieldset className="study-share__choices">
      <legend>Lessons in plan order</legend>
      {plan.items.map(({ id, title }) => <div className="study-share__lesson" key={id}>
        <label><input type="checkbox" checked={selection.activityIds.includes(id)}
          onChange={() => change(toggleFocusBundleLesson(selection, id))} /> {title}</label>
        <label><input type="checkbox" checked={selection.milestoneIds.includes(id)} disabled={!selection.activityIds.includes(id)}
          aria-label={`Milestone for ${title}`} onChange={(event) => change({ ...selection,
            milestoneIds: event.target.checked ? [...selection.milestoneIds, id] : selection.milestoneIds.filter((item) => item !== id),
          })} /> Milestone</label>
      </div>)}
    </fieldset>
    <fieldset className="study-share__choices">
      <legend>Reusable prompts</legend>
      {optionsError ? <p className="form-error" role="alert">{optionsError}</p> : !options && <p role="status">Loading prompts…</p>}
      {options?.prompts.map(({ id, title }) => {
        const selected = selection.promptIds.includes(id);
        return <label key={id}><input type="checkbox" checked={selected}
          disabled={!selected && selection.promptIds.length >= FOCUS_BUNDLE_PROMPT_LIMIT}
          onChange={() => change({ ...selection, promptIds: selected
            ? selection.promptIds.filter((item) => item !== id) : [...selection.promptIds, id] })}
        /> {title}{id === options.activePromptId ? " · Active for this focus" : ""}</label>;
      })}
    </fieldset>
    {!selection.activityIds.length ? <p className="meta">Select at least one lesson.</p> : error
      ? <p className="form-error" role="alert">{error}</p> : share
        ? <section className="study-share__contents" aria-label="Export preview"><h3>Preview</h3><Contents share={share} original={plan.items} /></section>
        : <p role="status">Loading export preview…</p>}
    <p className="meta">The recipient starts with their own learning history.</p>
    <div className="study-actions">
      <button className="btn btn--primary" disabled={!share} onClick={() => share && downloadJson("learnt-focus-bundle.json", share, 0)}>Download bundle</button>
      <button className="btn btn--secondary" onClick={close}>Close</button>
    </div>
  </section>;
}

export function ImportStudy({ busy, onImport, close }: {
  busy: boolean; onImport(share: StudyShare, timing?: StudyTiming): void; close(): void;
}) {
  const [share, setShare] = useState<StudyShare | null>(null);
  const [timing, setTiming] = useState<StudyTiming | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function preview(file: File) {
    setLoading(true);
    setShare(null);
    setTiming(null);
    setError("");
    try {
      if (file.size > STUDY_SHARE_MAX_BYTES) throw new Error("Choose a bundle or plan file under 512 KB.");
      const value = await api.previewStudy(JSON.parse(await file.text()));
      if (value.timeline.kind === "flexible") {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        const settings = await api.settings().catch(() => undefined);
        setTiming(initialSharedStudyTiming(value, timezone, settings));
      }
      setShare(value);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }

  return <form className="study-panel study-share study-form" aria-label="Import focus bundle" onSubmit={(event) => {
    event.preventDefault();
    if (share && !busy && !loading) onImport(share, timing ?? undefined);
  }}>
    <h2>Import focus bundle</h2>
    <label>Bundle or study plan file <input type="file" accept=".json,application/json" disabled={busy || loading} onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      if (file) void preview(file);
    }} /></label>
    {loading && <p role="status">Checking file…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {share && <Contents share={share} />}
    {timing && <fieldset disabled={busy}>
      <legend>Your schedule</legend>
      <label>Target date <input type="date" min={studyDate(timing.timezone)} value={timing.deadline}
        onChange={(event) => setTiming({ ...timing, deadline: event.target.value })} required /></label>
      <p className="meta">Minutes available each week in {timing.timezone}</p>
      <div className="study-days">
        {[1, 2, 3, 4, 5, 6, 0].map((day) => <label key={day}>{STUDY_DAYS[day]}
          <input type="number" aria-label={`${STUDY_DAYS[day]} minutes`} min={0} max={1440} required
            value={timing.availability[day]} onChange={(event) => setTiming({
              ...timing, availability: timing.availability.map((value, index) => index === day ? Number(event.target.value) : value),
            })} />
        </label>)}
      </div>
    </fieldset>}
    <div className="study-actions">
      <button className="btn btn--primary" disabled={!share || loading || busy}>Import into my library</button>
      <button type="button" className="btn btn--secondary" onClick={close} disabled={busy}>Cancel</button>
    </div>
  </form>;
}
