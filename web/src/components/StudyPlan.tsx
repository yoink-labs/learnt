import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  assessmentReadiness, dueStudyItems, errorText, Intents, studyDuration, SKILL_STATUS_TEXT, STUDY_DAYS, STUDY_SOURCE_LABEL, studyDate,
  type StudyCommand, type StudyCommandResult, type StudyItem, type StudyLibrary, type StudyPlan, type StudyTarget, type StudyTiming,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { BankIcon, HomeIcon, SettingsIcon, StudyIcon } from "./icons.tsx";
import { ExportStudy, ImportStudy } from "./StudySharing.tsx";
import { StudyReviews } from "./StudyReviews.tsx";
import "./study.css";

type WithoutId<T> = T extends unknown ? Omit<T, "commandId"> : never;
type StudyIntent = WithoutId<StudyCommand>;

const goalHref = (id: string) => `#/study/${encodeURIComponent(id)}`;
const lessonHref = (id: string) => `#/lessons/${encodeURIComponent(id)}`;

function dateLabel(date: string): string {
  return new Date(date + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function itemDate(item: StudyItem, today: string): string {
  if (item.completed) return "Completed";
  if (!item.date) return "Unscheduled";
  if (item.date === today) return "Due today";
  return item.date < today ? `Overdue · ${dateLabel(item.date)}` : dateLabel(item.date);
}

function useStudy(goalId?: string) {
  const [library, setLibrary] = useState<StudyLibrary | null>(null);
  const [selected, setSelected] = useState<StudyPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let delay = 5000;
      try {
        const [data, plan] = await Promise.all([api.studyLibrary(), goalId ? api.studyPlan(goalId) : null]);
        if (cancelled) return;
        setLibrary(data);
        setSelected(plan);
        setError(null);
        if ((plan ?? data.active)?.research === "working") delay = 700;
      } catch (err) {
        if (!cancelled) setError(errorText(err));
      } finally {
        if (!cancelled) timer = setTimeout(load, delay);
      }
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [goalId, refresh]);

  return { library, plan: goalId ? selected : library?.active, error, reload: () => setRefresh((n) => n + 1) };
}

function useStudyAction() {
  const intents = useRef(new Intents());
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(command: StudyIntent): Promise<StudyCommandResult | undefined> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      let result: StudyCommandResult | undefined;
      await intents.current.once(JSON.stringify(command), async (commandId) => {
        result = (await api.studyCommand({ ...command, commandId })).result;
      });
      return result;
    } catch (err) {
      setError(errorText(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function openSession(result: StudyCommandResult | undefined) {
  if (result?.sessionLessonId) navigate(`/lessons/${encodeURIComponent(result.sessionLessonId)}`);
}

function initialTarget(): StudyTarget {
  return {
    title: "", description: "", deadline: "",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    availability: [0, 30, 30, 30, 30, 30, 0],
  };
}

function StudyForm({ existing, busy, onSave, onCancel }: {
  existing?: StudyPlan;
  busy: boolean;
  onSave(target: StudyTarget): void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<StudyTarget>(() => existing ?? initialTarget());
  const change = (fields: Partial<StudyTarget>) => setDraft((previous) => ({ ...previous, ...fields }));
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    onSave(draft);
  }
  return (
    <form className="study-panel study-form" onSubmit={onSubmit}>
      <h2>{existing ? "Edit deadline and availability" : "Create a study goal"}</h2>
      {!existing && <>
        <label>Goal <input name="title" value={draft.title} onChange={(event) => change({ title: event.target.value })}
          maxLength={120} placeholder="Stripe backend coding interview" required /></label>
        <label>Role or interview details <textarea name="description" value={draft.description} rows={3}
          onChange={(event) => change({ description: event.target.value })}
          maxLength={2400} placeholder="Add the role, interview round, or recruiter brief." required /></label>
      </>}
      <label>Deadline <input name="deadline" type="date" min={studyDate(draft.timezone)} value={draft.deadline}
        onChange={(event) => change({ deadline: event.target.value })} required /></label>
      <fieldset>
        <legend>Weekly availability</legend>
        <p className="meta">Minutes you can study each day · {draft.timezone}</p>
        <div className="study-days">
          {[1, 2, 3, 4, 5, 6, 0].map((day) => (
            <label key={day}>{STUDY_DAYS[day]}
              <input type="number" name={STUDY_DAYS[day]} aria-label={`${STUDY_DAYS[day]} minutes`} min={0} max={1440} step={1}
                value={draft.availability[day] ?? ""}
                onChange={(event) => change({ availability: draft.availability.map((value, index) =>
                  index === day ? Number(event.target.value) : value) })} />
            </label>
          ))}
        </div>
      </fieldset>
      <div className="study-actions">
        <button className="btn btn--primary" disabled={busy}>{existing ? "Save and refit plan" : "Research and build plan"}</button>
        {onCancel && <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
    </form>
  );
}

function StartPractice({ item, start, busy, archived }: {
  item: StudyItem; start(item: StudyItem): void; busy: boolean; archived?: boolean;
}) {
  if (item.lessonId) {
    return <a className="btn btn--secondary btn--small" href={lessonHref(item.lessonId)}>{item.completed ? "Open lesson" : "Resume"}</a>;
  }
  return archived ? null : <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => start(item)}>Practice</button>;
}

export function HomeStudy() {
  const { library } = useStudy();
  const action = useStudyAction();
  const plan = library?.active;
  if (!plan) return null;
  const due = dueStudyItems(plan);
  return (
    <section className="section" aria-label="Due for your goal">
      <div className="section__head">
        <h2 className="section__title">Due for your goal</h2>
        <a className="study-link" href={goalHref(plan.id)}>Open study plan →</a>
      </div>
      <div className="study-panel study-home">
        <div className="study-home__title">
          <h3>{plan.title}</h3>
          <span className="meta">Target {dateLabel(plan.deadline)}</span>
        </div>
        {plan.research !== "ready" && <p className="meta">{plan.research === "working" ? "The tutor is researching your goal." : "Open the plan to retry research."}</p>}
        {plan.research === "ready" && !due.length && <p className="meta">Nothing due today.</p>}
        {due.map((item) => <div className="study-row" key={item.id}>
          <div><strong><Prose compact text={item.title} /></strong><div className="meta">{itemDate(item, plan.today)} · {item.minutes} min</div></div>
          <StartPractice item={item} busy={action.busy} start={() => {
            void action.run({ kind: "study.start", goalId: plan.id, activityId: item.id }).then(openSession);
          }} />
        </div>)}
        {action.error && <p className="form-error" role="alert">{action.error}</p>}
      </div>
    </section>
  );
}

export function StudyPage({ demo, goalId, creating }: { demo: boolean; goalId?: string; creating?: boolean }) {
  const { library, plan, error, reload } = useStudy(goalId);
  const [sharing, setSharing] = useState<"import" | "export" | null>(null);
  const [editing, setEditing] = useState<StudyPlan | null>(null);
  const action = useStudyAction();
  const active = !plan?.archivedAt;
  const ready = plan?.proposal;
  const overflow = plan?.items.filter((item) => !item.date && !item.completed) ?? [];
  const remaining = plan?.items.filter((item) => !item.completed).reduce((total, item) => total + item.minutes, 0) ?? 0;
  const readiness = plan ? assessmentReadiness(plan) : null;
  const sessions = plan?.items.filter((item) => item.date || item.completed).sort((a, b) =>
    Number(a.completed) - Number(b.completed) || (a.date ?? "").localeCompare(b.date ?? "")) ?? [];

  function start(goal: StudyPlan, activityId?: string) {
    void action.run({ kind: "study.start", goalId: goal.id, activityId }).then(openSession);
  }

  return (
    <div className="app-shell study-shell">
      <aside className="sidebar">
        <div className="sidebar__brand"><span className="brand-dot">l</span> learnt</div>
        <nav className="sidebar__nav" aria-label="Main">
          <a className="nav-item" href="#/"><HomeIcon /> Home</a>
          <a className="nav-item nav-item--active" href="#/study" aria-current="page"><StudyIcon /> Study plan</a>
          <a className="nav-item" href={plan && !plan.archivedAt ? `#/practice?goal=${encodeURIComponent(plan.id)}` : "#/practice"}><StudyIcon /> Offline practice</a>
          <a className="nav-item" href="#/assessments"><BankIcon /> Assessments</a>
        </nav>
        {!!library?.goals.length && <>
          <div className="sidebar__label">Goals</div>
          <nav className="sidebar__nav" aria-label="Goals">
            {library.goals.map((goal) => (
              <a key={goal.id} href={goalHref(goal.id)} title={goal.title}
                className={`nav-item nav-item--plain${plan?.id === goal.id && !creating ? " nav-item--active" : ""}`}>
                {goal.title}{goal.archivedAt ? " · Archived" : ""}
              </a>
            ))}
          </nav>
        </>}
        <nav className="sidebar__nav sidebar__settings">
          <a className="nav-item" href="#/settings"><SettingsIcon /> Settings</a>
        </nav>
        <div className="sidebar__footer"><span className="status-dot" /> Local library {demo && <span className="pill pill--demo">Demo</span>}</div>
      </aside>
      <main className="study-main">
        <header className="topbar">
          <span className="crumb crumb--current">Study plan</span>
          <div className="study-actions">
            <button className="btn btn--secondary btn--small" onClick={() => setSharing(sharing === "import" ? null : "import")}>Import plan</button>
            <a className="btn btn--secondary btn--small" href="#/study/new" onClick={() => setSharing(null)}>New goal</a>
          </div>
        </header>
        <div className="study-body">
          {error && <p className="form-error" role="alert">{error} <button className="link-btn" onClick={reload}>Retry</button></p>}
          {action.error && <p className="form-error" role="alert">{action.error}</p>}
          {!library && !error && <p role="status">Opening your study plan…</p>}
          {sharing === "import" && <ImportStudy busy={action.busy} close={() => setSharing(null)} onImport={(share, timing) => {
            void action.run({ kind: "study.import", share, timing }).then((result) => {
              if (!result) return;
              setSharing(null);
              setEditing(null);
              navigate(`/study/${result.goalId}`);
              reload();
            });
          }} />}
          {sharing !== "import" && library && (creating || (!plan && !goalId)) && (
            <StudyForm busy={action.busy} onSave={(target) => {
              void action.run({ kind: "study.create", target }).then((result) => {
                if (result) navigate(`/study/${result.goalId}`);
              });
            }} onCancel={creating && library.active ? () => navigate("/study") : undefined} />
          )}
          {plan && !creating && sharing !== "import" && <>
            <div className="study-heading">
              <div>
                <h1>{plan.title}</h1>
                <p className="meta">Target {dateLabel(plan.deadline)} · {plan.timezone}{plan.sharedSchedule === "fixed" && " · Fixed calendar"}{!active && " · Archived"}</p>
              </div>
              <div className="study-actions">
                {ready && <button className="btn btn--secondary btn--small" onClick={() => setSharing(sharing === "export" ? null : "export")}>Export plan</button>}
                {active && plan.sharedSchedule !== "fixed" && !editing && <button className="btn btn--secondary btn--small" onClick={() => setEditing(plan)}>Edit availability</button>}
                {active && <button className="btn btn--secondary btn--small" disabled={action.busy} onClick={() => {
                  void action.run({ kind: "study.archive", goalId: plan.id, expectedRevision: plan.revision }).then((result) => {
                    if (result) {
                      setEditing(null);
                      if (!goalId) navigate(`/study/${plan.id}`);
                      else reload();
                    } else reload();
                  });
                }}>Archive goal</button>}
              </div>
            </div>
            {ready && sharing === "export" && <ExportStudy key={plan.id} goalId={plan.id} defaultSchedule={plan.sharedSchedule} close={() => setSharing(null)} />}
            {editing && active && (editing.id !== plan.id || editing.revision !== plan.revision) && <p role="alert">
              The plan changed while you were editing. <button className="link-btn" onClick={() => setEditing(plan)}>Load current plan</button>
            </p>}
            {editing && active && editing.id === plan.id && editing.revision === plan.revision && <StudyForm key={editing.id} existing={editing} busy={action.busy} onCancel={() => setEditing(null)}
              onSave={({ deadline, timezone, availability }) => {
                const timing: StudyTiming = { deadline, timezone, availability };
                void action.run({ kind: "study.edit", goalId: editing.id, expectedRevision: editing.revision, timing }).then((result) => {
                  if (result) setEditing(null);
                  reload();
                });
              }} />}
            {!ready && <section className="study-panel study-pad">
              {plan.research === "working"
                ? <p role="status">The tutor is researching your goal and preparing a sourced plan…</p>
                : <p>{active ? plan.researchError || "The tutor did not save a proposal. You can retry from this goal." : "This goal was archived before its plan was ready."}</p>}
              {plan.research === "retry" && active && <button className="btn btn--primary" disabled={action.busy}
                onClick={() => void action.run({ kind: "study.research", goalId: plan.id }).then(reload)}>Retry research</button>}
              <a className="study-link" href={lessonHref(plan.id)}>Open research conversation</a>
            </section>}
            {ready && <>
              <section className="study-panel study-overview">
                <div>
                  <h2>Research and sources</h2>
                  <Prose text={ready.summary} />
                  <ul className="study-sources">
                    {ready.sources.map((source, index) => <li key={index}>
                      <a className="study-link" href={source.url} target="_blank" rel="noreferrer">{source.title} ↗</a>
                      <span className="meta">{STUDY_SOURCE_LABEL[source.kind]}</span>
                    </li>)}
                  </ul>
                </div>
                <div className="study-capacity">
                  {plan.sharedSchedule === "fixed" ? <>
                    <h2>Shared calendar</h2>
                    <p className="meta">Activity dates follow the original timeline.</p>
                  </> : <>
                  <h2>Study capacity</h2>
                  <strong>{readiness?.judgment}</strong>
                  <dl>
                    <div><dt>Planned work left</dt><dd>{remaining} min</dd></div>
                    <div><dt>Available through {dateLabel(plan.deadline)}</dt><dd>{plan.availableMinutes} min</dd></div>
                  </dl>
                  <meter min={0} max={Math.max(1, remaining, plan.availableMinutes)} value={Math.min(remaining, plan.availableMinutes)}
                    aria-label="Planned minutes against available minutes" />
                  <p className="meta">{readiness?.missing.length ? `Still untested: ${readiness.missing.join(", ")}` : "Every target skill has been sampled"}</p>
                  {dueStudyItems(plan).some((item) => item.date! < plan.today) && <p className="meta">Overdue sessions keep their date until you refit the plan.</p>}
                  </>}
                  <dl><div><dt>Active study (min:sec)</dt><dd>{studyDuration(plan.activeStudyMs)}</dd></div></dl>
                </div>
              </section>
              <div className="study-actions study-start">
                {plan.diagnosticLessonId
                  ? <a className="btn btn--primary" href={lessonHref(plan.diagnosticLessonId)}>Open diagnostic</a>
                  : active && <button className="btn btn--primary" disabled={action.busy} onClick={() => start(plan)}>Start diagnostic</button>}
                {active && plan.items.some((item) => !item.completed) && <button className="btn btn--secondary" disabled={action.busy}
                  onClick={() => start(plan, (sessions.find((item) => !item.completed) ?? overflow[0])?.id)}>Practice now</button>}
                <a className="btn btn--secondary" href={`#/assessments?goal=${encodeURIComponent(plan.id)}`}>Create assessment</a>
                {!plan.sharedSchedule && <a className="study-link" href={lessonHref(plan.id)}>Research conversation</a>}
              </div>
              {!!overflow.length && <section className="study-panel study-overflow" aria-label="Beyond capacity">
                <div className="study-overflow__header">
                  <div><h2>Beyond capacity</h2><p>These sessions need {overflow.reduce((sum, item) => sum + item.minutes, 0)} min and have no slot before the deadline.</p></div>
                  {active && <button className="btn btn--secondary btn--small" onClick={() => setEditing(plan)}>Change deadline or study time</button>}
                </div>
                {overflow.map((item) => <div className="study-row" key={item.id}>
                  <div><strong><Prose compact text={item.title} /></strong><div className="meta">{item.minutes} min</div></div>
                  <StartPractice item={item} busy={action.busy} archived={!active} start={() => start(plan, item.id)} />
                </div>)}
              </section>}
              <StudyReviews plan={plan} busy={action.busy} open={(review, fresh) => {
                void action.run({ kind: "study.review", goalId: plan.id, activityId: review.activityId, step: review.step, fresh }).then(openSession);
              }} save={async (intervals, expectedRevision) => {
                const result = await action.run({ kind: "study.review_intervals", goalId: plan.id, expectedRevision, intervals });
                reload();
                return !!result;
              }} />
              <div className="study-grid">
                <section className="study-panel">
                  <h2 className="study-panel__heading">Per-skill evidence</h2>
                  {plan.items.map((item) => <div className="study-row study-skill" key={item.id}>
                    <div><strong><Prose compact text={item.title} /></strong><div className="meta">{SKILL_STATUS_TEXT[item.evidence.status]}</div></div>
                    {item.evidence.assessment && <a className="study-link"
                      href={`#/assessments/runs/${encodeURIComponent(item.evidence.assessment.runId)}?attempt=${encodeURIComponent(item.evidence.attemptId!)}`}>View assessment submission</a>}
                    {item.evidence.lessonId && item.evidence.attemptId && <a className="study-link"
                      href={`${lessonHref(item.evidence.lessonId)}?attempt=${encodeURIComponent(item.evidence.attemptId)}`}>View attempt</a>}
                  </div>)}
                </section>
                <section className="study-panel">
                  <h2 className="study-panel__heading">Scheduled sessions</h2>
                  {!sessions.length && <p className="study-pad meta">Add study time or move the deadline to make room.</p>}
                  {sessions.map((item) => <div className="study-row" key={item.id}>
                    <div>
                      <div className="meta">{itemDate(item, plan.today)} · {item.minutes} min</div>
                      <strong><Prose compact text={item.title} /></strong>
                      <div className="study-item-description"><Prose text={item.description} /></div>
                      <div className="study-item-sources">
                        {item.sourceIndexes.map((index) => <a key={index} className="study-link"
                          href={ready.sources[index]!.url} target="_blank" rel="noreferrer">{ready.sources[index]!.title}</a>)}
                      </div>
                    </div>
                    <StartPractice item={item} busy={action.busy} archived={!active} start={() => start(plan, item.id)} />
                  </div>)}
                </section>
              </div>
            </>}
          </>}
        </div>
      </main>
    </div>
  );
}
