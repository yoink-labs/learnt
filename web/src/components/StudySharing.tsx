import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useState } from "react";
import {
  errorText, initialSharedStudyTiming, STUDY_DAYS, STUDY_SHARE_MAX_BYTES, studyDate,
  type SharedStudyPlan, type StudySchedule, type StudyTiming,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { downloadJson } from "../downloadJson.ts";

function Contents({ share }: { share: SharedStudyPlan }) {
  const dates = share.timeline.kind === "fixed" ? share.timeline.dates : null;
  return <div className="study-share__contents">
    <h3>{share.target.title}</h3>
    <p>{dates ? `Fixed calendar · Target ${share.target.deadline} · ${share.target.timezone}`
      : "Flexible schedule · Activities are placed before the recipient’s deadline."}</p>
    <ol className="study-share__items">
      {share.proposal.activities.map((item) => <li key={item.id}>
        <strong>{item.title}</strong><span className="meta">{item.minutes} min{dates && ` · ${dates[item.id] ?? "Unscheduled"}`}</span>
      </li>)}
    </ol>
    <details>
      <summary>Plan details and sources</summary>
      <p>{share.target.description}</p><Prose text={share.proposal.summary} />
      <ul>{share.proposal.activities.map((item) => <li key={item.id}><strong><Prose compact text={item.title} /></strong><Prose text={item.description} /></li>)}</ul>
      <ul>{share.proposal.sources.map((source, index) => <li key={index}>{source.title} · {source.url}</li>)}</ul>
    </details>
    {share.prompt && <details><summary>Prompt · {share.prompt.title}</summary><p>{share.prompt.text}</p></details>}
    {share.guidance && <details><summary>Focus guidance</summary><p>{share.guidance}</p></details>}
  </div>;
}

export function ExportStudy({ goalId, defaultSchedule = "flexible", close }: {
  goalId: string; defaultSchedule?: StudySchedule; close(): void;
}) {
  const [schedule, setSchedule] = useState<StudySchedule>(defaultSchedule);
  const [prompt, setPrompt] = useState(false);
  const [guidance, setGuidance] = useState(false);
  const [share, setShare] = useState<SharedStudyPlan | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    void api.exportStudy(goalId, schedule, prompt, guidance).then(
      (value) => { if (current) setShare(value); },
      (failure: unknown) => { if (current) setError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [goalId, schedule, prompt, guidance]);

  function change(update: () => void) {
    setShare(null);
    setError("");
    update();
  }

  return <section className="study-panel study-share" aria-label="Export study plan">
    <h2>Export study plan</h2>
    <div className="study-share__options">
      <label>Schedule <select value={schedule} onChange={(event) => change(() => setSchedule(event.target.value as StudySchedule))}>
        <option value="flexible">Flexible</option><option value="fixed">Fixed dates</option>
      </select></label>
      <label><input type="checkbox" checked={prompt} onChange={(event) => change(() => setPrompt(event.target.checked))} /> Include active prompt</label>
      <label><input type="checkbox" checked={guidance} onChange={(event) => change(() => setGuidance(event.target.checked))} /> Include focus guidance</label>
    </div>
    {error ? <p className="form-error" role="alert">{error}</p> : share ? <Contents share={share} /> : <p role="status">Loading export preview…</p>}
    {guidance && share && !share.guidance && <p className="meta">This focus has no saved guidance.</p>}
    <p className="meta">The recipient starts with fresh attempts and tutor notes.</p>
    <div className="study-actions">
      <button className="btn btn--primary" disabled={!share} onClick={() => share && downloadJson("learnt-study-plan.json", share)}>Download plan</button>
      <button className="btn btn--secondary" onClick={close}>Close</button>
    </div>
  </section>;
}

export function ImportStudy({ busy, onImport, close }: {
  busy: boolean; onImport(share: SharedStudyPlan, timing?: StudyTiming): void; close(): void;
}) {
  const [share, setShare] = useState<SharedStudyPlan | null>(null);
  const [timing, setTiming] = useState<StudyTiming | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function preview(file: File) {
    setLoading(true);
    setShare(null);
    setTiming(null);
    setError("");
    try {
      if (file.size > STUDY_SHARE_MAX_BYTES) throw new Error("Choose a plan file under 512 KB.");
      const value = await api.previewStudy(JSON.parse(await file.text()));
      setShare(value);
      if (value.timeline.kind === "flexible") {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        setTiming(initialSharedStudyTiming(value, timezone));
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }

  return <form className="study-panel study-share study-form" aria-label="Import study plan" onSubmit={(event) => {
    event.preventDefault();
    if (share) onImport(share, timing ?? undefined);
  }}>
    <h2>Import study plan</h2>
    <label>Plan file <input type="file" accept=".json,application/json" disabled={busy || loading} onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      if (file) void preview(file);
    }} /></label>
    {loading && <p role="status">Checking plan file…</p>}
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
