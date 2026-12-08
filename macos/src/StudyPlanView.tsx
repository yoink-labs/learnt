import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  assessmentReadiness, conceptPath, errorText, formatReviewIntervals, HttpError, Intents, parseReviewIntervals, REVIEW_INTERVAL_HELP,
  SKILL_STATUS_TEXT, STUDY_ACTIVITY_MAX_MINUTES, STUDY_DAYS, STUDY_SOURCE_LABEL, studyDuration, studyReviewLabel, studySourceDates,
  type StudyAttemptReference, type StudyCommand, type StudyHelpKind, type StudyItem, type StudyPlan, type StudySource, type StudyTiming,
} from '@learnt/protocol';
import { StudySharing } from './StudySharing';
import { StudyGoalForm } from './StudyGoalForm';
import { Prose } from './markdown/Prose';
import type { HostConnection } from './host';
import type { AssessmentTarget } from './AssessmentView';

type WithoutId<T> = T extends unknown ? Omit<T, 'commandId'> : never;
type PlanAction = WithoutId<StudyCommand> | { kind: 'turn.cancel'; goalId: string; turnId: string };
export type RescheduleRefresh = { plan: StudyPlan; savedRevision?: number };

const HELP_LABELS: Record<StudyHelpKind, string> = {
  hint: 'Hint', reveal: 'Revealed solution', feedback: 'Earlier feedback', clarification: 'Clarification',
  coaching: 'Coaching', collaboration: 'Collaboration',
};

export function StudyPlanView({ conn, plan, onOpen, onImport, onAssessment, onSettings, refresh, rescheduleRefresh, onRescheduleRefresh, colors, scale, visible }: {
  conn: HostConnection;
  plan: StudyPlan | null;
  onOpen: (lessonId: string) => void;
  onImport: (goalId: string) => void;
  refresh(): void;
  rescheduleRefresh?: RescheduleRefresh;
  onRescheduleRefresh(state: RescheduleRefresh): void;
  colors: typeof import('./theme').colors;
  scale: number;
  visible: boolean;
  onAssessment: (target: AssessmentTarget) => void;
  onSettings(): void;
}) {
  const styles = makeStyles(colors, scale);
  const intents = useRef(new Intents());
  const latestPlan = useRef(plan);
  latestPlan.current = plan;
  const running = useRef(false);
  const [pending, setPending] = useState<PlanAction['kind'] | null>(null);
  const [requestedRevision, setRequestedRevision] = useState(0);
  const [stoppedTurn, setStoppedTurn] = useState<string>();
  const [edit, setEdit] = useState<{ value: string; revision: number } | null>(null);
  const [failure, setFailure] = useState<{ message: string; command?: PlanAction } | null>(null);
  const starting = pending === 'study.research' || (!!plan && plan.revision < requestedRevision);
  const stopping = pending === 'turn.cancel' || (!!stoppedTurn && stoppedTurn === plan?.researchTurnId);
  const working = plan?.research === 'working';
  const status = !plan || plan.sharedSchedule ? null : plan.proposal ? 'Your study plan is ready.'
    : stopping ? 'Stopping this research attempt…' : starting ? 'Starting research…'
      : working ? 'The tutor is researching your goal and preparing a sourced plan.'
        : plan.archivedAt ? 'This goal was archived before its plan was ready.' : 'Research needs another try.';
  useEffect(() => {
    if (visible && status) AccessibilityInfo.announceForAccessibility(status);
  }, [status, visible]);

  const sharing = <StudySharing key={plan?.id ?? 'empty'} conn={conn} plan={plan} colors={colors} scale={scale} onImport={onImport} />;
  if (!plan) return <ScrollView contentContainerStyle={styles.page}>
    <StudyGoalForm conn={conn} colors={colors} scale={scale} onSaved={onImport} />
    {sharing}
  </ScrollView>;

  const readiness = assessmentReadiness(plan);
  const intervals = edit ? parseReviewIntervals(edit.value) : null;
  const busy = pending !== null;
  // A competing booking can invalidate a slot without changing this goal's revision.
  const awaitingReschedule = rescheduleRefresh?.plan.id === plan.id && (rescheduleRefresh.savedRevision === undefined
    ? rescheduleRefresh.plan === plan : plan.revision < rescheduleRefresh.savedRevision);
  const recovery = plan.researchRecovery;
  const failedCommand = failure?.command;
  const failedDuration = failedCommand?.kind === 'study.edit' && 'activity' in failedCommand ? failedCommand.activity.id : null;
  const timingFailure = failedCommand?.kind === 'study.edit' && 'timing' in failedCommand ? failure : null;
  const showError = failure && (failedCommand?.kind !== 'study.research'
    || (plan.research === 'retry' && plan.revision === failedCommand.expectedRevision))
    && (failedCommand?.kind !== 'turn.cancel' || plan.researchTurnId === failedCommand.turnId)
    && !failedDuration && !timingFailure;
  const run = (command: PlanAction, onSuccess?: () => void) => {
    if (running.current || (command.kind === 'study.reschedule' && awaitingReschedule)) return;
    const intent = JSON.stringify(command);
    running.current = true;
    setPending(command.kind);
    setFailure(null);
    void intents.current.once(intent, async (commandId) => {
      if (command.kind === 'turn.cancel') {
        await conn.api.command(command.goalId, { kind: 'turn.cancel', turnId: command.turnId, commandId });
        setStoppedTurn(command.turnId);
        return;
      }
      const receipt = await conn.api.studyCommand({ ...command, commandId });
      if (command.kind === 'study.research') setRequestedRevision(receipt.result.revision);
      if (command.kind === 'study.reschedule') onRescheduleRefresh({ plan, savedRevision: receipt.result.revision });
      if (receipt.result.sessionLessonId) onOpen(receipt.result.sessionLessonId);
      if (command.kind === 'study.review_intervals') setEdit(null);
      onSuccess?.();
    }).catch((err: unknown) => {
      if (command.kind === 'study.reschedule' && err instanceof HttpError && (err.status === 0 || err.status === 409)) {
        onRescheduleRefresh({ plan: latestPlan.current?.id === plan.id ? latestPlan.current : plan });
      }
      setFailure({ message: errorText(err), command });
    }).finally(() => {
      running.current = false;
      setPending(null);
      refresh();
    });
  };

  const start = (lessonId: string | null, activityId?: string) => {
    if (lessonId) onOpen(lessonId);
    else run({ kind: 'study.start', goalId: plan.id, activityId });
  };
  const openSource = (source: StudySource) => {
    void Linking.openURL(source.url).catch(() => setFailure({ message: 'The source link could not be opened.' }));
  };
  const openClassroomAttempt = (lessonId: string, attemptId: string) => {
    void Linking.openURL(`${conn.hostUrl}/#/lessons/${encodeURIComponent(lessonId)}?attempt=${encodeURIComponent(attemptId)}`)
      .catch((err: unknown) => setFailure({ message: errorText(err) }));
  };
  const attemptLink = ({ assessment, lessonId, attemptId }: StudyAttemptReference, help?: string) => {
    if (!attemptId || (!assessment && !lessonId)) return null;
    const label = assessment ? 'View assessment submission' : 'View classroom submission in browser';
    return <Pressable accessibilityRole="link" accessibilityLabel={help ? `${label} · ${help}` : label}
      onPress={() => {
        if (assessment) onAssessment({ ...assessment, attemptId });
        else if (lessonId) openClassroomAttempt(lessonId, attemptId);
      }}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>;
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" style={styles.title}>{plan.title}</Text>
      <Text style={styles.meta}>Target {plan.deadline} · {plan.timezone}{plan.sharedSchedule === 'fixed' && ' · Fixed calendar'}</Text>
      {sharing}
      {status && <Text style={styles.body}>{status}</Text>}
      {awaitingReschedule && rescheduleRefresh?.savedRevision !== undefined &&
        <Text accessibilityLiveRegion="polite" style={styles.meta}>Date saved. Waiting for the updated plan.</Text>}
      {plan.proposal ? <>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Research and sources</Text>
          <Prose style={styles.body} text={plan.proposal.summary} />
          {plan.proposal.sources.map((source, index) => (
            <Pressable key={index} accessibilityRole="link" onPress={() => openSource(source)}>
              <Text style={styles.link}>{source.title}</Text>
              <Text style={styles.meta}>{[STUDY_SOURCE_LABEL[source.kind], studySourceDates(source)].filter(Boolean).join(' · ')}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>{plan.sharedSchedule === 'fixed' ? 'Shared calendar' : 'Study capacity'}</Text>
          <Text style={styles.body}>{readiness.judgment}</Text>
          <Text style={styles.meta}>{studyDuration(plan.activeStudyMs)} active study (min:sec)</Text>
          {plan.sharedSchedule !== 'fixed' && <Text style={styles.meta}>{readiness.remainingMinutes} min planned · {plan.availableMinutes} min available for practice before the deadline</Text>}
          {!!plan.reviewReservedMinutes && <Text style={styles.meta}>{plan.reviewReservedMinutes} min reserved for reviews</Text>}
          {!!readiness.missing.length && <Text style={styles.meta}>Still untested: {readiness.missing.join(', ')}</Text>}
          {!plan.archivedAt && plan.sharedSchedule !== 'fixed' && <GoalTimingEditor
            key={plan.id} plan={plan} busy={busy} styles={styles} error={timingFailure?.message}
            clearError={() => { if (timingFailure) setFailure(null); }}
            save={(timing, revision, onSuccess) => run({
              kind: 'study.edit', goalId: plan.id, expectedRevision: revision, timing,
            }, onSuccess)} />}
          {plan.items.map((item) => (
            <View key={item.id} style={styles.item}>
              <Prose style={styles.body} text={item.title} />
              <Prose style={styles.meta} text={item.description} />
              <Text style={styles.meta}>
                {item.sharedWith ? `Shared with ${item.sharedWith.goalTitle} · ${item.sharedWith.date ?? 'Beyond capacity'}`
                  : `${item.completed ? 'Completed' : item.date ?? 'Beyond capacity'} · ${item.minutes} min`} · {SKILL_STATUS_TEXT[item.evidence.status]}
                {plan.milestoneIds?.includes(item.id) && ' · Milestone'}
              </Text>
              <ActivityDurationEditor plan={plan} item={item} busy={busy} styles={styles}
                error={failedDuration === item.id ? failure?.message : undefined}
                clearError={() => { if (failedDuration === item.id) setFailure(null); }}
                save={(minutes, revision, onSuccess) => run({ kind: 'study.edit', goalId: plan.id,
                  expectedRevision: revision, activity: { id: item.id, minutes } }, onSuccess)} />
              {item.sourceIndexes.map((index) => {
                const source = plan.proposal!.sources[index]!;
                return <Pressable key={index} accessibilityRole="link" onPress={() => openSource(source)}>
                  <Text style={styles.link}>{[source.title, studySourceDates(source)].filter(Boolean).join(' · ')}</Text>
                </Pressable>;
              })}
              {attemptLink(item.evidence)}
              {!!item.subsequentHelp?.length && <View style={styles.subsequentHelp}>
                <Text accessibilityRole="header" style={styles.heading}>Help used on later work</Text>
                {item.subsequentHelp.map((submission) => {
                  const help = submission.assistance.map((kind) => HELP_LABELS[kind]).join(' · ');
                  return <View key={submission.attemptId}>
                    <Text style={styles.meta}>{help}</Text>
                    {attemptLink(submission, help)}
                  </View>;
                })}
              </View>}
              {item.conceptId && <Pressable accessibilityRole="link" onPress={() => {
                void Linking.openURL(`${conn.hostUrl}/#${conceptPath(item.conceptId!)}`)
                  .catch(() => setFailure({ message: 'The concept evidence could not be opened.' }));
              }}>
                <Text style={styles.link}>View concept evidence in browser</Text>
              </Pressable>}
              {!plan.archivedAt && item.suggestedDate !== undefined && <MissedSession
                key={JSON.stringify([plan.id, item.date, item.suggestedDate])}
                date={item.suggestedDate} fixed={plan.sharedSchedule === 'fixed'} busy={busy || awaitingReschedule} styles={styles}
                onAccept={(date) => run({
                  kind: 'study.reschedule', goalId: plan.id, expectedRevision: plan.revision, activityId: item.id, date,
                })}
              />}
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => start(item.lessonId, item.id)}>
                <Text style={styles.link}>{item.lessonId ? 'Open lesson' : 'Practice'}</Text>
              </Pressable>
            </View>
          ))}
        </View>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Spaced reviews</Text>
          <Text style={styles.meta}>Review intervals · {formatReviewIntervals(plan.reviewIntervals)}</Text>
          {edit ? <>
            <TextInput style={styles.input} accessibilityLabel="Review intervals" value={edit.value}
              onChangeText={(value) => setEdit({ ...edit, value })} />
            <Text style={styles.meta}>{REVIEW_INTERVAL_HELP}</Text>
            {edit.revision !== plan.revision && <Text style={styles.error}>The plan changed. Reopen the editor for its current intervals.</Text>}
            <Pressable accessibilityRole="button" disabled={busy || !intervals || edit.revision !== plan.revision}
              onPress={() => intervals && run({ kind: 'study.review_intervals', goalId: plan.id, expectedRevision: edit.revision, intervals })}>
              <Text style={styles.link}>Save intervals</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setEdit(null)}><Text style={styles.link}>Cancel</Text></Pressable>
          </> : <Pressable accessibilityRole="button"
            onPress={() => setEdit({ value: formatReviewIntervals(plan.reviewIntervals), revision: plan.revision })}>
            <Text style={styles.link}>Edit intervals</Text>
          </Pressable>}
          {!plan.reviews.length && <Text style={styles.meta}>A graded practice, diagnostic, or assessment answer schedules your first review.</Text>}
          {plan.reviews.map((review) => <View style={styles.item} key={`${review.activityId}:${review.step}`}>
            <Prose style={styles.body} text={review.title} />
            <Text style={styles.meta}>{studyReviewLabel(review)} · {review.due}</Text>
            {review.reservation && <Text style={styles.meta}>{review.reservation.date
              ? `${review.reservation.minutes} min reserved on ${review.reservation.date}`
              : 'No review time reserved'}</Text>}
            {review.lessonId && <Pressable accessibilityRole="link" onPress={() => review.attemptId
              ? openClassroomAttempt(review.lessonId!, review.attemptId) : onOpen(review.lessonId!)}>
              <Text style={styles.link}>{review.attemptId ? 'View review attempt in browser' : 'Open review'}</Text>
            </Pressable>}
            {((!review.lessonId && (review.status === 'due' || review.status === 'overdue')) || review.needsFresh) &&
              <Pressable accessibilityRole="button" disabled={busy}
                onPress={() => run({ kind: 'study.review', goalId: plan.id, activityId: review.activityId, step: review.step, fresh: review.needsFresh })}>
                <Text style={styles.link}>{review.needsFresh ? 'Try a fresh problem' : 'Start review'}</Text>
              </Pressable>}
          </View>)}
        </View>
        {plan.diagnosticFinishedAt && <Text style={styles.meta}>Diagnostic finished</Text>}
        <Pressable accessibilityRole="button" testID="study-diagnostic" onPress={() => start(plan.diagnosticLessonId)} disabled={busy}
          style={[styles.button, busy && styles.busy]}>
          <Text style={styles.buttonText}>{plan.diagnosticFinishedAt ? 'Review diagnostic' : plan.diagnosticLessonId ? 'Resume diagnostic'
            : pending === 'study.start' ? 'Starting…' : 'Start diagnostic'}</Text>
        </Pressable>
      </> : <View style={styles.card}>
        {working || starting ? <Text style={styles.meta}>You can leave this view and return to the saved goal while research continues.</Text>
          : !plan.archivedAt && <>
            <Text accessibilityRole="alert" style={styles.error}>
              {plan.researchError || 'The tutor finished without saving a plan. Open the research conversation for details or try again.'}
            </Text>
            <Pressable accessibilityRole="button" disabled={busy}
              onPress={() => run({ kind: 'study.research', goalId: plan.id, expectedRevision: plan.revision })}>
              <Text style={styles.link}>Retry research</Text>
            </Pressable>
            {(recovery === 'sign_in' || recovery === 'choose_model' || recovery === 'install') &&
              <Pressable accessibilityRole="button" onPress={onSettings}><Text style={styles.link}>Open tutor settings</Text></Pressable>}
          </>}
        {plan.researchTurnId && <>
          <Text style={styles.meta}>If you stop this attempt, learnt discards later results. The provider may continue running.</Text>
          <Pressable accessibilityRole="button" disabled={busy || stopping}
            onPress={() => run({ kind: 'turn.cancel', goalId: plan.id, turnId: plan.researchTurnId! })}>
            <Text style={styles.link}>Stop research</Text>
          </Pressable>
        </>}
        <Pressable accessibilityRole="link" onPress={() => onOpen(plan.id)}><Text style={styles.link}>Open research conversation</Text></Pressable>
      </View>}
      {showError && <Text accessibilityRole="alert" style={styles.error}>{failure.message}</Text>}
    </ScrollView>
  );
}

function GoalTimingEditor({ plan, busy, styles, error, clearError, save }: {
  plan: StudyPlan;
  busy: boolean;
  styles: ReturnType<typeof makeStyles>;
  error?: string;
  clearError(): void;
  save(timing: StudyTiming, revision: number, onSuccess: () => void): void;
}) {
  const [draft, setDraft] = useState<{
    base: StudyTiming & { revision: number };
    deadline: string;
    availability: string[];
  } | null>(null);
  const [validation, setValidation] = useState<string>();
  if (!draft) return <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
    clearError();
    setDraft({ base: plan, deadline: plan.deadline, availability: plan.availability.map(String) });
  }}><Text style={[styles.link, busy && styles.busy]}>Edit deadline and availability</Text></Pressable>;

  const stale = draft.base.revision !== plan.revision;
  const change = (fields: Partial<Pick<typeof draft, 'deadline' | 'availability'>>) => {
    setValidation(undefined);
    clearError();
    setDraft({ ...draft, ...fields });
  };
  const reviewLatest = () => {
    setValidation(undefined);
    clearError();
    setDraft({
      base: plan,
      deadline: draft.deadline === draft.base.deadline ? plan.deadline : draft.deadline,
      availability: draft.availability.map((value, day) => (
        value === String(draft.base.availability[day]) ? String(plan.availability[day]) : value
      )),
    });
  };
  const submit = () => {
    if (busy || stale) return;
    const deadline = draft.deadline.trim();
    const date = new Date(`${deadline}T00:00:00Z`);
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(deadline) || !Number.isFinite(date.getTime())
      || date.toISOString().slice(0, 10) !== deadline || deadline < plan.today) {
      setValidation('Enter a deadline today or later in YYYY-MM-DD format.');
      return;
    }
    const availability = draft.availability.map(Number);
    if (draft.availability.some((value, day) => !/^\d+$/.test(value.trim()) || availability[day]! > 1440)) {
      setValidation('Enter whole minutes from 0 to 1440 for each day.');
      return;
    }
    setValidation(undefined);
    save({ deadline, timezone: draft.base.timezone, availability }, draft.base.revision, () => setDraft(null));
  };
  const message = stale ? 'The plan changed. Review the latest schedule before saving. Your edits are still here.' : validation ?? error;

  return <View style={styles.recovery}>
    <Text style={styles.body}>Deadline (YYYY-MM-DD)</Text>
    <TextInput accessibilityLabel="Deadline (YYYY-MM-DD)" style={styles.input} editable={!busy} autoFocus
      value={draft.deadline} onChangeText={(deadline) => change({ deadline })} />
    <Text style={styles.body}>Minutes you can study each day · {draft.base.timezone}</Text>
    <View style={styles.recoveryActions}>
      {[1, 2, 3, 4, 5, 6, 0].map((day) => <View key={day} style={styles.timingDay}>
        <Text style={styles.meta}>{STUDY_DAYS[day]}</Text>
        <TextInput accessibilityLabel={`${STUDY_DAYS[day]} study minutes`} style={styles.input} editable={!busy}
          keyboardType="number-pad" value={draft.availability[day]} onChangeText={(value) => change({
            availability: draft.availability.map((minutes, index) => index === day ? value : minutes),
          })} />
      </View>)}
    </View>
    {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
    <View style={styles.recoveryActions}>
      {stale ? <Pressable accessibilityRole="button" disabled={busy} onPress={reviewLatest}>
        <Text style={[styles.link, busy && styles.busy]}>Review latest schedule</Text>
      </Pressable> : <Pressable accessibilityRole="button" disabled={busy} onPress={submit}>
        <Text style={[styles.link, busy && styles.busy]}>Save and refit plan</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
        clearError();
        setValidation(undefined);
        setDraft(null);
      }}><Text style={[styles.link, busy && styles.busy]}>Cancel</Text></Pressable>
    </View>
  </View>;
}

function ActivityDurationEditor({ plan, item, busy, styles, error, clearError, save }: {
  plan: StudyPlan;
  item: StudyItem;
  busy: boolean;
  styles: ReturnType<typeof makeStyles>;
  error?: string;
  clearError(): void;
  save(minutes: number, revision: number, onSuccess: () => void): void;
}) {
  const [draft, setDraft] = useState<{ value: string; revision: number } | null>(null);
  const eligible = !plan.archivedAt && plan.sharedSchedule !== 'fixed' && !item.completed && !item.lessonId && !item.sharedWith;
  if (!draft) return eligible ? <Pressable accessibilityRole="button" accessibilityLabel={`Edit duration for ${item.title}`}
    disabled={busy} onPress={() => {
      clearError();
      setDraft({ value: String(item.minutes), revision: plan.revision });
    }}><Text style={[styles.link, busy && styles.busy]}>Edit duration</Text></Pressable> : null;

  const minutes = Number(draft.value);
  const valid = /^\d+$/.test(draft.value) && minutes >= 1 && minutes <= STUDY_ACTIVITY_MAX_MINUTES;
  const stale = draft.revision !== plan.revision;
  const canSave = !busy && eligible && !stale && valid && minutes !== item.minutes;
  const submit = () => {
    if (canSave) save(minutes, draft.revision, () => setDraft(null));
  };
  return <View style={styles.durationEditor}>
    <Text style={styles.meta}>Estimated minutes</Text>
    <TextInput style={styles.input} accessibilityLabel="Estimated minutes" value={draft.value} autoFocus
      keyboardType="number-pad" editable={!busy && eligible} onSubmitEditing={submit}
      onChangeText={(value) => setDraft({ ...draft, value })} />
    {!valid && <Text style={styles.meta}>Enter 1 to {STUDY_ACTIVITY_MAX_MINUTES} whole minutes.</Text>}
    {(!eligible || stale || error) && <Text accessibilityRole="alert" style={styles.error}>
      {!eligible ? 'This activity can no longer change duration.' : stale
        ? `The plan changed. The current estimate is ${item.minutes} min. Review your edit before saving.` : error}
    </Text>}
    {eligible && (stale ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
      clearError();
      setDraft({ ...draft, revision: plan.revision });
    }}><Text style={[styles.link, busy && styles.busy]}>Use latest plan</Text></Pressable> : <Pressable accessibilityRole="button"
      disabled={!canSave} onPress={submit}><Text style={[styles.link, !canSave && styles.busy]}>Save and refit</Text></Pressable>)}
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
      clearError();
      setDraft(null);
    }}><Text style={[styles.link, busy && styles.busy]}>Cancel</Text></Pressable>
  </View>;
}

function MissedSession({ date, fixed, busy, styles, onAccept }: {
  date: string | null;
  fixed: boolean;
  busy: boolean;
  styles: ReturnType<typeof makeStyles>;
  onAccept(date: string): void;
}) {
  const [dismissed, setDismissed] = useState(false);

  return <View style={styles.recovery}>
    <Text style={styles.meta}>This missed session is still pending and counts toward the work left before your target.</Text>
    {fixed ? <Text style={styles.meta}>The shared calendar fixes this session’s date.</Text>
      : !date ? <Text style={styles.meta}>No slot fits this session before the target date.</Text>
        : dismissed ? <Pressable accessibilityRole="button" onPress={() => setDismissed(false)}>
          <Text style={styles.link}>Review new date</Text>
        </Pressable> : <>
          <Text style={styles.body}>Proposed date {date}</Text>
          <View style={styles.recoveryActions}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => onAccept(date)}>
              <Text style={[styles.link, busy && styles.busy]}>Accept new date</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setDismissed(true)}>
              <Text style={[styles.link, busy && styles.busy]}>Dismiss</Text>
            </Pressable>
          </View>
        </>}
  </View>;
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) { return StyleSheet.create({
  page: { padding: 24, gap: 10 },
  title: { color: colors.text, fontSize: 24 * scale, fontWeight: '600' },
  heading: { color: colors.text, fontSize: 15 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 13 * scale },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 14, gap: 8 },
  input: { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 4, padding: 6 },
  durationEditor: { gap: 4 },
  item: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 7, gap: 2 },
  subsequentHelp: { paddingVertical: 6, gap: 6 },
  recovery: { paddingVertical: 4, gap: 4 },
  recoveryActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  timingDay: { minWidth: 48 * scale, gap: 4 },
  button: { alignSelf: 'flex-start', backgroundColor: colors.primary, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8 },
  buttonText: { color: colors.onPrimary, fontWeight: '600' },
  busy: { opacity: 0.55 },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
