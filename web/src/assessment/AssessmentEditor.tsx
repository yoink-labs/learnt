import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useState } from "react";
import {
  ASSESSMENT_FORMATS, QUESTION_KIND_LABEL, type AssessmentDraft, type AssessmentFormat, type AssessmentItem,
  type AssessmentVersion, type AuthoredQuestion, type BankEntry, type StudyGoalSummary, type StudyItem,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { FrozenDiagram } from "../bank/FrozenDiagram.tsx";

const kinds = [
  ["single", "Single choice"], ["multiple", "Multiple choice"], ["text", "Open reasoning"], ["code", "Code"],
] as const;

type Entry = { item: AuthoredQuestion; question?: AssessmentItem };

export function AssessmentEditor({ original, cards, goals, initialGoal, busy, onSave, onCancel }: {
  original: AssessmentVersion | null;
  cards: BankEntry[];
  goals: StudyGoalSummary[];
  initialGoal: string | null;
  busy: boolean;
  onSave: (draft: AssessmentDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(original?.title ?? "");
  const [objective, setObjective] = useState(original?.objective ?? "");
  const [format, setFormat] = useState<AssessmentFormat>(original?.format ?? "independent");
  const [goalId, setGoalId] = useState(original?.goalId ?? initialGoal ?? "");
  const [targetSkills, setTargetSkills] = useState<StudyItem[]>([]);
  useEffect(() => {
    let active = true;
    setTargetSkills([]);
    if (goalId) void api.studyPlan(goalId).then((plan) => { if (active) setTargetSkills(plan.items); }, () => {});
    return () => { active = false; };
  }, [goalId]);
  const [entries, setEntries] = useState<Entry[]>(() => original?.items.map((question, index) => ({ item: { kind: "keep", index }, question })) ?? []);
  const [cardId, setCardId] = useState("");
  const [authoring, setAuthoring] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const append = (entry: Entry) => setEntries((previous) => [...previous, entry]);
  function move(index: number, target: number) {
    setEntries((previous) => {
      const next = [...previous];
      const [entry] = next.splice(index, 1);
      next.splice(target, 0, entry!);
      return next;
    });
    setExpanded(null);
  }
  return (
    <section className="study-panel assessment-panel">
      <h2>{original ? `New version of ${original.title}` : "New questionnaire"}</h2>
      <form id="assessment-editor" className="assessment-form" onSubmit={(event) => {
        event.preventDefault();
        onSave({ title, objective, format, goalId: goalId || null, items: entries.map(({ item }) => item) });
      }}>
        <label>Title<input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Objective<textarea required maxLength={8000} value={objective} onChange={(event) => setObjective(event.target.value)} /></label>
        <div className="assessment-fields">
          <label>Format<select value={format} onChange={(event) => setFormat(event.target.value as AssessmentFormat)}>
            {Object.entries(ASSESSMENT_FORMATS).map(([value, data]) => <option key={value} value={value}>{data.label}</option>)}
          </select></label>
          <label>Study goal<select value={goalId} onChange={(event) => setGoalId(event.target.value)}>
            <option value="">No linked goal</option>
            {goals.filter((goal) => !goal.archivedAt || goal.id === goalId).map((goal) =>
              <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select></label>
        </div>
        <p className="meta">{ASSESSMENT_FORMATS[format].rules}</p>
      </form>
      <h3>Questions</h3>
      {!entries.length && <p className="meta">Add a saved card or write your own prompt. You can save an empty questionnaire.</p>}
      <ol className="assessment-order">
        {entries.map(({ item, question }, index) => (
          <li key={index}>
            <button className="assessment-prompt" type="button" aria-expanded={expanded === index} onClick={() => setExpanded(expanded === index ? null : index)}>
              <Prose compact text={question?.prompt ?? (item.kind === "bank" ? cards.find(({ card }) => card.id === item.cardId)?.question.prompt ?? "Saved card" : "prompt" in item ? item.prompt : "")} />
            </button>
            <div className="assessment-actions">
              <button type="button" className="btn btn--secondary btn--small" aria-label={`Move question ${index + 1} earlier`} disabled={index === 0} onClick={() => move(index, index - 1)}>↑</button>
              <button type="button" className="btn btn--secondary btn--small" aria-label={`Move question ${index + 1} later`} disabled={index === entries.length - 1} onClick={() => move(index, index + 1)}>↓</button>
              <button type="button" className="btn btn--secondary btn--small" aria-label={`Remove question ${index + 1}`} onClick={() => {
                setEntries((previous) => previous.filter((_, i) => i !== index));
                setExpanded(null);
              }}>Remove</button>
            </div>
            {expanded === index && <Preview entry={entries[index]!} cards={cards} />}
          </li>
        ))}
      </ol>
      <div className="assessment-actions">
        <select aria-label="Saved question" value={cardId} onChange={(event) => setCardId(event.target.value)}>
          <option value="">Choose from question bank</option>
          {cards.map(({ card, question }) => <option key={card.id} value={card.id}>{question.prompt}</option>)}
        </select>
        <button className="btn btn--secondary" disabled={!cardId || entries.length >= 40} onClick={() => {
          append({ item: { kind: "bank", cardId } });
          setExpanded(entries.length);
          setCardId("");
        }}>Add saved card</button>
        <button className="btn btn--secondary" disabled={authoring || entries.length >= 40} onClick={() => setAuthoring(true)}>Write a question</button>
      </div>
      {authoring && <AuthorQuestion targetSkills={targetSkills} onAdd={(item) => {
        append({ item });
        setExpanded(entries.length);
        setAuthoring(false);
      }} onCancel={() => setAuthoring(false)} />}
      <div className="assessment-actions">
        <button form="assessment-editor" className="btn btn--primary" disabled={busy || authoring}>Save questionnaire</button>
        <button className="btn btn--secondary" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

function Preview({ entry: { item, question }, cards }: { entry: Entry; cards: BankEntry[] }) {
  if (item.kind === "bank") {
    const saved = cards.find(({ card }) => card.id === item.cardId);
    if (!saved) return null;
    const kindLabels = { ...QUESTION_KIND_LABEL, numeric: "Number or fraction", diagram_selection: "Diagram selection" };
    return <div className="assessment-preview">
      <p>{saved.question.skill.label} · {kindLabels[saved.question.kind]} · Question revision {saved.question.version}</p>
      <a className="study-link" href={`#/bank/${encodeURIComponent(saved.card.id)}`} target="_blank" rel="noreferrer">Preview source card and correction ↗</a>
    </div>;
  }
  if (question) return <div className="assessment-preview">
    <p>{question.skill.label} · {question.kind}</p>
    {question.publicCriteria && <div><strong>Public evaluation criteria</strong><Prose text={question.publicCriteria} /></div>}
    {question.options && <ul>{question.options.map((option, index) => <li key={index}><Prose text={option} /></li>)}</ul>}
    {question.diagram && <><p>Canvas revision {question.diagram.sequence}</p>
      <FrozenDiagram objects={question.diagram.objects} attempt={null} label="Frozen assessment diagram" /></>}
  </div>;
  if (!("prompt" in item)) return null;
  return <div className="assessment-preview">
    <p>{item.skill.label} · {kinds.find(([kind]) => kind === item.kind)?.[1]}</p>
    {"options" in item && <ul>{item.options.map((option, i) => <li key={i}><Prose compact text={option} />{item.key.includes(i) ? " (correct)" : ""}</li>)}</ul>}
    {"rubric" in item && <>
      {item.publicCriteria && <div><strong>Public evaluation criteria</strong><Prose text={item.publicCriteria} /></div>}
      <div><strong>Private rubric</strong><Prose text={item.rubric} /></div>
    </>}
    {item.hint && <div><strong>Hint</strong><Prose text={item.hint} /></div>}
    {item.solution && <div><strong>Solution</strong><Prose text={item.solution} /></div>}
  </div>;
}

function AuthorQuestion({ targetSkills, onAdd, onCancel }: {
  targetSkills: StudyItem[];
  onAdd: (item: AuthoredQuestion) => void; onCancel: () => void;
}) {
  const [kind, setKind] = useState<typeof kinds[number][0]>("single");
  const [prompt, setPrompt] = useState("");
  const [skill, setSkill] = useState("");
  const [skillId, setSkillId] = useState("");
  const linked = targetSkills.find((item) => item.skillId === skillId);
  const [options, setOptions] = useState("");
  const [key, setKey] = useState<number[]>([]);
  const [publicCriteria, setPublicCriteria] = useState("");
  const [rubric, setRubric] = useState("");
  const [hint, setHint] = useState("");
  const [solution, setSolution] = useState("");
  const choices = options.split("\n").map((line) => line.trim()).filter(Boolean);
  const choice = kind === "single" || kind === "multiple";
  return <form className="assessment-form assessment-preview" onSubmit={(event) => {
    event.preventDefault();
    const common = { prompt, skill: { id: linked?.skillId ?? skill.trim(), label: linked?.title ?? skill.trim() }, ...(hint.trim() ? { hint } : {}), ...(solution.trim() ? { solution } : {}) };
    onAdd(choice ? { kind, ...common, options: choices, key } : {
      kind, ...common, rubric, ...(publicCriteria.trim() ? { publicCriteria } : {}),
    });
  }}>
    <div className="assessment-fields">
      <label>Answer format<select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setKey([]); }}>
        {kinds.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {!!targetSkills.length && <label>Study plan skill<select value={skillId} onChange={(event) => setSkillId(event.target.value)}>
        <option value="">Custom skill</option>
        {targetSkills.map((item) => <option key={item.id} value={item.skillId}>{item.title}</option>)}
      </select></label>}
      {!linked && <label>Skill<input required maxLength={160} value={skill} onChange={(event) => setSkill(event.target.value)} /></label>}
    </div>
    <label>Prompt<textarea required value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
    {choice ? <>
      <label>Choices, one per line<textarea required value={options} onChange={(event) => { setOptions(event.target.value); setKey([]); }} /></label>
      {!!choices.length && <fieldset><legend>Answer key</legend>{choices.map((option, index) => <label className="assessment-choice" key={index}>
        <input type={kind === "single" ? "radio" : "checkbox"} name="key" checked={key.includes(index)}
          onChange={() => setKey(kind === "single" ? [index] : key.includes(index) ? key.filter((i) => i !== index) : [...key, index])} />
        {option}
      </label>)}</fieldset>}
    </> : <>
      <label>Public evaluation criteria (optional)<textarea maxLength={8000} value={publicCriteria} onChange={(event) => setPublicCriteria(event.target.value)} /></label>
      <label>Private rubric<textarea required maxLength={8000} value={rubric} onChange={(event) => setRubric(event.target.value)} /></label>
    </>}
    <label>Hint (optional)<input value={hint} onChange={(event) => setHint(event.target.value)} /></label>
    <label>Solution (optional)<textarea value={solution} onChange={(event) => setSolution(event.target.value)} /></label>
    <div className="assessment-actions">
      <button className="btn btn--primary" disabled={choice && (choices.length < 2 || !key.length)}>Add question</button>
      <button type="button" className="btn btn--secondary" onClick={onCancel}>Cancel question</button>
    </div>
  </form>;
}
