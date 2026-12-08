import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  assessmentReadiness, conceptPath, dueStudyItems, dueStudyReviews, errorText, initialStudySchedule, HttpError, Intents, studyDuration, SKILL_STATUS_TEXT,
  STUDY_ACTIVITY_MAX_MINUTES, STUDY_DAYS, STUDY_SOURCE_LABEL, studyDate, studyReviewLabel, studySourceDates,
  type StudyAttemptReference, type StudyHelpKind, type StudyCommand, type StudyCommandResult, type StudyItem, type StudyLibrary, type StudyPlan, type StudyTarget, type StudyTiming,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { Prose } from "../markdown/Prose.tsx";
import { assessmentRunPath, navigate } from "../router.ts";
import { BankIcon, HomeIcon, SettingsIcon, StudyIcon } from "./icons.tsx";
import { StudyCitations } from "./StudyCitations.tsx";
import { ExportStudy, ImportStudy } from "./StudySharing.tsx";
import { StudyReviews } from "./StudyReviews.tsx";
import "./study.css";

type WithoutId<T> = T extends unknown ? Omit<T, "commandId"> : never;
type StudyIntent = WithoutId<StudyCommand>;
type StudyAction = StudyIntent | { kind: "turn.cancel"; goalId: string; turnId: string };

const goalHref = (id: string) => `#/study/${encodeURIComponent(id)}`;
const lessonHref = (id: string) => `#/lessons/${encodeURIComponent(id)}`;

const HELP_LABELS: Record<StudyHelpKind, string> = {
  hint: "Hint", reveal: "Revealed solution", feedback: "Earlier feedback", clarification: "Clarification",
  coaching: "Coaching", collaboration: "Collaboration",
};

function StudyAttemptLink({ submission, label }: { submission: StudyAttemptReference; label?: string }) {
  const { attemptId, assessment, lessonId } = submission;
  if (!attemptId) return null;
  const href = assessment ? `#${assessmentRunPath(assessment.runId, attemptId)}`
    : lessonId ? `${lessonHref(lessonId)}?attempt=${encodeURIComponent(attemptId)}` : null;
  return href && <a className="study-link" href={href}>
    {label ?? (assessment ? "View assessment submission" : "View attempt")}
  </a>;
}

function dateLabel(date: string): string {
  return new Date(date + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

function itemDate(item: StudyItem, today: string): string {
  if (item.completed) return "Completed";
  if (!item.date) return "Unscheduled";
  if (item.date === today) return "Due today";
  return item.date < today ? `Overdue · ${dateLabel(item.date)}` : dateLabel(item.date);
}

function StudyPrerequisites({ item, titles }: { item: StudyItem; titles: ReadonlyMap<string, string> }) {
  if (!item.completed && item.prerequisiteIds?.length) {
    return <div className="meta">Schedule after {item.prerequisiteIds.map((id) => titles.get(id)).join(", ")}</div>;
  }
  return null;
}

function MissedSession({ date, fixed, busy, accept }: {
  date: string | null;
  fixed: boolean;
  busy: boolean;
  accept(date: string): void;
}) {
  const [dismissed, setDismissed] = useState(false);
  return <div className="study-missed">
    <p className="meta">This session is still pending and counts toward the work left before your target.</p>
    {date ? dismissed
      ? <button className="link-btn" onClick={() => setDismissed(false)}>Review new date</button>
      : <>
        <p>Proposed date <strong>{dateLabel(date)}</strong></p>
        <div className="study-actions">
          <button className="btn btn--primary btn--small" disabled={busy} onClick={() => accept(date)}>Accept new date</button>
          <button className="btn btn--secondary btn--small" disabled={busy} onClick={() => setDismissed(true)}>Dismiss</button>
        </div>
      </>
      : <p>{fixed ? "The shared calendar fixes this session’s date." : "No slot fits this session before the target date."}</p>}
  </div>;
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
  const [pending, setPending] = useState<StudyCommand["kind"] | "turn.cancel" | null>(null);
  const [failure, setFailure] = useState<{ message: string; command: StudyAction } | null>(null);
  async function perform<T>(command: StudyAction, send: (id: string) => Promise<T>, onRefreshRequired?: () => void) {
    if (busyRef.current) return;
    busyRef.current = true;
    setPending(command.kind);
    setFailure(null);
    try {
      let result: T | undefined;
      await intents.current.once(JSON.stringify(command), async (commandId) => {
        result = await send(commandId);
      });
      return result;
    } catch (err) {
      if (err instanceof HttpError && (err.status === 0 || err.status === 409)) onRefreshRequired?.();
      setFailure({ message: errorText(err), command });
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  }
  return {
    busy: pending !== null, pending, failure, clearError: () => setFailure(null),
    run: (command: StudyIntent, onRefreshRequired?: () => void) =>
      perform(command, async (commandId) => (await api.studyCommand({ ...command, commandId })).result, onRefreshRequired),
    stop: (goalId: string, turnId: string) => perform({ kind: "turn.cancel", goalId, turnId },
      (commandId) => api.command(goalId, { kind: "turn.cancel", turnId, commandId })),
  };
}

function openSession(result: StudyCommandResult | undefined) {
  if (result?.sessionLessonId) navigate(`/lessons/${encodeURIComponent(result.sessionLessonId)}`);
}

function StudyForm({ existing, busy, submitting = false, error, onEdit, onSave, onCancel }: {
  existing?: StudyPlan;
  busy: boolean;
  submitting?: boolean;
  error?: string | null;
  onEdit?: () => void;
  onSave(target: StudyTarget): void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<StudyTarget | undefined>(existing);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const errorId = useId();
  useEffect(() => {
    if (existing) return;
    let cancelled = false;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    void api.settings().catch(() => undefined).then((settings) => {
      if (cancelled) return;
      setDraft({ title: "", description: "", deadline: "", ...initialStudySchedule(timezone, settings) });
    });
    return () => { cancelled = true; };
  }, [existing]);

  if (!draft) return <p role="status">Loading your study schedule…</p>;

  const invalidProps = (name: string) => invalidField === name
    ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  const change = (fields: Partial<StudyTarget>) => {
    setInvalidField(null);
    onEdit?.();
    setDraft({ ...draft, ...fields });
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const invalid = [...event.currentTarget.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find((field) =>
      !field.validity.valid || (field.required && !field.value.trim()));
    if (invalid) {
      setInvalidField(invalid.name);
      invalid.focus();
      return;
    }
    setInvalidField(null);
    onSave(draft);
  };
  const validation = invalidField === "deadline" ? "Choose a deadline today or later."
    : invalidField === "title" ? "Enter a goal."
    : invalidField === "description" ? "Add your role or interview details."
    : invalidField ? "Enter whole minutes from 0 to 1440 for each day." : null;
  return (
    <form className="study-panel study-form" onSubmit={onSubmit} noValidate>
      <h2>{existing ? "Edit deadline and availability" : "Create a study goal"}</h2>
      <fieldset disabled={submitting} className="study-form__fields">
        {!existing && <>
          <label>Goal <input name="title" value={draft.title} onChange={(event) => change({ title: event.target.value })}
            {...invalidProps("title")} maxLength={120} placeholder="Stripe backend coding interview" required /></label>
          <label>Role or interview details <textarea name="description" value={draft.description} rows={3}
            onChange={(event) => change({ description: event.target.value })}
            {...invalidProps("description")} maxLength={2400} placeholder="Add the role, interview round, or recruiter brief." required /></label>
        </>}
        <label>Deadline <input name="deadline" type="date" min={studyDate(draft.timezone)} value={draft.deadline}
          onChange={(event) => change({ deadline: event.target.value })} {...invalidProps("deadline")} required /></label>
        <fieldset>
          <legend>Weekly availability</legend>
          <p className="meta">Minutes you can study each day · {draft.timezone}</p>
          <div className="study-days">
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <label key={day}>{STUDY_DAYS[day]}
                <input type="number" name={STUDY_DAYS[day]} aria-label={`${STUDY_DAYS[day]} minutes`} min={0} max={1440} step={1}
                  {...invalidProps(STUDY_DAYS[day]!)} value={draft.availability[day] ?? ""}
                  onChange={(event) => change({ availability: draft.availability.map((value, index) =>
                    index === day ? Number(event.target.value) : value) })} />
              </label>
            ))}
          </div>
        </fieldset>
      </fieldset>
      <div className="study-actions">
        <button className="btn btn--primary" disabled={busy}>{existing ? "Save and refit plan"
          : submitting ? "Starting research…" : error ? "Retry starting research" : "Research and build plan"}</button>
        {onCancel && <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
      <div role="status">{submitting && "Saving your goal and starting research…"}</div>
      {(validation || error) && <p id={errorId} className="form-error" role="alert">{validation || error}</p>}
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

function ConceptEvidenceLink({ conceptId }: Pick<StudyItem, "conceptId">) {
  return conceptId ? <div><a className="study-link" href={`#${conceptPath(conceptId)}`}>View concept evidence</a></div> : null;
}

function ActivityDuration({ plan, item, action, reload }: {
  plan: StudyPlan;
  item: StudyItem;
  action: ReturnType<typeof useStudyAction>;
  reload(): void;
}) {
  const [draft, setDraft] = useState<{ minutes: string; revision: number } | null>(null);
  if (plan.archivedAt || plan.sharedSchedule === "fixed" || item.completed || item.lessonId || item.sharedWith) return null;

  if (!draft) return <button type="button" className="link-btn study-duration-edit" disabled={action.busy}
    onClick={() => {
      action.clearError();
      setDraft({ minutes: String(item.minutes), revision: plan.revision });
    }}>Edit duration</button>;

  const failed = action.failure?.command;
  const error = failed?.kind === "study.edit" && "activity" in failed && failed.goalId === plan.id && failed.activity.id === item.id
    ? action.failure?.message : undefined;
  const stale = draft.revision !== plan.revision;
  return <form className="study-duration-edit" onSubmit={(event) => {
    event.preventDefault();
    if (stale) return;
    void action.run({ kind: "study.edit", goalId: plan.id, expectedRevision: draft.revision,
      activity: { id: item.id, minutes: Number(draft.minutes) } }).then((result) => {
      if (result) setDraft(null);
      reload();
    });
  }}>
    <label>Estimated minutes <input type="number" autoFocus required min={1} max={STUDY_ACTIVITY_MAX_MINUTES}
      value={draft.minutes} disabled={action.busy} onChange={(event) => setDraft({ ...draft, minutes: event.currentTarget.value })} /></label>
    <div className="study-actions">
      {stale ? <button type="button" className="btn btn--secondary btn--small" disabled={action.busy} onClick={() => {
        action.clearError();
        setDraft({ minutes: String(item.minutes), revision: plan.revision });
      }}>Load current duration</button> : <button className="btn btn--primary btn--small"
        disabled={action.busy || Number(draft.minutes) === item.minutes}>Save and refit</button>}
      <button type="button" className="btn btn--secondary btn--small" disabled={action.busy} onClick={() => {
        action.clearError();
        setDraft(null);
      }}>Cancel</button>
    </div>
    {(error || stale) && <p className="form-error" role="alert">{error ?? "The plan changed while you were editing."}</p>}
  </form>;
}

export function HomeStudy() {
  const { library } = useStudy();
  const action = useStudyAction();
  const plan = library?.active;
  if (!plan) return null;
  const due = dueStudyItems(plan);
  const reviews = dueStudyReviews(plan);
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
        {plan.research === "ready" && !due.length && !reviews.length && <p className="meta">Nothing due today.</p>}
        {due.map((item) => <div className="study-row" key={item.id}>
          <div><strong><Prose compact text={item.title} /></strong><div className="meta">{itemDate(item, plan.today)} · {item.minutes} min</div></div>
          <StartPractice item={item} busy={action.busy} start={() => {
            void action.run({ kind: "study.start", goalId: plan.id, activityId: item.id }).then(openSession);
          }} />
        </div>)}
        {reviews.map((review) => <div className="study-row" key={`review:${review.activityId}:${review.step}`}>
          <div>
            <strong><Prose compact text={review.title} /></strong>
            <div className="meta">Spaced review · {studyReviewLabel(review)}</div>
          </div>
          {review.lessonId && !review.needsFresh
            ? <a className="btn btn--secondary btn--small" href={lessonHref(review.lessonId)}>Resume review</a>
            : <button type="button" className="btn btn--secondary btn--small" disabled={action.busy} onClick={() => {
              void action.run({ kind: "study.review", goalId: plan.id, activityId: review.activityId,
                step: review.step, fresh: review.needsFresh }).then(openSession);
            }}>{review.needsFresh ? "Try a fresh problem" : "Start review"}</button>}
        </div>)}
        {action.failure && <p className="form-error" role="alert">{action.failure.message}</p>}
      </div>
    </section>
  );
}

export function StudyPage({ demo, goalId, creating }: { demo: boolean; goalId?: string; creating?: boolean }) {
  const { library, plan, error, reload } = useStudy(goalId);
  const [sharing, setSharing] = useState<"import" | "export" | null>(null);
  const [editing, setEditing] = useState<StudyPlan | null>(null);
  const [requestedResearch, setRequestedResearch] = useState<{ goalId: string; revision: number }>();
  const [rescheduleRefresh, setRescheduleRefresh] = useState<{ plan: StudyPlan; savedRevision?: number }>();
  const [stoppedTurn, setStoppedTurn] = useState<string>();
  const mounted = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const action = useStudyAction();
  const latestPlan = useRef(plan);
  latestPlan.current = plan;
  // A competing booking can invalidate a slot without changing this goal's revision.
  const awaitingReschedule = !!plan && rescheduleRefresh?.plan.id === plan.id && (rescheduleRefresh.savedRevision === undefined
    ? rescheduleRefresh.plan === plan : plan.revision < rescheduleRefresh.savedRevision);
  const creatingGoal = sharing !== "import" && library && (creating || (!plan && !goalId));
  const active = !plan?.archivedAt;
  const ready = plan?.proposal;
  const startingResearch = action.pending === "study.research"
    || (!!plan && requestedResearch?.goalId === plan.id && plan.revision < requestedResearch.revision);
  const stoppingResearch = action.pending === "turn.cancel" || (!!stoppedTurn && stoppedTurn === plan?.researchTurnId);
  const working = plan?.research === "working";
  const recovery = plan?.researchRecovery;
  const failedCommand = action.failure?.command;
  const createError = failedCommand?.kind === "study.create" ? action.failure?.message : undefined;
  const showActionError = failedCommand && failedCommand.kind !== "study.create"
    && (failedCommand.kind !== "study.edit" || !("activity" in failedCommand))
    && (failedCommand.kind !== "study.research" || (plan?.id === failedCommand.goalId
      && plan.research === "retry" && plan.revision === failedCommand.expectedRevision))
    && (failedCommand.kind !== "turn.cancel" || plan?.researchTurnId === failedCommand.turnId);
  const overflow = plan?.items.filter((item) => !item.date && !item.completed && !item.sharedWith) ?? [];
  const activityTitles = new Map(plan?.items.map(({ id, title }) => [id, title]));
  const readiness = plan ? assessmentReadiness(plan) : null;
  const remaining = readiness?.remainingMinutes ?? 0;
  const sharedItems = plan?.items.filter((item) => item.sharedWith) ?? [];
  const sessions = plan?.items.filter((item) => !item.sharedWith && (item.date || item.completed)).sort((a, b) =>
    Number(a.completed) - Number(b.completed) || (a.date ?? "").localeCompare(b.date ?? "")) ?? [];

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (goalId) heading.current?.focus();
  }, [goalId, plan?.id]);

  function start(goal: StudyPlan, activityId?: string) {
    void action.run({ kind: "study.start", goalId: goal.id, activityId }).then(openSession);
  }

  async function retryResearch(goal: StudyPlan) {
    const result = await action.run({ kind: "study.research", goalId: goal.id, expectedRevision: goal.revision });
    if (result) setRequestedResearch(result);
    reload();
  }

  async function stopResearch(goal: StudyPlan, turnId: string) {
    if (await action.stop(goal.id, turnId)) setStoppedTurn(turnId);
    reload();
  }

  async function reschedule(goal: StudyPlan, activityId: string, date: string) {
    if (awaitingReschedule) return;
    const result = await action.run({ kind: "study.reschedule", goalId: goal.id, expectedRevision: goal.revision,
      activityId, date }, () => setRescheduleRefresh({ plan: latestPlan.current?.id === goal.id ? latestPlan.current : goal }));
    if (result) setRescheduleRefresh({ plan: goal, savedRevision: result.revision });
    reload();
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
            <button className="btn btn--secondary btn--small" onClick={() => setSharing(sharing === "import" ? null : "import")}>Import bundle</button>
            <a className="btn btn--secondary btn--small" href="#/study/new" onClick={() => setSharing(null)}>New goal</a>
          </div>
        </header>
        <div className="study-body">
          {error && <p className="form-error" role="alert">{error} <button className="link-btn" onClick={reload}>Retry</button></p>}
          {showActionError && <p className="form-error" role="alert">{action.failure?.message}</p>}
          {awaitingReschedule && rescheduleRefresh?.savedRevision !== undefined &&
            <p className="meta" role="status">Date saved. Waiting for the updated plan.</p>}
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
          {creatingGoal && (
            <StudyForm busy={action.busy} submitting={action.pending === "study.create"} error={createError} onEdit={action.clearError} onSave={(target) => {
              const from = location.hash;
              void action.run({ kind: "study.create", target }).then((result) => {
                if (result && mounted.current && location.hash === from) navigate(`/study/${encodeURIComponent(result.goalId)}`);
              });
            }} onCancel={creating && library.active ? () => navigate("/study") : undefined} />
          )}
          {plan && !creating && sharing !== "import" && <>
            <div className="study-heading">
              <div>
                <h1 ref={heading} tabIndex={-1}>{plan.title}</h1>
                <p className="meta">Target {dateLabel(plan.deadline)} · {plan.timezone}{plan.sharedSchedule === "fixed" && " · Fixed calendar"}{!active && " · Archived"}</p>
              </div>
              <div className="study-actions">
                {ready && <button className="btn btn--secondary btn--small" onClick={() => setSharing(sharing === "export" ? null : "export")}>Export bundle</button>}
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
            {ready && sharing === "export" && <ExportStudy key={plan.id} plan={plan} close={() => setSharing(null)} />}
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
            {(!ready || !plan.sharedSchedule) && <section className={ready ? "study-research-ready" : "study-panel study-pad study-research"}>
              {!ready && <h2>{working || startingResearch ? "Researching your goal" : active ? "Research needs another try" : "Archived goal"}</h2>}
              <p role="status">{ready ? "Your study plan is ready." : stoppingResearch ? "Stopping this research attempt…"
                : startingResearch ? "Starting research…" : working ? "The tutor is researching your goal and preparing a sourced plan." : null}</p>
              {!ready && (working || startingResearch ? <>
                <p className="meta">You can leave this page and return to the saved goal while research continues.</p>
                {plan.researchTurnId && <p className="meta">If you stop this attempt, learnt discards later results. The provider may continue running.</p>}
              </> : <p role={active ? "alert" : undefined}>
                {active ? plan.researchError || "The tutor finished without saving a plan. Open the research conversation for details or try again."
                  : "This goal was archived before its plan was ready."}
              </p>)}
              {!ready && <div className="study-actions">
                {active && !working && !startingResearch && <button className="btn btn--primary" disabled={action.busy}
                  onClick={() => void retryResearch(plan)}>Retry research</button>}
                {active && !working && !startingResearch && (recovery === "sign_in" || recovery === "choose_model" || recovery === "install") &&
                  <a className="study-link" href="#/settings/models">Open tutor settings</a>}
                {plan.researchTurnId && <button className="btn btn--secondary" disabled={action.busy || stoppingResearch}
                  onClick={() => void stopResearch(plan, plan.researchTurnId!)}>Stop research</button>}
                <a className="study-link" href={lessonHref(plan.id)}>Open research conversation</a>
              </div>}
            </section>}
            {ready && <>
              <section className="study-panel study-overview">
                <div>
                  <h2>Research and sources</h2>
                  <Prose text={ready.summary} />
                  <ul className="study-sources">
                    {ready.sources.map((source, index) => <li key={index}>
                      <a className="study-link" href={source.url} target="_blank" rel="noreferrer">{source.title} ↗</a>
                      <span className="meta">{[STUDY_SOURCE_LABEL[source.kind], studySourceDates(source)].filter(Boolean).join(" · ")}</span>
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
                    {!!plan.reviewReservedMinutes && <div><dt>Reserved for reviews</dt><dd>{plan.reviewReservedMinutes} min</dd></div>}
                    <div><dt>Available for practice through {dateLabel(plan.deadline)}</dt><dd>{plan.availableMinutes} min</dd></div>
                  </dl>
                  <meter min={0} max={Math.max(1, remaining, plan.availableMinutes)} value={Math.min(remaining, plan.availableMinutes)}
                    aria-label="Planned minutes against available minutes" />
                  <p className="meta">{readiness?.missing.length ? `Still untested: ${readiness.missing.join(", ")}` : "Every target skill has been sampled"}</p>
                  </>}
                  <dl><div><dt>Active study (min:sec)</dt><dd>{studyDuration(plan.activeStudyMs)}</dd></div></dl>
                </div>
              </section>
              <div className="study-actions study-start">
                {plan.diagnosticLessonId
                  ? plan.diagnosticFinishedAt
                    ? <><strong>Diagnostic finished</strong> <a className="btn btn--secondary" href={lessonHref(plan.diagnosticLessonId)}>Review diagnostic</a></>
                    : <a className="btn btn--primary" href={lessonHref(plan.diagnosticLessonId)}>Resume diagnostic</a>
                  : active && <button className="btn btn--primary" disabled={action.busy} onClick={() => start(plan)}>Start diagnostic</button>}
                {active && plan.items.some((item) => !item.completed) && <button className="btn btn--secondary" disabled={action.busy}
                  onClick={() => start(plan, (sessions.find((item) => !item.completed) ?? overflow[0] ?? sharedItems.find((item) => !item.completed))?.id)}>Practice now</button>}
                <a className="btn btn--secondary" href={`#/assessments?goal=${encodeURIComponent(plan.id)}`}>Create assessment</a>
                {!plan.sharedSchedule && <a className="study-link" href={lessonHref(plan.id)}>Research conversation</a>}
              </div>
              {!!overflow.length && <section className="study-panel study-overflow" aria-label="Beyond capacity">
                <div className="study-overflow__header">
                  <div><h2>Beyond capacity</h2><p>These sessions need {overflow.reduce((sum, item) => sum + item.minutes, 0)} min and have no slot before the deadline.</p></div>
                  {active && <button className="btn btn--secondary btn--small" onClick={() => setEditing(plan)}>Change deadline or study time</button>}
                </div>
                {overflow.map((item) => <div className="study-row" key={item.id}>
                  <div>
                    <strong><Prose compact text={item.title} /></strong>
                    <div className="meta">{item.minutes} min{plan.milestoneIds?.includes(item.id) && " · Milestone"}</div>
                    <StudyPrerequisites item={item} titles={activityTitles} />
                    <StudyCitations item={item} sources={ready.sources} />
                    <ConceptEvidenceLink conceptId={item.conceptId} />
                    <ActivityDuration key={plan.id} plan={plan} item={item} action={action} reload={reload} />
                  </div>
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
                    <StudyAttemptLink submission={item.evidence} />
                    {!!item.subsequentHelp?.length && <div className="study-skill__help">
                      <strong>Help used on later work</strong>
                      <ul>
                        {item.subsequentHelp.map((submission) => <li key={submission.attemptId}>
                          <span>{submission.assistance.map((kind) => HELP_LABELS[kind]).join(" · ")}</span>
                          <StudyAttemptLink submission={submission} label="View later submission" />
                        </li>)}
                      </ul>
                    </div>}
                  </div>)}
                </section>
                <section className="study-panel">
                  <h2 className="study-panel__heading">Scheduled sessions</h2>
                  {!sessions.length && !sharedItems.length && <p className="study-pad meta">Add study time or move the deadline to make room.</p>}
                  {sessions.map((item) => <div className="study-row" key={item.id}>
                    <div>
                      <div className="meta">{itemDate(item, plan.today)} · {item.minutes} min{plan.milestoneIds?.includes(item.id) && " · Milestone"}</div>
                      <strong><Prose compact text={item.title} /></strong>
                      <StudyPrerequisites item={item} titles={activityTitles} />
                      <div className="study-item-description"><Prose text={item.description} /></div>
                      <StudyCitations item={item} sources={ready.sources} />
                      <ConceptEvidenceLink conceptId={item.conceptId} />
                      {active && item.suggestedDate !== undefined && <MissedSession
                        key={JSON.stringify([plan.id, item.date, item.suggestedDate])}
                        date={item.suggestedDate} fixed={plan.sharedSchedule === "fixed"} busy={action.busy || awaitingReschedule}
                        accept={(date) => { void reschedule(plan, item.id, date); }} />}
                      <ActivityDuration key={plan.id} plan={plan} item={item} action={action} reload={reload} />
                    </div>
                    <StartPractice item={item} busy={action.busy} archived={!active} start={() => start(plan, item.id)} />
                  </div>)}
                  {sharedItems.map((item) => <div className="study-row" key={item.id}>
                    <div>
                      <div className="meta">Shared with {item.sharedWith!.goalTitle} · {item.sharedWith!.date
                        ? dateLabel(item.sharedWith!.date) : "Beyond capacity"}{plan.milestoneIds?.includes(item.id) && " · Milestone"}</div>
                      <strong><Prose compact text={item.title} /></strong>
                      <StudyCitations item={item} sources={ready.sources} />
                      <ConceptEvidenceLink conceptId={item.conceptId} />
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
