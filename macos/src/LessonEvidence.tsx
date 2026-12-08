import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  HttpError, Intents, STATUS_CHOICES, errorText, originText, revisionLines, statusText,
  type Evidence, type HostApi, type Observation, type ObservationResult, type ObservationView, type SkillStatus,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { MathText } from './math/MathText';
import { Prose } from './markdown/Prose';
import { Diagram } from './QuestionBankView';

type Styles = ReturnType<typeof makeStyles>;
type SubmissionTarget = { lessonId: string; attemptId: string };
type Citation = { kind: 'submission'; target: SubmissionTarget }
  | { kind: 'record'; evidence: Extract<Evidence, { text: string }> };

function Link({ label, onPress, styles }: { label: string; onPress: () => void; styles: Styles }) {
  return <Pressable accessibilityRole="link" onPress={onPress} style={styles.link}>
    <Text style={styles.linkText}>{label}</Text>
  </Pressable>;
}

function Submission({ conn, target, onOpen, styles }: {
  conn: HostConnection; target: SubmissionTarget; onOpen: (target: SubmissionTarget) => void; styles: Styles;
}) {
  const [detail, setDetail] = useState<Awaited<ReturnType<HostApi['attempt']>> | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    conn.api.attempt(target.lessonId, target.attemptId).then(
      (result) => { if (active) setDetail(result); },
      (cause: unknown) => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [conn.api, target.lessonId, target.attemptId, retry]);

  if (error) return <>
    <Text accessibilityRole="alert" style={styles.body}>{error}</Text>
    <Link label="Retry opening submission" styles={styles} onPress={() => { setError(''); setRetry(retry + 1); }} />
  </>;
  if (!detail) return <Text accessibilityLiveRegion="polite" style={styles.body}>Loading submission…</Text>;
  const { attempt, question, objects } = detail;
  const original = attempt.revisionOf;
  return <View style={styles.group} testID="evidence-submission">
    <Text accessibilityRole="header" style={styles.heading}>Submission {attempt.number}{original ? ' · Revision' : ''}</Text>
    <Text style={styles.meta}>Question version {question.version}</Text>
    <Prose text={question.prompt} style={styles.body} />
    {attempt.answer !== null && <MathText text={attempt.answer} style={styles.body} copy />}
    {'labels' in attempt.result && <Text selectable style={styles.body}>{attempt.result.labels.join(', ')}</Text>}
    {'attachments' in attempt.result && attempt.result.attachments.map((photo, i) =>
      <Image key={i} source={conn.imageSource(photo.hash)} accessibilityLabel={photo.name} resizeMode="contain" style={styles.photo} />)}
    {question.kind === 'diagram_selection' && objects.length > 0 && <Diagram objects={objects} attempt={attempt} width={300}
      imageSource={conn.imageSource} accessibilityLabel="The diagram at submission" />}
    <Prose text={attempt.result.feedback} style={styles.body} />
    {original && <Link label="Open previous submission" styles={styles}
      onPress={() => onOpen({ lessonId: attempt.lessonId, attemptId: original })} />}
  </View>;
}

function Correction({ view, api, lessonId, styles, onCorrected }: {
  view: ObservationView; api: HostApi; lessonId: string; styles: Styles; onCorrected: (observation: Observation) => void;
}) {
  const intents = useRef(new Intents());
  const [target, setTarget] = useState<Observation | null>(null);
  const [said, setSaid] = useState('');
  const [status, setStatus] = useState<SkillStatus>('unknown');
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [conflict, setConflict] = useState<Observation | null>(null);
  const [error, setError] = useState('');
  const current = conflict && !view.history.some((entry) => entry.id === conflict.id) ? conflict : view.current;
  const needsReview = !!conflict && target?.id !== current.id && !unconfirmed;

  const submit = async () => {
    if (!target || needsReview || !said.trim()) return;
    const payload = { kind: 'observation.correct', observationId: target.id, said: said.trim(), status } as const;
    const key = JSON.stringify(payload);
    if (intents.current.busy(key)) return;
    setBusy(true);
    setError('');
    try {
      await intents.current.once(key, async (commandId) => {
        const { result } = await api.command<ObservationResult>(lessonId, { commandId, ...payload });
        onCorrected(result.observation);
        setTarget(null);
        setSaid('');
        setConflict(null);
      });
      setUnconfirmed(false);
    } catch (cause) {
      setUnconfirmed(cause instanceof HttpError && cause.status === 0);
      if (cause instanceof HttpError && cause.code === 'observation_superseded' && cause.current) {
        // This conflict carries an observation in the host's shared error envelope.
        setConflict(cause.current as unknown as Observation);
      } else {
        setError(errorText(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const action = (label: string, onPress: () => void, disabled = false) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={styles.link}>
      <Text style={disabled ? styles.meta : styles.linkText}>{label}</Text>
    </Pressable>;

  if (!target) return action('Correct this interpretation', () => {
    setTarget(view.current);
    setStatus(view.current.status);
    setError('');
  });
  const locked = busy || unconfirmed;
  return <View style={styles.group}>
    <Text style={styles.body}>In your own words, what did the tutor get wrong?</Text>
    <TextInput accessibilityLabel="Correction wording" multiline
      style={styles.input} value={said} onChangeText={setSaid} maxLength={4000} editable={!locked} />
    <Text style={styles.meta}>How should it count?</Text>
    <View accessibilityRole="radiogroup" style={styles.choices}>
      {STATUS_CHOICES.map((choice) => <Pressable key={choice} accessibilityRole="radio"
        accessibilityState={{ checked: status === choice, disabled: locked }} disabled={locked}
        onPress={() => setStatus(choice)} style={styles.link}>
        <Text style={status === choice ? styles.heading : styles.body}>{statusText(choice)}</Text>
      </Pressable>)}
    </View>
    {conflict && <>
      {needsReview && <Text accessibilityRole="alert" style={styles.body}>The interpretation changed. Review the current wording before saving.</Text>}
      <Text style={styles.meta}>Current interpretation · {statusText(current.status)}</Text>
      <Prose text={current.interpretation} style={styles.body} />
    </>}
    {needsReview ? action('Use current interpretation', () => setTarget(current), locked)
      : action(busy ? 'Saving correction…' : unconfirmed ? 'Retry saving correction' : 'Save correction',
      () => { void submit(); }, busy || !said.trim())}
    {!!error && <Text accessibilityRole="alert" style={styles.body}>{unconfirmed
      ? 'The host did not confirm the save. Retry to check the same correction.' : error}</Text>}
    {!locked && action('Cancel correction', () => { setTarget(null); setSaid(''); setConflict(null); })}
  </View>;
}

export function LessonEvidence({ views, conn, lessonId, colors, scale, onMessage, onCorrected }: {
  views: ObservationView[]; conn: HostConnection; lessonId: string; colors: typeof import('./theme').colors; scale: number;
  onMessage: (lessonId: string, messageId: string) => void;
  onCorrected: (observation: Observation) => void;
}) {
  const styles = makeStyles(colors, scale);
  const [citation, setCitation] = useState<Citation | null>(null);
  const openSubmission = (target: SubmissionTarget) => setCitation({ kind: 'submission', target });
  return <View style={styles.panel} testID="reply-evidence">
    {citation && <>
      <Link label="Back to supporting observations" styles={styles} onPress={() => setCitation(null)} />
      {citation.kind === 'submission' ? <Submission key={citation.target.attemptId} target={citation.target} conn={conn} onOpen={openSubmission} styles={styles} /> :
        <View style={styles.group} testID="cited-evidence-record">
          <Text accessibilityRole="header" style={styles.heading}>{citation.evidence.kind === 'hint' ? `Hint ${citation.evidence.level}` : 'Cited evidence'}</Text>
          <Prose text={citation.evidence.text} style={styles.body} />
        </View>}
    </>}
    <View style={citation ? styles.hidden : styles.observations}>
      {views.map((view) => <View key={view.history[0]?.id ?? view.current.id} style={styles.group} testID="supporting-observation">
        <Text accessibilityRole="header" style={styles.heading}>{view.current.skill.label}</Text>
        <Text style={styles.meta}>{originText(view)} · {statusText(view.current.status)}</Text>
        {revisionLines(view).map((line) => <View key={line.id} style={styles.group}>
          <Text style={styles.meta}>{line.who === 'learner' ? 'You' : 'Tutor'}{line.replaced ? ' · Earlier interpretation' : ''}</Text>
          <Prose text={line.text} style={styles.body} />
        </View>)}
        {!!view.current.unresolvedStep && <Text style={styles.body}>Still to settle · {view.current.unresolvedStep}</Text>}
        <Correction view={view} api={conn.api} lessonId={lessonId} styles={styles} onCorrected={onCorrected} />
        {view.evidence.map((item) => {
          const { attempt, evidence, message, lessonId } = item;
          const messageId = message?.id ?? evidence?.messageId;
          return <View key={`${item.ref.kind}:${item.ref.id}`} style={styles.group}>
            <Prose text={item.summary} style={styles.body} />
            {attempt && <Link label={`Open submission ${attempt.number}`} styles={styles}
              onPress={() => openSubmission({ lessonId, attemptId: attempt.id })} />}
            {evidence && 'text' in evidence && <Link label={evidence.kind === 'hint' ? `Read hint ${evidence.level}` : 'Read cited evidence'}
              styles={styles} onPress={() => setCitation({ kind: 'record', evidence })} />}
            {messageId && <Link label="Show in chat" styles={styles} onPress={() => onMessage(lessonId, messageId)} />}
          </View>;
        })}
        {view.exchanges.map(({ turnId, learner, tutor }) => {
          const source = learner ?? tutor;
          return source && <View key={turnId} style={styles.group} testID="supporting-exchange">
            <Text style={styles.meta}>The exchange behind it</Text>
            {learner && <><Text style={styles.meta}>You</Text><MathText text={learner.text} style={styles.body} /></>}
            {tutor && <><Text style={styles.meta}>Tutor</Text><Prose text={tutor.text} style={styles.body} /></>}
            <Link label="Show exchange in chat" styles={styles} onPress={() => onMessage(source.lessonId, source.id)} />
          </View>;
        })}
      </View>)}
    </View>
  </View>;
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) {
  return StyleSheet.create({
    panel: { gap: 16, backgroundColor: colors.subtle, borderRadius: 8, padding: 12 },
    group: { gap: 4 },
    observations: { gap: 16 },
    hidden: { display: 'none' },
    heading: { color: colors.text, fontSize: 14 * scale, fontWeight: '600' },
    body: { color: colors.text, fontSize: 14 * scale, lineHeight: 20 * scale },
    meta: { color: colors.secondary, fontSize: 12 * scale },
    link: { alignSelf: 'flex-start', minHeight: 32, justifyContent: 'center' },
    linkText: { color: colors.primary, fontSize: 13 * scale, textDecorationLine: 'underline' },
    photo: { width: 210, height: 158 },
    input: { color: colors.text, fontSize: 14 * scale, minHeight: 60, borderWidth: 1, borderColor: colors.secondary, borderRadius: 6, padding: 8 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  });
}
