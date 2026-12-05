import { Prose } from "../../markdown/Prose";
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  SKILL_STATUS_TEXT, STATUS_TEXT, tokenizeMath, type Attempt, type QuestionState,
} from '@learnt/protocol';
import { colors } from '../../theme';
import { EquationEditor, Key } from '../math/EquationEditor';
import { MathText, mathInputPreview } from '../math/MathText';
import { getJson, setJson } from '../store';
import type { LessonQuestionsController } from './useQuestions';

export function QuestionCard({ controller, draftScope, compact = false, marks = 0, onMark, onCheck, onAttempt, disabled }: {
  controller: LessonQuestionsController;
  draftScope: string;
  compact?: boolean;
  marks?: number;
  onMark: () => void;
  onCheck?: (question: QuestionState) => void;
  onAttempt: (attempt: Attempt) => void;
  disabled?: boolean;
}) {
  const state = controller.current;
  if (!state || (compact && state.question.kind !== 'diagram_selection')) return null;
  return <CardBody key={`${state.question.id}:${state.question.version}`} controller={controller} state={state}
    draftScope={draftScope} compact={compact} marks={marks} onMark={onMark} onCheck={onCheck}
    onAttempt={onAttempt} disabled={disabled} />;
}

function CardBody({ controller, state, draftScope, compact, marks, onMark, onCheck, onAttempt, disabled }: {
  controller: LessonQuestionsController;
  state: QuestionState;
  draftScope: string;
  compact: boolean;
  marks: number;
  onMark: () => void;
  onCheck?: (question: QuestionState) => void;
  onAttempt: (attempt: Attempt) => void;
  disabled?: boolean;
}) {
  const { store, view } = controller;
  const { question, status } = state;
  const key = `numeric-answer:${draftScope}:${question.id}:${question.version}`;
  const [answer, setAnswer] = useState('');
  const answerRef = useRef('');
  const edited = useRef(false);
  const [equation, setEquation] = useState(false);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [history, setHistory] = useState(false);
  const [writing, setWriting] = useState<'clarification' | 'thought' | null>(null);
  const attempts = state.attempts.filter((attempt) => attempt.questionVersion === question.version);
  const last = attempts.at(-1);
  const evidence = state.evidence.filter((item) => item.questionVersion === question.version);
  const hint = evidence.filter((item) => item.kind === 'hint').at(-1);
  const reveal = evidence.filter((item) => item.kind === 'reveal').at(-1);
  const skipped = evidence.some((item) => item.kind === 'skip');
  const busy = !!view.recording || !!view.submitting || !!disabled;
  const number = view.questions.findIndex((row) => row.question.id === question.id) + 1;
  const diagram = question.kind === 'diagram_selection';
  const otherQuestion = view.questions.some((row) => row.question.id !== question.id &&
    !row.attempts.some((a) => a.questionVersion === row.question.version && a.result.correct) &&
    !row.evidence.some((e) => e.questionVersion === row.question.version && e.kind === 'skip'));

  useEffect(() => {
    if (diagram) return;
    let live = true;
    void getJson<string>(key).then((value) => {
      if (live && !edited.current && value) {
        answerRef.current = value;
        setAnswer(value);
      }
    });
    return () => { live = false; };
  }, [diagram, key]);

  const change = (text: string) => {
    edited.current = true;
    answerRef.current = text;
    setAnswer(text);
    void setJson(key, text);
  };
  const checkTyped = async () => {
    const submitted = answer;
    store.select(question.id);
    const result = await store.submitTyped(question.id, question.version, submitted);
    if (result && answerRef.current === submitted) change('');
  };
  const preview = mathInputPreview(answer);
  const evidenceDraft = state.draft?.text ?? '';
  const equationSource = tokenizeMath(answer.trim());
  const initial = equationSource.length === 1 && equationSource[0]?.kind === 'math' ? equationSource[0].latex : answer;

  return (
    <View style={[styles.card, compact && styles.compact]} accessibilityLabel={compact ? 'Canvas question' : undefined} testID="question-card">
      <Text style={styles.heading} testID="question-title">
        {question.target ? 'Fresh exercise' : view.questions.length > 1 ? `Question ${number} of ${view.questions.length}` : 'Question'}
      </Text>
      {!compact && view.questions.length > 1 && (
        <ScrollView horizontal contentContainerStyle={styles.row}>
          {view.questions.map((row, i) => (
            <Pressable key={row.question.id} onPress={() => store.select(row.question.id)}
              accessibilityRole="button" accessibilityLabel={`Question ${i + 1}: ${row.question.skill.label}`}
              accessibilityState={{ selected: row.question.id === question.id }}
              style={[styles.step, row.question.id === question.id && styles.selected]}>
              <Text style={styles.detail}>{i + 1}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {!compact && <Text style={styles.detail}>{question.skill.label} · {SKILL_STATUS_TEXT[status.status]}</Text>}
      <Prose text={question.prompt} style={compact ? styles.detail : styles.prompt} numberOfLines={compact ? 3 : undefined} />
      {compact ? (
        <View style={styles.row}>
          <Text style={styles.detail}>{marks} candidate {marks === 1 ? 'mark' : 'marks'}</Text>
          <Key label="Check my answer" glyph={view.submitting ? 'Checking…' : 'Check my answer'} disabled={busy}
            onPress={() => onCheck?.(state)} />
          <Key label="Question details" glyph="Details" onPress={onMark} />
        </View>
      ) : diagram ? (
        <View style={styles.row}>
          <Key label="Mark on the canvas" onPress={onMark} />
          <Text style={styles.detail}>{marks} candidate {marks === 1 ? 'mark' : 'marks'}</Text>
        </View>
      ) : (
        <>
          <View style={styles.row}>
            <TextInput value={answer} editable={!busy} accessibilityLabel="Your answer" testID="typed-answer"
              placeholder="Your answer, e.g. 3/4" onChangeText={change} autoCapitalize="none"
              autoCorrect={false} keyboardType="numbers-and-punctuation" style={styles.answer} />
            {question.criteria.kind === 'numeric' && question.criteria.unit && <Text style={styles.detail}>{question.criteria.unit}</Text>}
            <Key label="Edit answer equation" glyph="Equation" disabled={busy} onPress={() => setEquation(true)} />
          </View>
          {preview !== answer && <MathText text={preview} style={styles.detail} />}
          <View style={styles.row}>
            <Key label="Check my answer" glyph={view.submitting ? 'Checking…' : 'Check my answer'}
              disabled={busy || !answer.trim()} onPress={() => void checkTyped()} />
          </View>
          {equation && <EquationEditor answer initial={initial} onCancel={() => setEquation(false)}
            onInsert={(value) => { change(value); setEquation(false); }} />}
        </>
      )}
      {!compact && (
        <>
          {hint && <View accessibilityLiveRegion="polite" style={styles.help} testID="hint-shown">
            <Text style={styles.heading}>Hint {hint.level} of {question.hintCount}</Text><Prose text={hint.text} style={styles.detail} />
          </View>}
          {reveal && <View accessibilityLiveRegion="polite" style={styles.help} testID="answer-shown">
            <Text style={styles.heading}>Answer</Text><Prose text={reveal.text} style={styles.detail} />
          </View>}
          {skipped && <Text style={styles.detail}>Skipped. You can return to this question.</Text>}
          <View style={styles.row}>
            <Key label="Hint" disabled={busy || !question.hintCount || (hint?.level ?? 0) >= question.hintCount}
              onPress={() => { store.select(question.id); void store.record(question.id, { kind: 'hint' }); }} />
            {confirmReveal ? (
              <>
                <Key label="Confirm show answer" glyph="Reveal answer" disabled={busy} onPress={() => {
                  setConfirmReveal(false);
                  store.select(question.id);
                  void store.record(question.id, { kind: 'reveal' });
                }} />
                <Key label="Cancel reveal" glyph="Cancel" onPress={() => setConfirmReveal(false)} />
              </>
            ) : <Key label="Show answer" disabled={busy || !!reveal} onPress={() => setConfirmReveal(true)} />}
            <Key label="Skip question" glyph="Skip" disabled={busy || skipped} onPress={() => {
              store.select(question.id);
              void store.record(question.id, { kind: 'skip' });
            }} />
          </View>
        </>
      )}
      {last && (compact ? (
        <View style={styles.row}>
          <Text style={styles.resultTitle}>{STATUS_TEXT[last.result.status]}</Text>
          <Key label={`View attempt ${last.number}`} glyph="View attempt" onPress={() => onAttempt(last)} />
        </View>
      ) : <AttemptRow attempt={last} onAttempt={onAttempt} />)}
      {otherQuestion && (last?.result.correct || skipped) && (
        <Key label="Next question" onPress={() => store.select(null)} />
      )}
      {!compact && state.attempts.some((attempt) => attempt.id !== last?.id) && (
        <>
          <Key label={history ? 'Hide earlier attempts' : 'Earlier attempts'} onPress={() => setHistory(!history)} />
          {history && state.attempts.filter((attempt) => attempt.id !== last?.id).reverse().map((attempt) =>
            <AttemptRow key={attempt.id} attempt={attempt} onAttempt={onAttempt} />)}
        </>
      )}
      {!compact && (
        writing ? <View style={styles.help}>
          <TextInput value={evidenceDraft} multiline editable={!busy} accessibilityLabel="Question note"
            placeholder={writing === 'clarification' ? 'What needs clarification?' : 'What have you tried?'}
            onChangeText={(text) => store.editDraft(question.id, text)} style={styles.answer} />
          <View style={styles.row}>
            <Key label={writing === 'clarification' ? 'Save clarification' : 'Save thinking'}
              disabled={busy || !evidenceDraft.trim()} onPress={() => {
                void store.record(question.id, { kind: writing, text: evidenceDraft }).then((saved) => {
                  if (saved) setWriting(null);
                });
              }} />
            <Key label="Close note" onPress={() => setWriting(null)} />
          </View>
        </View> : <View style={styles.row}>
          <Key label="Ask about this question" glyph="Clarify" disabled={busy} onPress={() => setWriting('clarification')} />
          <Key label="Share my thinking" glyph="Share thinking" disabled={busy} onPress={() => setWriting('thought')} />
        </View>
      )}
      {!!view.error && <Text style={styles.error} accessibilityLiveRegion="polite" testID="question-error">{view.error}</Text>}
    </View>
  );
}

function AttemptRow({ attempt, onAttempt }: { attempt: Attempt; onAttempt: (attempt: Attempt) => void }) {
  return (
    <View style={styles.help} accessibilityLiveRegion="polite" testID="answer-result">
      <Text style={styles.resultTitle}>{STATUS_TEXT[attempt.result.status]} · Attempt {attempt.number}</Text>
      {attempt.answer && <MathText text={mathInputPreview(attempt.answer)} style={styles.detail} />}
      <Prose text={attempt.result.feedback} style={styles.detail} />
      <View style={styles.row}><Key label={`View attempt ${attempt.number}`} glyph="View attempt" onPress={() => onAttempt(attempt)} /></View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#edf4fd', margin: 10, padding: 12, borderRadius: 12, rowGap: 8 },
  compact: { margin: 0, padding: 8, borderRadius: 0, rowGap: 3, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  heading: { fontSize: 14, color: colors.tutorBadgeText, fontWeight: '700' },
  prompt: { fontSize: 16, color: colors.text },
  detail: { fontSize: 13, color: colors.secondary },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  step: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 7, backgroundColor: colors.canvas },
  selected: { backgroundColor: '#cddff8' },
  answer: { paddingHorizontal: 9, minWidth: 100, flex: 1, minHeight: 44, borderRadius: 8, backgroundColor: colors.canvas, color: colors.text, fontSize: 16 },
  help: { padding: 8, borderRadius: 8, rowGap: 4, backgroundColor: colors.canvas },
  resultTitle: { color: colors.tutorBadgeText, fontWeight: '700', fontSize: 14 },
  error: { fontSize: 13, color: colors.errorText },
});
