import { Prose } from "../markdown/Prose.tsx";
import { useId, useState } from "react";
import {
  COACHING_SWITCHES, DELETE_FOCUS_MESSAGE, groupStudyTime, lessonDeletionImpact, intervalText, PACE_LABEL, parseIntervalText, settingLabel, STUDY_NUMBERS,
  studyDuration, studyMinutesInput, studyTargetLabel, TEACHING_CHOICES, TOPIC_PACES, type LearningItem, type LearningSettings, type LessonDeletionPreview, type ObservationView,
  type SettingsEdit, type StudyTimeEntry, type TopicLearning, type TopicPace,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { Attribution, Card, EditField, Row } from "./fields.tsx";
import type { SaveSetting } from "./useSettings.ts";

type Props = { data?: LearningSettings; save: SaveSetting; sequence: number };
type Run = (edit: SettingsEdit, sequence?: number) => void;
const button = "btn btn--secondary btn--small";
const heading = (topic: string) => topic === "gps" ? "GPS" : settingLabel(topic);
const lessonHref = (id: string, query = "") => `#/lessons/${encodeURIComponent(id)}${query}`;

function Evidence({ view }: { view: ObservationView }) {
  return <details className="learning-evidence">
    <summary>View evidence · {view.lessonTitle}</summary>
    <ul>{view.evidence.map(({ ref, summary, lessonId, message, attempt, evidence }) => {
      const target = attempt ? `?attempt=${encodeURIComponent(attempt.id)}` :
        message || evidence?.messageId ? `?message=${encodeURIComponent(message?.id ?? evidence!.messageId!)}` : "";
      return <li key={ref.id}><a href={lessonHref(lessonId, target)}><Prose compact text={summary} /></a></li>;
    })}</ul>
    {view.exchanges.map(({ turnId, learner, tutor }) => <blockquote key={turnId}>
      {learner && <p><a href={lessonHref(learner.lessonId, `?message=${encodeURIComponent(learner.id)}`)}>You</a> · {learner.text}</p>}
      {tutor && <div><a href={lessonHref(tutor.lessonId, `?message=${encodeURIComponent(tutor.id)}`)}>Tutor</a><Prose text={tutor.text} /></div>}
    </blockquote>)}
    {!!view.history.length && <div>Earlier interpretations{view.history.map((item, index) => <Prose key={index} text={item.interpretation} />)}</div>}
  </details>;
}

function Topic({ item, run, save, sequence }: { item: TopicLearning; run: Run; save: SaveSetting; sequence: number }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [paceEditor, setPaceEditor] = useState(false);
  return <div className="learning-topic">
    <div className={`setting-row ${item.setBy === "tutor" ? "learning-tutor" : ""}`}>
      <div className="setting-info">
        <div className="setting-label"><strong>{heading(item.topic)} pace</strong><Attribution scope="Topic" by={item.setBy} /></div>
        <p className="setting-description">{item.pace ? PACE_LABEL[item.pace] : "Unknown"}</p>
        {item.paceEvidence && <Evidence view={item.paceEvidence} />}
      </div>
      <div className="learning-actions">
        {paceEditor ? <select aria-label={`${heading(item.topic)} pace`} value={item.pace ?? ""} onChange={(e) => {
          run({ kind: "learning.pace", topic: item.topic, pace: e.target.value as TopicPace });
          setPaceEditor(false);
        }}>
          <option value="" disabled>Choose pace</option>
          {TOPIC_PACES.map((pace) => <option key={pace} value={pace}>{PACE_LABEL[pace]}</option>)}
        </select> : <button type="button" className={button} onClick={() => setPaceEditor(true)}>Edit pace</button>}
        {item.pace && <button type="button" className={button} onClick={() => run({
          kind: "learning.pace_revert", topic: item.topic, evidenceId: item.setBy === "tutor" ? item.paceEvidence?.current.id ?? null : null,
        })}>Revert pace</button>}
        {(item.pace || item.observations.length > 0) && <button type="button" className={button} onClick={() =>
          run({ kind: "learning.topic_reset", topic: item.topic })}>Reset topic</button>}
      </div>
    </div>
    {item.observations.map((view) => {
      const note = view.current;
      return <div key={note.id} className={`setting-row learning-note ${note.kind === "observation" && !view.settingsEdited ? "learning-tutor" : ""}`}>
        <div className="setting-info">
          <div className="setting-label"><strong>{note.skill.label}</strong><Attribution scope="Topic" by={view.settingsEdited || note.kind === "correction" ? "learner" : "tutor"} /></div>
          {editing === note.id ? <EditField label={`Observation for ${note.skill.label}`} value={note.interpretation} sequence={sequence} multiline
            commit={async (interpretation, base) => { await save({ kind: "learning.observation_edit", id: note.id, interpretation }, base); setEditing(null); }} /> :
            <div className="setting-description"><Prose text={note.interpretation} /></div>}
          <Evidence view={view} />
        </div>
        <div className="learning-actions">
          <button type="button" className={button} onClick={() => setEditing(editing === note.id ? null : note.id)}>{editing === note.id ? "Close" : "Edit observation"}</button>
          <button type="button" className={button} onClick={() => run({ kind: "learning.observation_revert", id: note.id })}>Revert observation</button>
        </div>
      </div>;
    })}
  </div>;
}

function LifecycleRow({ item, kind, save, deleteLesson }: {
  item: LearningItem; kind: "lesson" | "focus"; save: SaveSetting;
  deleteLesson(id: string, confirmation: string): Promise<unknown>;
}) {
  const [preview, setPreview] = useState<LessonDeletionPreview | null>(null);
  const [confirmFocus, setConfirmFocus] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const lesson = kind === "lesson";
  const title = lesson ? item.title : heading(item.title);
  const run = async (action: () => Promise<unknown>) => {
    setError("");
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update Learning settings."); }
  };
  const startDelete = async () => {
    setLoading(true);
    await run(async () => setPreview(await api.lessonDeletionPreview(item.id)));
    setLoading(false);
  };
  return <div className="learning-topic" role="group" aria-label={title}>
    <div className="setting-row">
      <div><strong>{title}</strong><div className="setting-description">{item.archived ? "Archived" : "Active"} {kind}</div></div>
      <div className="learning-actions">
        {lesson && <a className={button} href={lessonHref(item.id)} aria-label={`Open ${title}`}>Open</a>}
        <button type="button" className={button} disabled={loading || !!preview || confirmFocus} onClick={() => void run(() => save(
          lesson ? { kind: "learning.lesson_archive", id: item.id, archived: !item.archived }
            : { kind: "learning.focus_archive", topic: item.id, archived: !item.archived },
        ))}>{item.archived ? "Restore" : "Archive"}</button>
        {!preview && !confirmFocus && <button type="button" className={button} disabled={loading} onClick={() => {
          if (lesson) void startDelete();
          else { setError(""); setConfirmFocus(true); }
        }}>{loading ? "Checking lesson…" : "Delete"}</button>}
      </div>
    </div>
    {(preview || confirmFocus) && <div className="setting-row">
      <p className="setting-description">{preview ? preview.blocked ?? lessonDeletionImpact(preview) : DELETE_FOCUS_MESSAGE}</p>
      <div className="learning-actions">
        {!preview?.blocked && <button type="button" className={button} onClick={() => void run(async () => {
          if (preview) {
            try { await deleteLesson(item.id, preview.confirmation); }
            finally { setPreview(null); }
          } else {
            await save({ kind: "learning.focus_delete", topic: item.id });
            setConfirmFocus(false);
          }
        })}>{lesson ? "Delete lesson permanently" : "Delete focus"}</button>}
        <button type="button" className={button} onClick={() => { setPreview(null); setConfirmFocus(false); }}>Cancel</button>
      </div>
    </div>}
    {error && <p className="setting-error" role="alert">{error}</p>}
  </div>;
}

export function Learning({ data, save, sequence, deleteLesson }: Props & {
  deleteLesson(id: string, confirmation: string): Promise<unknown>;
}) {
  const [error, setError] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const run: Run = (edit) => { setError(""); void save(edit).catch((failure: Error) => setError(failure.message)); };
  if (!data) return <p className="settings-empty">Learning settings are unavailable on this host.</p>;
  return <>
    {error && <p role="alert" className="setting-error">{error}</p>}
    <Card title="Per-topic pace & tutor observations">
      {!data.topics.length && <p className="settings-empty">Topics appear after you start a lesson with an exercise.</p>}
      {data.topics.map((item) => <Topic key={item.topic} item={item} run={run} save={save} sequence={sequence} />)}
    </Card>
    <div className="learning-grid">
      <Card title="Coaching & Watch along">
        {(Object.keys(COACHING_SWITCHES) as (keyof typeof COACHING_SWITCHES)[]).map((key) => <Row key={key} label={COACHING_SWITCHES[key]} by={data.preferenceSetBy[key]}>
          <button type="button" className="setting-switch" role="switch" aria-label={COACHING_SWITCHES[key]} aria-checked={data.preferences[key]}
            onClick={() => run({ kind: "learning.preference", key, value: !data.preferences[key] })}><span /></button>
        </Row>)}
        <TeachingChoice name="tutorEdits" data={data} run={run} />
      </Card>
      <Card title="General preferences">
        <TeachingChoice name="explanation" data={data} run={run} />
        <TeachingChoice name="examples" data={data} run={run} />
        <TeachingChoice name="strategy" data={data} run={run} />
      </Card>
    </div>
    <Card title="Study goals">
      {!data.goals.length && <p className="settings-empty">No study goals yet. <a href="#/study/new">Create a goal</a></p>}
      {data.goals.map((goal) => <div className="setting-row" key={goal.id}>
        <div><strong>{goal.title}</strong><div className="setting-description">{goal.archived ? "Archived goal" : "Active goal"}</div></div>
        <div className="learning-actions">
          <a className={button} href={`#/study/${encodeURIComponent(goal.id)}`}>Open</a>
          <button type="button" className={button} onClick={() => run({ kind: "learning.goal_archive", id: goal.id, revision: goal.revision, archived: !goal.archived })}>{goal.archived ? "Restore" : "Archive"}</button>
          {deleteId === goal.id ? <>
            <span className="setting-description">Remove this goal from planning? Its lessons and attempts stay in the library.</span>
            <button type="button" className={button} onClick={() => { run({ kind: "learning.goal_delete", id: goal.id, revision: goal.revision }); setDeleteId(null); }}>Delete goal</button>
            <button type="button" className={button} onClick={() => setDeleteId(null)}>Cancel</button>
          </> : <button type="button" className={button} onClick={() => setDeleteId(goal.id)}>Delete</button>}
        </div>
      </div>)}
    </Card>
    {data.focuses && <Card title="Topic focuses">
      {!data.focuses.length && <p className="settings-empty">No topic focuses yet.</p>}
      {data.focuses.map((item) => <LifecycleRow key={item.id} item={item} kind="focus" save={save} deleteLesson={deleteLesson} />)}
    </Card>}
    <Card title="Lessons">
      {data.lessons?.length === 0 && <p className="settings-empty">No lessons yet.</p>}
      {data.lessons?.map((item) => <LifecycleRow key={item.id} item={item} kind="lesson" save={save} deleteLesson={deleteLesson} />)}
      {!data.lessons && data.time.filter((entry) => !entry.goalId).map((entry) => <div className="setting-row" key={entry.lessonId}>
        <div><strong>{entry.title}</strong><div className="setting-description">{entry.topics.length ? entry.topics.map(heading).join(", ") : "Lesson"}</div></div>
        <a className={button} href={lessonHref(entry.lessonId)}>Open</a>
      </div>)}
    </Card>
  </>;
}

function TeachingChoice({ name, data, run }: { name: keyof typeof TEACHING_CHOICES; data: LearningSettings; run: Run }) {
  const { title, choices } = TEACHING_CHOICES[name];
  return <Row label={title} by={data.preferenceSetBy[name]}>
    <select aria-label={title} value={data.preferences[name]} onChange={(e) =>
      run({ kind: "learning.preference", key: name, value: e.target.value } as SettingsEdit)}>
      {choices.map((choice) => <option key={choice} value={choice}>{settingLabel(choice)}</option>)}
    </select>
  </Row>;
}

function MinutesEditor({ entry, correctTime }: { entry: StudyTimeEntry; correctTime(id: string, revision: number, minutes: number): Promise<unknown> }) {
  const [draft, setDraft] = useState(String(Math.floor(entry.activeMs / 60_000)));
  const [revision, setRevision] = useState(entry.revision);
  const [error, setError] = useState("");
  const id = useId();
  function save() {
    setError("");
    Promise.resolve().then(() => correctTime(entry.lessonId, revision, studyMinutesInput(draft))).then(() => setRevision(revision + 1),
      (failure: Error) => { setRevision(entry.revision); setError(failure.message); });
  }
  return <div className="learning-minutes">
    <label htmlFor={id}>Recorded minutes for {entry.title}</label>
    <div className="setting-inline">
      <input id={id} type="number" min={0} max={1_000_000} value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
      <button className={button} type="button" onClick={save}>Save correction</button>
    </div>
    {entry.revision !== revision && <button className={button} type="button" onClick={() => {
      setRevision(entry.revision); setDraft(String(Math.floor(entry.activeMs / 60_000))); setError("");
    }}>Load current total</button>}
    {error && <small className="setting-error" role="alert">{error}</small>}
  </div>;
}

export function StudyTimeSettings({ data, save, sequence, correctTime }: Props & { correctTime(id: string, revision: number, minutes: number): Promise<unknown> }) {
  const [group, setGroup] = useState<"goal" | "topic" | "day">("goal");
  const [lesson, setLesson] = useState("");
  const [error, setError] = useState("");
  if (!data) return <p className="settings-empty">Study-time settings are unavailable on this host.</p>;
  const entry = data.time.find(({ lessonId }) => lessonId === lesson);
  const setBoolean = (key: "tracking" | "reminders") => {
    setError("");
    void save({ kind: "learning.preference", key, value: !data.preferences[key] }).catch((failure: Error) => setError(failure.message));
  };
  return <>
    {error && <p role="alert" className="setting-error">{error}</p>}
    {!data.preferences.tracking && <div className="settings-missing">
      <h2>Time tracking is off</h2><button className={button} type="button" onClick={() => setBoolean("tracking")}>Turn on</button>
    </div>}
    <div className="learning-grid">
      <Card title="Tracking, targets & intervals">
        <Row label="Time tracking" by={data.preferenceSetBy.tracking}>
          <button type="button" className="setting-switch" role="switch" aria-label="Time tracking" aria-checked={data.preferences.tracking}
            onClick={() => setBoolean("tracking")}><span /></button>
        </Row>
        {(Object.keys(STUDY_NUMBERS) as (keyof typeof STUDY_NUMBERS)[]).map((key) => {
          const field = STUDY_NUMBERS[key];
          return <Row key={key} label={field.title} by={data.preferenceSetBy[key]}>
            <EditField label={field.title} type="number" min={field.min} max={field.max} value={String(data.preferences[key])} sequence={sequence}
              commit={(text, base) => save({ kind: "learning.preference", key, value: text.trim() === "" ? null : Number(text) }, base)} />
          </Row>;
        })}
        <Row label="Study reminders" by={data.preferenceSetBy.reminders}>
          <button type="button" className="setting-switch" role="switch" aria-label="Study reminders" aria-checked={data.preferences.reminders}
            onClick={() => setBoolean("reminders")}><span /></button>
        </Row>
        {data.goals.filter((goal) => !goal.archived).map((goal) => <Row key={goal.id} label={`Review intervals · ${goal.title}`} scope="Goal"
          description="For example, 1 day, 2 weeks, 1 month.">
          <EditField label={`Review intervals for ${goal.title}`} value={intervalText(goal.intervals)} sequence={sequence}
            commit={async (text, base) => save({ kind: "learning.review_intervals", id: goal.id, revision: goal.revision, intervals: parseIntervalText(text) }, base)} />
        </Row>)}
      </Card>
      <Card title="Recorded study time" actions={<select aria-label="Group totals by" value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
        <option value="goal">By goal</option><option value="topic">By topic</option><option value="day">By day</option>
      </select>}>
        <div className="learning-totals"><strong>{studyDuration(data.time.reduce((ms, item) => ms + item.activeMs, 0))}</strong><span>Total recorded · minutes:seconds</span>
          {studyTargetLabel(data.targetProgress.daily, "Daily") && <span>{studyTargetLabel(data.targetProgress.daily, "Daily")}</span>}
          {studyTargetLabel(data.targetProgress.weekly, "Weekly") && <span>{studyTargetLabel(data.targetProgress.weekly, "Weekly")}</span>}
        </div>
        {groupStudyTime(data.time.filter((item) => item.activeMs > 0), group, data.goals).map(([label, ms]) =>
          <div className="setting-row" key={label}><span>{label}</span><strong>{studyDuration(ms)}</strong></div>)}
        <div className="learning-minutes">
          <label htmlFor="learning-lesson">Lesson to correct</label>
          <select id="learning-lesson" value={lesson} onChange={(e) => setLesson(e.target.value)}>
            <option value="">Choose a lesson</option>{data.time.map((item) => <option key={item.lessonId} value={item.lessonId}>{item.title}</option>)}
          </select>
        </div>
        {entry && <MinutesEditor key={entry.lessonId} entry={entry} correctTime={correctTime} />}
      </Card>
    </div>
  </>;
}
