import { Prose } from "./markdown/Prose";
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  ASSESSMENT_FORMATS, ASSESSMENT_OUTCOMES, Intents, SKILL_STATUS_TEXT, assessmentReview, errorText,
  type AssessmentAction, type AssessmentAnswer, type AssessmentAttempt, type AssessmentCommand, type AssessmentFormat,
  type AssessmentItem, type AssessmentLibrary, type AssessmentNote, type AssessmentOutcome,
  type AssessmentResponse, type AssessmentResult, type AssessmentRun, type AssessmentVersion, type Point, type StudyGoalSummary,
} from '@learnt/protocol';
import { Diagram } from './QuestionBankView';
import type { HostConnection } from './host';
import { colors } from './theme';
import { GlossaryEntries } from './Glossary';
import { EquationEditor } from './math/EquationTools';
import { filterBank, type AssessmentDraft, type AuthoredQuestion, type QuestionBank } from '@learnt/protocol';

type WithoutId<T> = T extends unknown ? Omit<T, 'commandId'> : never;
type Act = (action: AssessmentAction) => Promise<boolean>;
type DraftReceipt = { revision: number; answer?: AssessmentAnswer };
type OpenLesson = (id: string, messageId?: string) => void;
export type AssessmentTarget = { runId: string; index: number; attemptId?: string };

const questionnaireFormats = Object.keys(ASSESSMENT_FORMATS) as AssessmentFormat[];

export function AssessmentView({ conn, target, onOpenLesson }: {
  conn: HostConnection; target: AssessmentTarget | null; onOpenLesson: OpenLesson;
}) {
  const [runId, setRunId] = useState(target?.runId ?? null);
  const [selected, setSelected] = useState(target?.index ?? 0);
  const [citedAttempt, setCitedAttempt] = useState(target?.attemptId ?? null);
  const [library, setLibrary] = useState<AssessmentLibrary | null>(null);
  const [run, setRun] = useState<AssessmentRun | null>(null);
  const [preview, setPreview] = useState<AssessmentVersion | null>(null);
  const [editor, setEditor] = useState<AssessmentVersion | null | undefined>(undefined);
  const [libraryRefresh, setLibraryRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const intents = useRef(new Intents());
  const lock = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const citedView = useRef<View>(null);
  function scrollToSubmission() {
    const content = scrollContent.current;
    if (content != null) citedView.current?.measureLayout(content, (_x, y) => scroll.current?.scrollTo({ y, animated: false }));
  }
  const accept = (next: AssessmentRun) => setRun((previous) =>
    !previous || next.id !== previous.id || next.revision >= previous.revision ? next : previous);

  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        if (runId) {
          const next = await conn.api.assessmentRun(runId);
          if (!closed) accept(next);
        } else {
          const next = await conn.api.assessments();
          if (!closed) setLibrary(next);
        }
        if (!closed) setLoadError(null);
      } catch (err) {
        if (!closed) setLoadError(errorText(err));
      } finally {
        if (!closed) timer = setTimeout(load, runId ? 1500 : 5000);
      }
    }
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [conn, runId, libraryRefresh]);

  async function send(command: WithoutId<AssessmentCommand>) {
    let result: AssessmentResult | undefined;
    await intents.current.once(JSON.stringify(command), async (commandId) => {
      result = await conn.api.assessmentCommand({ ...command, commandId });
    });
    return result!;
  }

  async function execute(work: (send: (command: WithoutId<AssessmentCommand>) => Promise<AssessmentResult>) => Promise<void>) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await work(send);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function openEditor(original: AssessmentVersion | null) {
    setError(null);
    setPreview(null);
    setEditor(original);
  }

  function closeEditor(refresh: boolean) {
    setError(null);
    setEditor(undefined);
    if (refresh) {
      setLibrary(null);
      setLibraryRefresh((previous) => previous + 1);
    }
  }

  if (editor !== undefined) return <ScrollView contentContainerStyle={styles.page}>
    <QuestionnaireComposer conn={conn} original={editor} busy={busy} saveError={error}
      onCancel={() => closeEditor(editor !== null)}
      onSave={(questionnaire) => execute(async (send) => {
        await send({ kind: 'save', ...(editor ? { id: editor.id, expectedVersion: editor.version } : {}), questionnaire });
        closeEditor(true);
      })} />
  </ScrollView>;

  async function refresh(id: string) {
    const next = await conn.api.assessmentRun(id).catch(() => null);
    if (next) setRun((previous) => previous?.id === id && next.revision >= previous.revision ? next : previous);
  }

  async function writeDraft(answer: AssessmentAnswer, expectedRevision: number) {
    if (!run) throw new Error('Open a round before saving a draft.');
    try {
      const result = await send({ kind: 'act', id: run.id, expectedRevision, action: { kind: 'draft', answer } });
      if (result?.kind !== 'run') throw new Error('The draft save was not acknowledged.');
      setRun((previous) => previous?.id === run.id && previous.revision === expectedRevision ? {
        ...previous, revision: result.revision,
        responses: previous.responses.map((response, index) => index === run.index ? { ...response, draft: answer } : response),
      } : previous);
      return result.revision;
    } catch (err) {
      void refresh(run.id);
      throw err;
    }
  }

  async function act(action: AssessmentAction, draft?: AssessmentAnswer, pending?: DraftReceipt | Promise<DraftReceipt>) {
    if (!run) return false;
    return execute(async (send) => {
      const receipt = await pending;
      let expectedRevision = Math.max(run.revision, receipt?.revision ?? 0);
      const saved = receipt?.revision === expectedRevision ? receipt.answer : undefined;
      try {
        if (action.kind === 'draft') {
          if (action.answer !== saved) await writeDraft(action.answer, expectedRevision);
        } else {
          if (draft !== undefined && draft !== saved) expectedRevision = await writeDraft(draft, expectedRevision);
          await send({ kind: 'act', id: run.id, expectedRevision, action });
        }
      } finally {
        await refresh(run.id);
      }
    });
  };
  function open(id: string | null) {
    setRun(null); setRunId(id); setSelected(0); setCitedAttempt(null); setError(null);
  }
  const current = run?.questionnaire.items[run.index];
  const response = run?.responses[run.index];

  return <ScrollView ref={scroll}><View ref={scrollContent} collapsable={false} style={styles.page}>
    {(error || loadError) && <Text accessibilityRole="alert" style={styles.error}>{error ?? loadError}</Text>}
    {runId ? <>
      <Button label="Back to assessments" disabled={busy} onPress={() => open(null)} />
      {run ? <>
        <Text accessibilityRole="header" style={styles.title}>{run.title}</Text>
        <Prose style={styles.body} text={run.questionnaire.objective} />
        <Text style={styles.meta}>{ASSESSMENT_FORMATS[run.questionnaire.format].label} · Version {run.version}</Text>
        <Text style={styles.meta}>{run.completed} completed · {run.skipped} skipped · {run.remaining} remaining</Text>
        {run.state === 'paused' ? <View style={styles.card}>
          <Text style={styles.heading}>Round paused at question {run.index + 1}</Text>
          <Button label="Resume round" primary disabled={busy} onPress={() => act({ kind: 'resume' })} />
        </View> : run.state === 'finished' ? <Debrief run={run} selected={selected} select={(index, attemptId) => {
          setSelected(index); setCitedAttempt(attemptId ?? null);
          if (attemptId && attemptId === citedAttempt) scrollToSubmission();
        }} citedAttempt={citedAttempt} citedView={citedView} scrollToSubmission={scrollToSubmission}
          act={act} busy={busy} onOpenLesson={onOpenLesson} imageSource={conn.imageSource} /> : current && response && <Pending
          key={`${run.id}/${run.index}/${response.state}/${response.attempts.length}`} item={current} response={response} index={run.index}
          last={run.index === run.responses.length - 1} pair={run.questionnaire.format === 'pair'} busy={busy}
          revision={run.revision} perform={act} writeDraft={writeDraft}
          onOpenLesson={onOpenLesson} imageSource={conn.imageSource} />}
      </> : <Text style={styles.meta}>Opening round…</Text>}
    </> : <>
      <Text accessibilityRole="header" style={styles.title}>Assessments</Text>
      <View style={styles.card}>
        <Text style={styles.heading}>Questionnaires</Text>
        <Button label="New questionnaire" primary disabled={busy} onPress={() => openEditor(null)} />
        {library?.questionnaires.map((questionnaire) => <View key={questionnaire.id} style={styles.item}>
          <Text style={styles.body}>{questionnaire.title}</Text>
          <Text style={styles.meta}>Version {questionnaire.version} · {questionnaire.items.length} questions</Text>
          <Button label={preview?.id === questionnaire.id ? 'Close preview' : 'Preview'} onPress={() => setPreview(preview?.id === questionnaire.id ? null : questionnaire)} />
          <Button label="New version" accessibilityLabel={`New version of ${questionnaire.title}`} disabled={busy}
            onPress={() => openEditor(questionnaire)} />
        </View>)}
        {preview && <View style={styles.item}>
          <Text style={styles.heading}>{preview.title}</Text>
          <Prose style={styles.body} text={preview.objective} />
          <Text style={styles.meta}>{ASSESSMENT_FORMATS[preview.format].label}</Text>
          <Text style={styles.meta}>{ASSESSMENT_FORMATS[preview.format].rules}</Text>
          {preview.items.map((item, i) => <PreviewQuestion key={i} item={item} number={i + 1} format={preview.format}
            imageSource={conn.imageSource} />)}
          <Button label="Start round" primary disabled={busy || !preview.items.length} onPress={() => {
            void execute(async (send) => {
              const result = await send({ kind: 'start', id: preview.id, version: preview.version });
              open(result.id);
            });
          }} />
        </View>}
      </View>
      <View style={styles.card}>
        <Text style={styles.heading}>Rounds</Text>
        {library?.runs.map((entry) => <View key={entry.id} style={styles.item}>
          <Text style={styles.body}>{entry.title}</Text>
          <Text style={styles.meta}>Version {entry.version} · {entry.completed} completed · {entry.skipped} skipped · {entry.remaining} remaining</Text>
          <Button label={entry.state === 'finished' ? 'Open debrief' : entry.state === 'paused' ? 'Open paused round' : 'Open round'}
            onPress={() => open(entry.id)} />
        </View>)}
      </View>
    </>}
  </View></ScrollView>;
}

function PreviewQuestion({ item, number, format, imageSource }: {
  item: AssessmentItem; number: number; format: AssessmentFormat; imageSource: HostConnection['imageSource'];
}) {
  const [width, setWidth] = useState(0);
  const timing = format === 'pair' ? 'during the question or in the debrief' : 'in the debrief';
  return <View style={styles.item} testID={`assessment-preview-question-${number}`}
    onLayout={item.diagram ? (event) => setWidth(event.nativeEvent.layout.width) : undefined}>
    <View><Text style={styles.body}>{number}.</Text><Prose style={styles.body} text={item.prompt} /></View>
    <EvaluationCriteria item={item} />
    {item.options?.map((option, index) => <Prose key={index} style={styles.body} text={option} />)}
    {item.diagram && <>
      <Text style={styles.meta}>Canvas revision {item.diagram.sequence}</Text>
      {width > 0 && <Diagram objects={item.diagram.objects} attempt={null} width={Math.min(640, width)}
        imageSource={imageSource} accessibilityLabel="Frozen assessment diagram" />}
    </>}
    <View style={styles.actions}>
      <Text style={styles.meta}>{item.hintCount ? `${item.hintCount} ${item.hintCount === 1 ? 'hint' : 'hints'} ${timing}` : 'No hints'}</Text>
      <Text style={styles.meta}>{item.canReveal ? `Solution reveal ${timing}` : 'No solution to reveal'}</Text>
    </View>
  </View>;
}

function Button({ label, onPress, disabled, primary, accessibilityLabel }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; accessibilityLabel?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} disabled={disabled} onPress={onPress}
    style={[styles.button, primary && styles.primary, disabled && styles.disabled]}>
    <Text style={primary ? styles.primaryText : styles.body}>{label}</Text>
  </Pressable>;
}

const MAX_QUESTIONNAIRE_ITEMS = 40;
const MAX_CHOICES = 12;
type ComposerQuestion = Extract<AuthoredQuestion, { kind: 'text' | 'code' | 'single' | 'multiple' }>;
type ComposerEntry = {
  id: number;
  prompt: string;
  item: Extract<AuthoredQuestion, { kind: 'bank' | 'keep' }> | ComposerQuestion;
  cardId?: string;
  publicCriteria?: string;
  options?: string[];
};

function QuestionnaireComposer({ conn, original, busy, saveError, onSave, onCancel }: {
  conn: HostConnection; original: AssessmentVersion | null; busy: boolean; saveError: string | null;
  onSave: (questionnaire: AssessmentDraft) => void; onCancel: () => void;
}) {
  const [title, setTitle] = useState(original?.title ?? '');
  const [objective, setObjective] = useState(original?.objective ?? '');
  const [format, setFormat] = useState<AssessmentFormat>(original?.format ?? 'independent');
  const [goalId, setGoalId] = useState(original?.goalId ?? null);
  const [goals, setGoals] = useState<StudyGoalSummary[] | null>(null);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [goalRefresh, setGoalRefresh] = useState(0);
  const [bank, setBank] = useState<QuestionBank | null>(null);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankRefresh, setBankRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ComposerEntry[]>(() => original?.items.map((question, index) => ({
    id: index, prompt: question.prompt, item: { kind: 'keep', index },
    cardId: question.source?.cardId, publicCriteria: question.publicCriteria, options: question.options,
  })) ?? []);
  const [authoring, setAuthoring] = useState<ComposerQuestion['kind'] | null>(null);
  const nextEntryId = useRef(original?.items.length ?? 0);

  useEffect(() => {
    if (original) return;
    let closed = false;
    void conn.api.studyLibrary().then(({ goals }) => {
      if (!closed) setGoals(goals.filter((goal) => !goal.archivedAt));
    }, (err) => {
      if (!closed) setGoalError(errorText(err));
    });
    return () => { closed = true; };
  }, [conn, original, goalRefresh]);

  useEffect(() => {
    let closed = false;
    void conn.api.bank().then((next) => { if (!closed) setBank(next); }, (err) => {
      if (!closed) setBankError(errorText(err));
    });
    return () => { closed = true; };
  }, [conn, bankRefresh]);

  function move(index: number, offset: number) {
    setSelected((previous) => {
      const next = [...previous];
      const target = index + offset;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  function add(item: Extract<AuthoredQuestion, { kind: 'bank' }> | ComposerQuestion, prompt: string) {
    const entry: ComposerEntry = { id: nextEntryId.current++, prompt, item,
      cardId: item.kind === 'bank' ? item.cardId : undefined,
      publicCriteria: item.kind === 'text' || item.kind === 'code' ? item.publicCriteria : undefined,
      options: item.kind === 'single' || item.kind === 'multiple' ? item.options : undefined };
    setSelected((previous) => previous.length >= MAX_QUESTIONNAIRE_ITEMS ||
      (entry.cardId && previous.some(({ cardId }) => cardId === entry.cardId))
      ? previous : [...previous, entry]);
  }

  const available = filterBank(bank?.cards ?? [], query).filter(({ card }) =>
    !selected.some(({ cardId }) => cardId === card.id));
  const atLimit = selected.length >= MAX_QUESTIONNAIRE_ITEMS;

  return <>
    <Text accessibilityRole="header" style={styles.title}>{original ? `New version of ${original.title}` : 'New questionnaire'}</Text>
    <View style={styles.card}>
      <Text style={styles.heading}>Title</Text>
      <TextInput style={styles.input} accessibilityLabel="Title" maxLength={160} editable={!busy} value={title} onChangeText={setTitle} />
      <Text style={styles.heading}>Objective</Text>
      <TextInput style={styles.input} accessibilityLabel="Objective" maxLength={8000} editable={!busy} value={objective} onChangeText={setObjective} multiline />
      <Text style={styles.heading}>Format</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Questionnaire format" style={styles.actions}>
        {questionnaireFormats.map((choice) => {
          const checked = format === choice;
          const label = ASSESSMENT_FORMATS[choice].label;
          return <Pressable key={choice} accessibilityRole="radio" accessibilityLabel={label}
            accessibilityState={{ checked, disabled: busy }} disabled={busy} onPress={() => setFormat(choice)}
            style={[styles.button, checked && styles.checked, busy && styles.disabled]}>
            <Text style={styles.body}>{checked ? `✓ ${label}` : label}</Text>
          </Pressable>;
        })}
      </View>
      <Text style={styles.meta}>{ASSESSMENT_FORMATS[format].rules}</Text>
      {!original && <>
        <Text style={styles.heading}>Study goal</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Study goal" style={styles.actions}>
          {[{ id: null, title: 'No study goal' }, ...(goals ?? [])].map(({ id, title: label }) => {
            const checked = goalId === id;
            return <Pressable key={id ?? ''} accessibilityRole="radio" accessibilityLabel={label}
              accessibilityState={{ checked, disabled: busy }} disabled={busy} onPress={() => setGoalId(id)}
              style={[styles.button, checked && styles.checked, busy && styles.disabled]}>
              <Text style={styles.body}>{checked ? `✓ ${label}` : label}</Text>
            </Pressable>;
          })}
        </View>
        {goalError ? <>
          <Text accessibilityRole="alert" style={styles.error}>{goalError}</Text>
          <Button label="Retry loading goals" disabled={busy} onPress={() => { setGoalError(null); setGoalRefresh((value) => value + 1); }} />
        </> : goals === null && <Text style={styles.meta}>Loading study goals…</Text>}
      </>}
      {original && <Text style={styles.meta}>Based on version {original.version}</Text>}
    </View>
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Question order</Text>
      {selected.map(({ id, prompt, publicCriteria, options, item }, index) => <View key={id} style={styles.item}>
        <Text style={styles.meta}>Question {index + 1}</Text>
        <Prose style={styles.body} text={prompt} />
        <EvaluationCriteria item={{ publicCriteria }} />
        {options?.map((option, choice) => <Prose key={choice} style={styles.body}
          text={(item.kind === 'single' || item.kind === 'multiple') && item.key.includes(choice) ? `${option} (correct)` : option} />)}
        <View style={styles.actions}>
          <Button label="Move up" accessibilityLabel={`Move question ${index + 1} up`} disabled={busy || index === 0} onPress={() => move(index, -1)} />
          <Button label="Move down" accessibilityLabel={`Move question ${index + 1} down`} disabled={busy || index === selected.length - 1} onPress={() => move(index, 1)} />
          <Button label="Remove" accessibilityLabel={`Remove question ${index + 1}`} disabled={busy}
            onPress={() => setSelected((previous) => previous.filter((entry) => entry.id !== id))} />
        </View>
      </View>)}
      {atLimit && <Text style={styles.meta}>This questionnaire has reached the 40-question limit.</Text>}
      {authoring ? <QuestionComposer kind={authoring} onAdd={(question) => {
        add(question, question.prompt);
        setAuthoring(null);
      }} onCancel={() => setAuthoring(null)} /> : <View style={styles.actions}>
        <Button label="Write an open-response question" disabled={busy || atLimit} onPress={() => setAuthoring('text')} />
        <Button label="Write a single-choice question" disabled={busy || atLimit} onPress={() => setAuthoring('single')} />
        <Button label="Write a multiple-choice question" disabled={busy || atLimit} onPress={() => setAuthoring('multiple')} />
        <Button label="Write a code question" disabled={busy || atLimit} onPress={() => setAuthoring('code')} />
      </View>}
      {saveError && <Text accessibilityRole="alert" style={styles.error}>{saveError}</Text>}
      <View style={styles.actions}>
        <Button label={busy ? 'Saving…' : original ? 'Save new version' : 'Save questionnaire'} primary
          disabled={busy || !!authoring || !title.trim() || !objective.trim()} onPress={() => onSave({
          title: title.trim(), objective: objective.trim(), format, goalId,
          items: selected.map(({ item }) => item),
        })} />
        <Button label="Cancel" disabled={busy} onPress={onCancel} />
      </View>
    </View>
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Question Bank</Text>
      {bankError ? <>
        <Text accessibilityRole="alert" style={styles.error}>{bankError}</Text>
        <Button label="Retry loading cards" onPress={() => { setBankError(null); setBankRefresh((refresh) => refresh + 1); }} />
      </> : !bank ? <Text style={styles.meta}>Loading saved cards…</Text>
        : !bank.cards.length ? <Text style={styles.meta}>Save a card to the Question Bank to add it here.</Text> : <>
          <TextInput style={styles.input} accessibilityLabel="Search saved cards" placeholder="Search saved cards" value={query} onChangeText={setQuery} />
          {!available.length && <Text style={styles.meta}>No matching cards to add.</Text>}
          {available.map(({ card, question, lessonTitle }) => <View key={card.id} style={styles.item}>
            <Prose style={styles.body} text={question.prompt} />
            <Text style={styles.meta}>{lessonTitle} · {question.skill.label}</Text>
            <Button label="Add card" accessibilityLabel={`Add card: ${question.prompt}`} disabled={busy || !!authoring || atLimit}
              onPress={() => add({ kind: 'bank', cardId: card.id }, question.prompt)} />
          </View>)}
        </>}
    </View>
  </>;
}

function QuestionComposer({ kind, onAdd, onCancel }: {
  kind: ComposerQuestion['kind']; onAdd: (item: ComposerQuestion) => void; onCancel: () => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [skill, setSkill] = useState('');
  const [publicCriteria, setPublicCriteria] = useState('');
  const [rubric, setRubric] = useState('');
  const [choices, setChoices] = useState([
    { id: 0, text: '', correct: false }, { id: 1, text: '', correct: false },
  ]);
  const nextChoiceId = useRef(2);
  const single = kind === 'single';
  const choiceQuestion = single || kind === 'multiple';
  const skillName = skill.trim();
  const options = choices.map((choice) => choice.text.trim());
  const key = choices.flatMap((choice, index) => choice.correct ? [index] : []);
  const validChoices = options.every(Boolean) && new Set(options).size === options.length
    && (single ? key.length === 1 : key.length > 0);
  function addQuestion() {
    const common = { prompt: prompt.trim(), skill: { id: skillName, label: skillName } };
    onAdd(choiceQuestion ? { ...common, kind, options, key } : {
      ...common, kind, rubric: rubric.trim(),
      ...(publicCriteria.trim() ? { publicCriteria: publicCriteria.trim() } : {}),
    });
  }
  return <View style={styles.item}>
    <Text accessibilityRole="header" style={styles.heading}>{{
      text: 'Open-response question', single: 'Single-choice question',
      multiple: 'Multiple-choice question', code: 'Multiline code question',
    }[kind]}</Text>
    <Text style={styles.heading}>Prompt</Text>
    <TextInput style={styles.input} accessibilityLabel="Prompt" maxLength={8000} value={prompt} onChangeText={setPrompt} multiline />
    <Text style={styles.heading}>Skill</Text>
    <TextInput style={styles.input} accessibilityLabel="Skill" maxLength={160} value={skill} onChangeText={setSkill} />
    {choiceQuestion ? <>
      <Text style={styles.heading}>Choices</Text>
      <Text style={styles.meta}>{single
        ? 'Enter 2–12 distinct choices and mark one correct choice. The answer key is private.'
        : 'Enter 2–12 distinct choices and mark each correct choice. The answer key is private.'}</Text>
      {choices.map(({ id, text, correct }, index) => <View key={id} style={styles.item}>
        <Text style={styles.heading}>{`Choice ${index + 1}`}</Text>
        <TextInput style={styles.input} accessibilityLabel={`Choice ${index + 1}`} maxLength={160} value={text}
          onChangeText={(value) => setChoices((previous) => previous.map((choice) => choice.id === id ? { ...choice, text: value } : choice))} />
        <View style={styles.actions}>
          <Pressable accessibilityRole={single ? 'radio' : 'checkbox'} accessibilityLabel={`Choice ${index + 1} is correct`}
            accessibilityState={{ checked: correct }} style={[styles.button, correct && styles.checked]}
            onPress={() => setChoices((previous) => previous.map((choice) => single
              ? { ...choice, correct: choice.id === id }
              : choice.id === id ? { ...choice, correct: !choice.correct } : choice))}>
            <Text style={styles.body}>{correct ? '✓ Correct' : 'Mark correct'}</Text>
          </Pressable>
          {choices.length > 2 && <Button label="Remove choice" accessibilityLabel={`Remove choice ${index + 1}`}
            onPress={() => setChoices((previous) => previous.filter((choice) => choice.id !== id))} />}
        </View>
      </View>)}
      <Button label="Add choice" disabled={choices.length >= MAX_CHOICES} onPress={() => {
        const id = nextChoiceId.current++;
        setChoices((previous) => [...previous, { id, text: '', correct: false }]);
      }} />
    </> : <>
      <Text style={styles.heading}>Public evaluation criteria (optional)</Text>
      <Text style={styles.meta}>Shown in the preview and during the round.</Text>
      <TextInput style={styles.input} accessibilityLabel="Public evaluation criteria (optional)" maxLength={8000}
        value={publicCriteria} onChangeText={setPublicCriteria} multiline />
      <Text style={styles.heading}>Private rubric</Text>
      <Text style={styles.meta}>Shown in the debrief after the round.</Text>
      <TextInput style={styles.input} accessibilityLabel="Private rubric" maxLength={8000} value={rubric} onChangeText={setRubric} multiline />
    </>}
    <View style={styles.actions}>
      <Button label="Add question" primary disabled={!prompt.trim() || !skillName || !(choiceQuestion ? validChoices : rubric.trim())}
        onPress={addQuestion} />
      <Button label="Cancel question" onPress={onCancel} />
    </View>
  </View>;
}

function marks(answer: AssessmentAnswer): Point[] { return Array.isArray(answer) ? answer as Point[] : []; }

function DiagramAnswer({ item, answer, change, imageSource }: {
  item: AssessmentItem; answer: AssessmentAnswer; change?: (next: AssessmentAnswer) => void;
  imageSource: HostConnection['imageSource'];
}) {
  const [width, setWidth] = useState(1);
  const [x, setX] = useState('');
  const [y, setY] = useState('');
  const points = marks(answer);
  const add = (point: Point) => { if (points.length < 32) change?.([...points, point]); };
  return <View style={styles.item} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    {change && <Text style={styles.meta}>Mark each shared intersection. Submit with zero marks if there are none.</Text>}
    <Diagram objects={item.diagram!.objects} attempt={null} width={Math.min(640, width)} points={points} onMark={change ? add : undefined}
      imageSource={imageSource} />
    {change && <View style={styles.actions}>
      <Text style={styles.meta}>{points.length} marks</Text>
      <Button label="Undo mark" disabled={!points.length} onPress={() => change(points.slice(0, -1))} />
      <TextInput style={styles.coord} accessibilityLabel="X coordinate" placeholder="X" value={x} onChangeText={setX} />
      <TextInput style={styles.coord} accessibilityLabel="Y coordinate" placeholder="Y" value={y} onChangeText={setY} />
      <Button label="Add mark" disabled={!x.trim() || !y.trim() || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))}
        onPress={() => { add({ x: Number(x), y: Number(y) }); setX(''); setY(''); }} />
    </View>}
  </View>;
}

function Attempt({ item, attempt, deferred, review, imageSource }: {
  item: AssessmentItem; attempt: AssessmentAttempt; deferred?: boolean; review?: ReturnType<typeof assessmentReview>;
  imageSource: HostConnection['imageSource'];
}) {
  return <View style={styles.item}>
    {item.diagram ? <DiagramAnswer item={item} answer={attempt.answer} imageSource={imageSource} />
      : item.options ? (attempt.answer as number[]).map((index) =>
        <Prose key={index} style={styles.body} text={item.options![index]!} />)
      : <Text selectable style={[styles.body, item.kind === 'code' && styles.code]}>{attempt.answer as string}</Text>}
    {review ? <View>
      <Text style={styles.heading}>{SKILL_STATUS_TEXT[review.outcome]}</Text>
      <Text style={styles.body}>{review.text}</Text>
    </View> : <Prose style={styles.meta} text={attempt.grade?.feedback ?? (deferred ? 'Answer recorded. Feedback is held for the debrief.' : 'Open response recorded for review.')} />}
    {!!attempt.support.length && <Text style={styles.meta}>At submission · {attempt.support.map(({ kind }) => kind).join(', ')}</Text>}
  </View>;
}

function EvaluationCriteria({ item }: { item: Pick<AssessmentItem, 'publicCriteria'> }) {
  if (!item.publicCriteria) return null;
  return <View style={styles.item}>
    <Text style={styles.heading}>Evaluation criteria</Text>
    <Prose style={styles.body} text={item.publicCriteria} />
  </View>;
}

const ANSWER_LIMIT = 8000;

function NumericAnswer({ label, answer, busy, onChange, source, setSource }: {
  label: string; answer: string; busy: boolean; onChange: (answer: string) => void;
  source: string | null; setSource: (source: string | null) => void;
}) {
  return <>
    <TextInput style={styles.input} maxLength={ANSWER_LIMIT} accessibilityLabel={label}
      value={answer} editable={!busy && source === null} onChangeText={onChange} />
    {source === null
      ? <Button label="Equation editor" disabled={busy} onPress={() => setSource(answer)} />
      : <EquationEditor latex={source} display={false} numericAnswer limit={ANSWER_LIMIT}
        disabled={busy || source !== answer} onCancel={() => setSource(null)} onSave={(equation) => {
          onChange(equation);
          setSource(null);
        }} />}
  </>;
}

function Pending({ item, response, index, last, pair, busy, revision, perform, writeDraft, onOpenLesson, imageSource }: {
  item: AssessmentItem; response: AssessmentResponse; index: number; last: boolean; pair: boolean; busy: boolean;
  revision: number; perform: (action: AssessmentAction, draft?: AssessmentAnswer, pending?: DraftReceipt | Promise<DraftReceipt>) => Promise<boolean>;
  writeDraft: (answer: AssessmentAnswer, expectedRevision: number) => Promise<number>; onOpenLesson: OpenLesson;
  imageSource: HostConnection['imageSource'];
}) {
  const [local, setLocal] = useState<{ answer: AssessmentAnswer }>();
  const [draftError, setDraftError] = useState<string | null>(null);
  const queued = useRef<typeof local>(undefined);
  const writing = useRef<Promise<DraftReceipt> | undefined>(undefined);
  const acknowledged = useRef<DraftReceipt | undefined>(undefined);
  const [support, setSupport] = useState('');
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(false);
  const [finish, setFinish] = useState(false);
  const [equationSource, setEquationSource] = useState<string | null>(null);
  const answer = local?.answer ?? response.draft ?? (item.options || item.diagram ? [] : '');
  const answerLabel = item.unit ? `Answer in ${item.unit}` : 'Your answer';
  const submission = response.state === 'submitted' ? response.attempts.at(-1) : undefined;
  const roundActionsDisabled = busy || equationSource !== null;

  function change(answer: AssessmentAnswer) {
    if (busy) return;
    const edit = { answer };
    setLocal(edit);
    setDraftError(null);
    queued.current = edit;
    writing.current ??= saveQueuedDrafts(Math.max(revision, acknowledged.current?.revision ?? 0));
  }

  async function saveQueuedDrafts(expectedRevision: number): Promise<DraftReceipt> {
    let saved: AssessmentAnswer | undefined;
    try {
      // Continue only from this edit chain's own acknowledgements. A newer
      // revision from polling may belong to another question or client.
      while (queued.current) {
        const edit = queued.current;
        queued.current = undefined;
        expectedRevision = await writeDraft(edit.answer, expectedRevision);
        saved = edit.answer;
        setLocal((current) => current === edit ? undefined : current);
      }
    } catch (err) {
      queued.current = undefined;
      saved = undefined;
      setDraftError(`Draft could not be saved. ${errorText(err)}`);
    } finally {
      acknowledged.current = { revision: expectedRevision, answer: saved };
      writing.current = undefined;
    }
    return acknowledged.current;
  }

  async function act(action: AssessmentAction, draft?: AssessmentAnswer) {
    const saved = await perform(action, draft, writing.current ?? acknowledged.current);
    if (saved && action.kind === 'draft') {
      setLocal((current) => current === local ? undefined : current);
      setDraftError(null);
    }
    return saved;
  }

  function ask(kind: 'clarification' | 'collaboration') {
    setAsking(true);
    void act({ kind, index, text: support }).then((saved) => {
      if (saved) setSupport('');
    }).finally(() => setAsking(false));
  }
  return <View style={styles.card}>
    <Text style={styles.meta}>Question {index + 1} · {item.skill.label}</Text>
    <Prose style={styles.heading} text={item.prompt} copy={Platform.OS === 'macos'} />
    <EvaluationCriteria item={item} />
    {submission ? <Attempt item={item} attempt={submission} deferred={!pair} imageSource={imageSource} /> : item.diagram
      ? <DiagramAnswer item={item} answer={answer} change={busy ? undefined : change} imageSource={imageSource} /> : item.options
        ? <View style={styles.item}>{item.options.map((option, i) => {
          const choices = answer as number[];
          const checked = choices.includes(i);
          return <Pressable key={i} accessibilityRole={item.kind === 'single' ? 'radio' : 'checkbox'}
            accessibilityLabel={option} accessibilityState={{ checked }}
            disabled={busy} onPress={() => change(item.kind === 'single' ? [i] : checked ? choices.filter((n) => n !== i) : [...choices, i])}
            style={[styles.button, checked && styles.checked]}><Prose style={styles.body} text={(checked ? '✓ ' : '') + option} /></Pressable>;
        })}</View>
        : item.kind === 'numeric' ? <NumericAnswer label={answerLabel} answer={answer as string} busy={busy} onChange={change}
          source={equationSource} setSource={setEquationSource} />
          : <TextInput multiline style={[styles.input, item.kind === 'code' && styles.code]}
            maxLength={ANSWER_LIMIT} accessibilityLabel={answerLabel} value={answer as string} editable={!busy} onChangeText={change} />}
    {draftError ? <Text accessibilityRole="alert" style={styles.error}>{draftError}</Text> : !submission && (local || response.draft !== null) &&
      <Text accessibilityLiveRegion="polite" style={styles.meta}>{local ? 'Saving draft…' : 'Draft saved'}</Text>}
    <View style={styles.actions}>
      {submission ? <>
        <Button label={last ? 'Finish and debrief' : 'Next question'} primary disabled={busy} onPress={() => act({ kind: 'advance' })} />
        <Button label="Revise answer" disabled={busy} onPress={() => act({ kind: 'revise' })} />
      </> : <>
        <Button label="Submit answer" primary disabled={roundActionsDisabled || (!item.diagram && !answer.length)} onPress={() => act({ kind: 'submit', answer })} />
        <Button label="Save draft" disabled={roundActionsDisabled || local === undefined}
          onPress={() => act({ kind: 'draft', answer })} />
        {!response.attempts.length && <Button label="Skip question" disabled={roundActionsDisabled} onPress={() => act({ kind: 'skip' })} />}
      </>}
      <Button label="Pause round" disabled={roundActionsDisabled} onPress={() => act({ kind: 'pause' }, local?.answer)} />
      <Button label={finish ? 'Cancel finish' : 'Finish early'} disabled={roundActionsDisabled} onPress={() => setFinish(!finish)} />
    </View>
    {finish && <Button label="Finish round and open debrief" disabled={roundActionsDisabled} onPress={() => act({ kind: 'finish' })} />}
    <Button label={open ? 'Hide interviewer' : 'Ask the interviewer'} onPress={() => setOpen(!open)} />
    {open && <View style={styles.item}>
      <Text style={styles.meta}>{ASSESSMENT_FORMATS[pair ? 'pair' : 'independent'].rules}</Text>
      <Support response={response} />
      <TextInput style={styles.input} maxLength={8000} editable={!asking} accessibilityLabel="Question for the interviewer"
        placeholder={pair ? 'Ask about the requirements or share your approach' : 'Ask about the requirements'}
        value={support} onChangeText={setSupport} multiline />
      {asking && <Text accessibilityLiveRegion="polite" style={styles.meta}>Waiting for the interviewer…</Text>}
      <View style={styles.actions}>
        <Button label="Ask for clarification" disabled={busy || !support.trim()} onPress={() => ask('clarification')} />
        {pair && <>
          <Button label="Ask to collaborate" disabled={busy || !support.trim()} onPress={() => ask('collaboration')} />
          <Button label="Show hint" disabled={busy || response.support.filter(({ kind }) => kind === 'hint').length >= item.hintCount} onPress={() => act({ kind: 'hint', index })} />
          {item.canReveal && <Button label="Reveal solution" disabled={busy || response.support.some(({ kind }) => kind === 'reveal')}
            onPress={() => act({ kind: 'reveal', index })} />}
        </>}
      </View>
    </View>}
    <AssessmentGlossary response={response} onOpenLesson={onOpenLesson} />
    <Notes response={response} index={index} busy={busy} act={act} />
  </View>;
}

const supportLabel = { clarification: 'Requirements clarification', collaboration: 'Collaboration', hint: 'Hint',
  reveal: 'Revealed solution', feedback: 'Earlier feedback' };

function Support({ response }: { response: AssessmentResponse }) {
  return <>{response.support.map(({ kind, text, reply }, index) => <View key={index} style={styles.item}>
    <Text style={styles.heading}>{supportLabel[kind]}</Text><Prose style={styles.body} text={text} />
    {reply && <View><Text style={styles.heading}>Interviewer</Text><Prose style={styles.body} text={reply} /></View>}
  </View>)}</>;
}

function Notes({ response, index, busy, act, debrief = false, reviewOutcomes = false }: {
  response: AssessmentResponse; index: number; busy: boolean; act: Act; debrief?: boolean; reviewOutcomes?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AssessmentNote['kind']>('note');
  const vocabulary = kind === 'vocabulary';
  const [term, setTerm] = useState('');
  const [text, setText] = useState('');
  const [example, setExample] = useState('');
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<AssessmentOutcome | null>(null);
  function selectSubmission(id: string | null) {
    setAttemptId(id);
    setOutcome(null);
  }
  return <View style={styles.item}>
    <Button label={open ? 'Hide notes and vocabulary' : `Notes and vocabulary (${response.notes.length})`} onPress={() => setOpen(!open)} />
    {open && <>
      {response.notes.map(({ id, note, attemptId: related }) => <View key={id} style={styles.item}>
        <Text style={styles.heading}>{note.kind === 'vocabulary' ? note.term : note.kind === 'feedback' ? 'Review feedback' : 'Note'}</Text>
        <Text style={styles.body}>{note.text}</Text>
        {note.kind === 'feedback' && note.outcome && <Text style={styles.meta}>{SKILL_STATUS_TEXT[note.outcome]}</Text>}
        {note.kind === 'vocabulary' && <Text style={styles.meta}>Example · {note.example}</Text>}
        {related && <Text style={styles.meta}>Submission {response.attempts.findIndex(({ id: submission }) => submission === related) + 1}</Text>}
      </View>)}
      <View style={styles.actions}>
        <Button label={kind === 'note' ? '✓ Freeform note' : 'Freeform note'} onPress={() => setKind('note')} />
        <Button label={vocabulary ? '✓ Explained term' : 'Explained term'} onPress={() => setKind('vocabulary')} />
        {debrief && !!response.attempts.length && <Button label={kind === 'feedback' ? '✓ Review feedback' : 'Review feedback'} onPress={() => setKind('feedback')} />}
      </View>
      {!!response.attempts.length && <View style={styles.actions}>
        <Button label={attemptId === null ? '✓ Question exchange' : 'Question exchange'} onPress={() => selectSubmission(null)} />
        {response.attempts.map(({ id }, i) => <Button key={id} label={`${attemptId === id ? '✓ ' : ''}Submission ${i + 1}`} onPress={() => selectSubmission(id)} />)}
      </View>}
      {kind === 'feedback' && reviewOutcomes && attemptId && <View style={styles.actions}>
        <Text style={styles.meta}>Review outcome</Text>
        <Button label={outcome === null ? '✓ Feedback only' : 'Feedback only'} onPress={() => setOutcome(null)} />
        {ASSESSMENT_OUTCOMES.map((status) => <Button key={status}
          label={`${outcome === status ? '✓ ' : ''}${SKILL_STATUS_TEXT[status]}`} onPress={() => setOutcome(status)} />)}
      </View>}
      {vocabulary && <TextInput style={styles.input} accessibilityLabel="Term" placeholder="Term" value={term} maxLength={160} onChangeText={setTerm} />}
      <TextInput style={styles.input} accessibilityLabel={vocabulary ? 'Definition' : kind === 'feedback' ? 'Feedback' : 'Note'}
        placeholder={vocabulary ? 'Definition' : kind === 'feedback' ? 'Feedback' : 'Note'}
        value={text} maxLength={8000} onChangeText={setText} multiline />
      {vocabulary && <TextInput style={styles.input} accessibilityLabel="Example" placeholder="Example" value={example} maxLength={8000} onChangeText={setExample} />}
      <Button label={vocabulary ? 'Save term' : `Save ${kind}`} disabled={busy || !text.trim() ||
        (vocabulary && (!term.trim() || !example.trim())) || (kind === 'feedback' && !attemptId)}
        onPress={() => {
          const note = kind === 'vocabulary' ? { kind, term, text, example }
            : kind === 'feedback' && reviewOutcomes && outcome ? { kind, text, outcome } : { kind, text };
          void act({ kind: 'note', index, attemptId, note })
            .then((saved) => { if (saved) { setTerm(''); setText(''); setExample(''); setOutcome(null); } });
        }} />
    </>}
  </View>;
}

function AssessmentGlossary({ response, onOpenLesson }: { response: AssessmentResponse; onOpenLesson: OpenLesson }) {
  return response.glossary && <View style={styles.item}>
    <Text style={styles.heading}>Source glossary</Text>
    <GlossaryEntries exchanges={[response.glossary]} onSource={onOpenLesson} />
  </View>;
}

function Debrief({ run, selected, select, citedAttempt, citedView, scrollToSubmission, act, busy, onOpenLesson, imageSource }: {
  run: AssessmentRun; selected: number; select: (index: number, attemptId?: string | null) => void;
  citedAttempt: string | null; citedView: React.RefObject<View | null>; scrollToSubmission: () => void;
  act: Act; busy: boolean; onOpenLesson: OpenLesson; imageSource: HostConnection['imageSource'];
}) {
  const item = run.questionnaire.items[selected]!;
  const response = run.responses[selected]!;
  return <>
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.heading}>Debrief</Text>
      {run.readiness && <>
        <Text style={styles.heading}>{run.readiness.judgment}</Text>
        <Text style={styles.meta}>{run.readiness.remainingMinutes} min planned · {run.readiness.availableMinutes} min available</Text>
        <Text style={styles.meta}>{run.readiness.missing.length ? `Still untested: ${run.readiness.missing.join(', ')}` : 'No target skills marked untested.'}</Text>
      </>}
      {run.skills.map(({ skill, status, index, attemptId }) => <Button key={skill.id} label={`${skill.label} · ${SKILL_STATUS_TEXT[status]}`} onPress={() => select(index, attemptId)} />)}
    </View>
    <View style={styles.card}>
      <View style={styles.actions}>
        <Button label="Previous question" disabled={selected === 0} onPress={() => select(selected - 1)} />
        <Text style={styles.meta}>Question {selected + 1} of {run.responses.length}</Text>
        <Button label="Next question" disabled={selected === run.responses.length - 1} onPress={() => select(selected + 1)} />
      </View>
      <Prose style={styles.heading} text={item.prompt} copy={Platform.OS === 'macos'} />
      {response.attempts.map((attempt, i) => <View key={`${attempt.id}/${attempt.id === citedAttempt}`} style={styles.item}
        collapsable={attempt.id !== citedAttempt} ref={attempt.id === citedAttempt ? citedView : undefined}
        onLayout={attempt.id === citedAttempt ? scrollToSubmission : undefined}>
        <Text style={styles.heading}>Submission {i + 1}{attempt.revisionOf ? ' · Revision' : ''}</Text>
        <Attempt item={item} attempt={attempt} review={assessmentReview(response.notes, attempt.id)} imageSource={imageSource} />
      </View>)}
      {!response.attempts.length && <Text style={styles.meta}>{response.state === 'skipped' ? 'Skipped' : 'Unsubmitted'}</Text>}
      {response.rubric && <View style={styles.item}><Text style={styles.heading}>Evaluation criteria</Text><Prose style={styles.body} text={response.rubric} /></View>}
      <Support response={response} />
      {response.support.filter(({ kind }) => kind === 'hint').length < item.hintCount &&
        <Button label="Show hint" disabled={busy} onPress={() => act({ kind: 'hint', index: selected })} />}
      {item.canReveal && !response.support.some(({ kind }) => kind === 'reveal') &&
        <Button label="Reveal solution" disabled={busy} onPress={() => act({ kind: 'reveal', index: selected })} />}
      {item.source && <Button label="Open source lesson" onPress={() => onOpenLesson(item.source!.lessonId)} />}
      <AssessmentGlossary response={response} onOpenLesson={onOpenLesson} />
      <Notes key={selected} response={response} index={selected} act={act} busy={busy} debrief reviewOutcomes={item.kind === 'text' || item.kind === 'code'} />
    </View>
  </>;
}

const styles = StyleSheet.create({
  page: { padding: 24, gap: 12 },
  card: { backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.border, padding: 14, borderRadius: 8, gap: 9 },
  item: { gap: 7, borderTopWidth: 1, borderColor: colors.hairline, paddingTop: 8 },
  title: { fontSize: 24, fontWeight: '600', color: colors.text },
  heading: { fontSize: 15, fontWeight: '600', color: colors.text },
  meta: { fontSize: 12, color: colors.secondary },
  body: { fontSize: 13, color: colors.text },
  error: { fontSize: 13, color: colors.errorText },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  button: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  checked: { backgroundColor: colors.active },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontWeight: '600', fontSize: 13 },
  disabled: { opacity: 0.5 },
  input: { color: colors.text, borderWidth: 1, borderColor: colors.border, padding: 7, borderRadius: 6, fontSize: 13 },
  coord: { color: colors.text, width: 56, borderWidth: 1, borderColor: colors.border, padding: 5, borderRadius: 6 },
  code: { fontFamily: 'Menlo', minHeight: 85 },
});
