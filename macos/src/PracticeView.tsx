import { Prose } from "./markdown/Prose";
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  HttpError, MAX_PRACTICE_ANSWER, MAX_PRACTICE_CARDS, MAX_PRACTICE_MARKS, OPEN_TEXT_PRACTICE_V1, WORLD_LIMIT, newCommandId, practicePending, practicePoint,
  practiceRemaining, questionOptions, REVEAL_ORDER_LABEL, storageSize, type HostApi, type Point, type PracticeChoice, type PracticeQuestion, type SavedPractice, type StudyGoalSummary,
} from '@learnt/protocol';
import { practiceCacheLimits, practiceShelf as shelf, readPracticeCacheLimit, utf8Size, writePracticeCacheLimit, type PracticeCacheLimit } from './practiceStorage';
import { EquationEditor } from './math/EquationTools';
import { colors as defaultColors } from './theme';

type Theme = typeof defaultColors;
type ThemeStyles = ReturnType<typeof stylesFor>;
const message = (error: unknown) => error instanceof Error ? error.message : 'Could not save offline practice.';
const isMac = Platform.OS === 'macos';
const macCapability = isMac ? OPEN_TEXT_PRACTICE_V1 : undefined;

export function PracticeView({ api, fingerprint, colors = defaultColors, onClose, onPair }: {
  api?: HostApi; fingerprint?: string; colors?: Theme; onClose: () => void; onPair?: () => void;
}) {
  const styles = useMemo(() => stylesFor(colors), [colors]);
  const packs = useSyncExternalStore(shelf.subscribe, shelf.snapshot);
  const [goals, setGoals] = useState<StudyGoalSummary[]>([]);
  const [goal, setGoal] = useState('');
  const [goalId, setGoalId] = useState('');
  const [choices, setChoices] = useState<{ goal: string; cards: PracticeChoice[] } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cacheLimit, setCacheLimit] = useState<PracticeCacheLimit>(500);
  const [error, setError] = useState('');
  const [sync, setSync] = useState({ online: false, text: 'Checking connection to the Mac…', pair: false });

  async function reconnect() {
    if (!api) {
      setSync({ online: false, text: onPair ? 'Pair with the Mac to sync the answers saved here.' : 'Open learnt from the Mac launcher to sync the answers saved here.', pair: Boolean(onPair) });
      return;
    }
    try {
      const session = await api.session();
      if (!session.fingerprint || (fingerprint && session.fingerprint !== fingerprint)) {
        setSync({ online: false, text: 'This Mac does not match the saved pairing.', pair: Boolean(onPair) });
        return;
      }
      setSync({ online: true, text: 'Connected to the Mac', pair: false });
      await shelf.sync(async () => {
        const live = await api.session();
        return !live.fingerprint || (fingerprint && live.fingerprint !== fingerprint) ? null : live.fingerprint;
      }, api.practiceUpload);
      if ((shelf.snapshot() ?? []).some((p) => practicePending(p) && p.download.fingerprint !== session.fingerprint)) {
        setSync({ online: true, text: 'Some answers are saved here for a different Mac.', pair: Boolean(onPair) });
      }
    } catch (cause) {
      const status = cause instanceof HttpError ? cause.status : undefined;
      setSync({
        online: status !== 0 && status !== 401,
        pair: status === 401 && Boolean(onPair),
        text: status === 0 ? 'Mac unreachable. Answers stay on this device.'
          : status === 401 ? 'Connect again to sync the answers saved here.' : message(cause),
      });
    }
  }

  useEffect(() => {
    void readPracticeCacheLimit().then(setCacheLimit, (cause) => setError(message(cause)));
    void shelf.load().catch((cause) => setError(message(cause)));
    void reconnect();
    if (!api) return;
    const timer = setInterval(() => { void reconnect(); }, 4000);
    return () => clearInterval(timer);
  }, [api, fingerprint]);
  useEffect(() => {
    if (sync.online && api) void api.studyLibrary().then((library) => setGoals(library.goals.filter((g) => !g.archivedAt))).catch(() => {});
  }, [api, sync.online]);

  const perform = async (task: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await task(); } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  };
  const pending = packs?.reduce((n, p) => n + practicePending(p), 0) ?? 0;
  const pack = packs?.find((p) => p.download.id === open);
  const question = pack && practiceRemaining(pack)[0];

  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <View style={styles.actions}>
      <Button styles={styles} label={pack ? 'All downloads' : 'Back'} action={pack ? () => setOpen(null) : onClose} />
      {sync.pair && onPair && <Button styles={styles} label="Pair with the Mac" action={onPair} />}
    </View>
    <Text accessibilityRole="header" style={styles.heading}>Offline practice</Text>
    <Text accessibilityLiveRegion="polite" style={styles.muted}>{sync.text}</Text>
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {pack ? <>
      <Text style={styles.subheading}>{pack.download.goal}</Text>
      {question ? <Question key={question.cardId} {...{ pack, question, busy, perform, styles }} onFinished={() => { void reconnect(); }} />
        : <View style={styles.card}>
          <Text style={styles.copy}>Practice complete. {practicePending(pack) ? 'Answers are waiting to sync.' : 'All answers synced.'}</Text>
          {pack.download.questions.map((q) => {
            const progress = pack.progress[q.cardId]!;
            const upload = progress.upload!;
            const savedOption = q.kind === 'single_choice' && 'choices' in upload.answer
              ? questionOptions(q.criteria)?.[upload.answer.choices[0]!] : undefined;
            return <View key={q.cardId} style={savedOption !== undefined || (macCapability && q.kind === 'open_text') ? styles.review : undefined}>
              <Prose style={styles.copy} text={q.prompt} copy={Platform.OS === 'macos'} />
              <Text style={styles.muted}>{REVEAL_ORDER_LABEL[upload.revealOrder]}</Text>
              {savedOption !== undefined && <Prose style={styles.copy} text={savedOption} />}
              {macCapability && q.kind === 'open_text' && 'text' in upload.answer && <>
                <Text selectable style={styles.copy}>{upload.answer.text}</Text>
                {progress.feedback ? <View style={styles.explanation}>
                  <Text accessibilityRole="header" style={styles.subheading}>Tutor feedback</Text>
                  <Prose style={styles.copy} text={progress.feedback} copy />
                </View> : progress.synced && api && <Button styles={styles} label="Get tutor feedback" disabled={busy || !sync.online}
                  action={() => void perform(() => shelf.requestFeedback(pack, q.cardId, async (downloadId, attemptId) => {
                    if ((await api.session()).fingerprint !== pack.download.fingerprint) {
                      throw new Error('Reconnect to the Mac for this download to get feedback.');
                    }
                    return api.practiceFeedback(downloadId, attemptId);
                  }))} />}
              </>}
            </View>;
          })}
        </View>}
    </> : <>
      <Text style={styles.subheading}>On this device</Text>
      <Text style={styles.muted}>Download limit · {storageSize(cacheLimit * 1024 ** 2)}</Text>
      <View style={styles.actions}>{practiceCacheLimits.map((limit) =>
        <Button key={limit} styles={styles} label={storageSize(limit * 1024 ** 2)} disabled={busy} active={limit === cacheLimit}
          action={() => void perform(async () => { await writePracticeCacheLimit(limit); setCacheLimit(limit); })} />)}</View>
      <Text style={styles.muted}>{pending} {pending === 1 ? 'answer' : 'answers'} pending upload</Text>
      {pending > 0 && <Button styles={styles} label="Sync answers" action={() => void reconnect()} />}
      {packs === null ? <Text style={styles.muted}>Opening downloads…</Text> : !packs.length ? <Text style={styles.muted}>No downloads yet.</Text>
        : packs.map((p) => <View key={p.download.id} style={styles.card}>
          <Text style={styles.copy}>{p.download.goal} · {storageSize(utf8Size(JSON.stringify(p)))}</Text>
          <Text style={styles.muted}>{practiceRemaining(p).length} of {p.download.questions.length} remaining</Text>
          <View style={styles.actions}>
            <Button styles={styles} label={practiceRemaining(p).length ? 'Open practice' : 'Review'} action={() => setOpen(p.download.id)} />
            <Button styles={styles} label="Remove" disabled={busy || practicePending(p) > 0} action={() => void perform(() => shelf.remove(p.download.id))} />
          </View>
          {practicePending(p) > 0 && <Text style={styles.muted}>Finish and sync your answers to remove this download.</Text>}
        </View>)}
      <Text style={styles.subheading}>Prepare a download</Text>
      {goals.length > 0 && <View style={styles.actions}>
        {goals.map((g) => <Button key={g.id} styles={styles} label={g.title} active={goalId === g.id}
          action={() => { setGoalId(goalId === g.id ? '' : g.id); setChoices(null); }} />)}
      </View>}
      {!goalId && <TextInput accessibilityLabel="Practice goal" value={goal} onChangeText={(text) => { setGoal(text); setChoices(null); }}
        placeholder="Enter a practice goal" placeholderTextColor={colors.tertiary} maxLength={200} style={styles.input} />}
      <Button styles={styles} label="Prepare questions" primary disabled={busy || !api || !sync.online || !(goalId || goal.trim())}
        action={() => void perform(async () => {
          const result = await api!.practiceChoices(goal, goalId || undefined, macCapability, isMac);
          setChoices(result);
          setSelected(result.cards.filter((card) => card.suggested).map((card) => card.cardId));
        })} />
      {choices && (choices.cards.length ? <>
        <Text style={styles.subheading}>Choose questions</Text>
        <Text style={styles.muted}>{selected.length} selected · up to {MAX_PRACTICE_CARDS} per download</Text>
        {choices.cards.map((c) => {
          const checked = selected.includes(c.cardId);
          return <Pressable key={c.cardId} style={styles.card} accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled: busy || (!checked && selected.length >= MAX_PRACTICE_CARDS) }}
            disabled={busy || (!checked && selected.length >= MAX_PRACTICE_CARDS)}
            onPress={() => setSelected((old) => checked ? old.filter((id) => id !== c.cardId) : [...old, c.cardId])}>
            <View style={styles.choicePrompt}>
              <Text style={styles.copy} aria-hidden>{checked ? '☑' : '☐'}</Text>
              <Prose style={styles.copy} text={c.prompt} />
            </View>
            <Text style={styles.muted}>{c.lesson} · {c.skill}{c.suggested ? ' · Suggested' : ''}</Text>
          </Pressable>;
        })}
        <Button styles={styles} label="Download selected questions" primary disabled={!sync.online || busy || !selected.length}
          action={() => void perform(async () => {
            const cards = choices.cards.filter((c) => selected.includes(c.cardId)).map(({ cardId, version }) => ({ cardId, version }));
            const download = await api!.practiceDownload(choices.goal, cards, macCapability, isMac);
            await shelf.add(download);
            setChoices(null);
            setOpen(download.id);
          })} />
      </> : <Text style={styles.muted}>Save questions to the question bank to build a download.</Text>)}
    </>}
  </ScrollView>;
}

function Question({ pack, question, busy, perform, onFinished, styles }: {
  pack: SavedPractice; question: PracticeQuestion; busy: boolean; onFinished: () => void; styles: ThemeStyles;
  perform: (task: () => Promise<unknown>) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [editingEquation, setEditingEquation] = useState(false);
  const [choice, setChoice] = useState<number>();
  const [marks, setMarks] = useState<Point[]>([]);
  const [coordinate, setCoordinate] = useState({ x: '', y: '' });
  const point = { x: Number(coordinate.x), y: Number(coordinate.y) };
  const validPoint = !!coordinate.x.trim() && !!coordinate.y.trim()
    && Math.abs(point.x) <= WORLD_LIMIT && Math.abs(point.y) <= WORLD_LIMIT;
  const addMark = (point: Point) => setMarks((prior) => prior.length < MAX_PRACTICE_MARKS ? [...prior, point] : prior);
  const [width, setWidth] = useState(0);
  const [showAssets, setShowAssets] = useState(false);
  const [showDiagram, setShowDiagram] = useState(false);
  const progress = pack.progress[question.cardId];
  const saved = progress?.upload?.answer;
  const canEditEquation = isMac && question.kind === 'numeric' && !saved;
  const shownChoice = saved && 'choices' in saved ? saved.choices[0] : choice;
  const shownMarks = saved && 'marks' in saved ? saved.marks : marks;
  const id = pack.download.id;
  const picture = question.diagram;
  return <View style={styles.card}>
    <Text style={styles.muted}>{pack.download.questions.length - practiceRemaining(pack).length + 1} of {pack.download.questions.length} · {question.skill}</Text>
    <Prose style={styles.copy} text={question.prompt} copy={Platform.OS === 'macos'} />
    {picture && question.kind !== 'diagram_selection' && <Button styles={styles} label={showDiagram ? 'Hide saved diagram' : 'View the saved diagram'} action={() => setShowDiagram((shown) => !shown)} />}
    {picture && (question.kind === 'diagram_selection' || showDiagram) && <Pressable style={styles.diagram} accessibilityLabel="Frozen diagram for this question" accessibilityRole="image"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      disabled={!!saved || busy || width === 0 || question.kind !== 'diagram_selection'}
      onPress={(event) => {
        const { locationX, locationY } = event.nativeEvent;
        addMark(practicePoint(picture.bounds, locationX / width, locationY / (width / 1.5)));
      }}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Image source={{ uri: picture.uri }} style={StyleSheet.absoluteFill} resizeMode="stretch" />
        {shownMarks.map((p, i) => <View key={i} style={[styles.mark, {
          left: `${100 * (p.x - picture.bounds.x) / picture.bounds.width}%`,
          top: `${100 * (p.y - picture.bounds.y) / picture.bounds.height}%`,
        }]} />)}
      </View>
    </Pressable>}
    {question.assets.length > 0 && <>
      <Button styles={styles} label={showAssets ? 'Hide reference images' : `Reference images (${question.assets.length})`} action={() => setShowAssets(!showAssets)} />
      {showAssets && question.assets.map((asset) => <View key={asset.hash}>
        <Image accessibilityLabel={asset.name} source={{ uri: pack.download.assets[asset.hash] }} resizeMode="contain" style={styles.reference} />
        <Text style={styles.muted}>{asset.name}</Text>
      </View>)}
    </>}
    {question.kind === 'single_choice' ? <View accessibilityRole="radiogroup" accessibilityLabel="Your answer" style={styles.options}>
      <Text style={styles.muted}>Your answer</Text>
      {questionOptions(question.criteria)?.map((option, index) => {
        const checked = shownChoice === index;
        const disabled = !!saved || busy;
        return <Pressable key={index} accessibilityRole="radio" accessibilityState={{ checked, disabled }}
          disabled={disabled} onPress={() => setChoice(index)} style={[styles.card, styles.choicePrompt, checked && styles.checkedOption]}>
          <Text style={styles.copy} aria-hidden>{checked ? '◉' : '○'}</Text>
          <Prose style={styles.copy} text={option} />
        </Pressable>;
      })}
    </View> : question.kind !== 'diagram_selection' ? <>
      <Text style={styles.muted}>Your answer{question.unit && ` (${question.unit})`}</Text>
      <TextInput accessibilityLabel="Your answer" editable={!saved && !busy && !editingEquation} style={styles.input} multiline={question.kind === 'open_text'}
        maxLength={MAX_PRACTICE_ANSWER} value={saved && 'text' in saved ? saved.text : text} onChangeText={setText} />
      {canEditEquation && (editingEquation
        ? <EquationEditor latex={text} display={false} numericAnswer limit={MAX_PRACTICE_ANSWER} disabled={busy}
          onCancel={() => setEditingEquation(false)} onSave={(equation) => {
            setText(equation);
            setEditingEquation(false);
          }} />
        : <Button styles={styles} label="Equation editor" disabled={busy} action={() => setEditingEquation(true)} />)}
    </> : <>
      <Text style={styles.muted}>{shownMarks.length} candidate {shownMarks.length === 1 ? 'mark' : 'marks'}{!saved && ' · Select positions on the diagram.'}</Text>
      {!saved && <View style={styles.actions}>
        <TextInput accessibilityLabel="X coordinate" placeholder="X" style={[styles.input, styles.coordinate]}
          placeholderTextColor={defaultColors.tertiary} value={coordinate.x} onChangeText={(x) => setCoordinate({ ...coordinate, x })} />
        <TextInput accessibilityLabel="Y coordinate" placeholder="Y" style={[styles.input, styles.coordinate]}
          placeholderTextColor={defaultColors.tertiary} value={coordinate.y} onChangeText={(y) => setCoordinate({ ...coordinate, y })} />
        <Button styles={styles} label="Add mark" disabled={!validPoint || busy || marks.length >= MAX_PRACTICE_MARKS}
          action={() => { addMark(point); setCoordinate({ x: '', y: '' }); }} />
        <Button styles={styles} label="Undo mark" disabled={!marks.length || busy} action={() => setMarks((p) => p.slice(0, -1))} />
      </View>}
    </>}
    {progress?.revealed && question.explanation !== null && <View style={styles.explanation}>
      <Text style={styles.subheading}>Explanation</Text><Prose style={styles.copy} text={question.explanation} copy={Platform.OS === 'macos'} />
    </View>}
    {progress?.upload && <Text accessibilityLiveRegion="polite" style={styles.muted}>Answer saved on this device. {REVEAL_ORDER_LABEL[progress.upload.revealOrder]}.</Text>}
    <View style={styles.actions}>
      {!progress?.revealed && question.explanation !== null && <Button styles={styles} label="Reveal explanation" disabled={busy} action={() => void perform(() => shelf.reveal(id, question.cardId))} />}
      {saved ? <Button styles={styles} label={practiceRemaining(pack).length > 1 ? 'Next question' : 'Finish practice'} primary disabled={busy}
        action={() => void perform(async () => { await shelf.finish(id, question.cardId); onFinished(); })} />
        : <Button styles={styles} label="Save answer" primary disabled={busy || editingEquation || (question.kind === 'single_choice' && choice === undefined)}
          action={() => void perform(() => shelf.answer(id, question, newCommandId(),
            question.kind === 'diagram_selection' ? { marks }
              : question.kind === 'single_choice' ? { choices: choice === undefined ? [] : [choice] } : { text }))} />}
    </View>
  </View>;
}

function Button({ styles, label, action, disabled, primary, active }: {
  styles: ThemeStyles; label: string; action: () => void; disabled?: boolean; primary?: boolean; active?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected: active }} disabled={disabled} onPress={action}
    style={[styles.button, (primary || active) && styles.primary, disabled && styles.disabled]}>
    <Text style={(primary || active) ? styles.primaryText : styles.buttonText}>{label}</Text>
  </Pressable>;
}

const stylesFor = (colors: Theme) => StyleSheet.create({
  content: { alignSelf: 'center', width: '100%', maxWidth: 720, padding: 20, gap: 12 },
  heading: { fontSize: 28, color: colors.text, fontWeight: '700' },
  subheading: { fontSize: 18, color: colors.text, fontWeight: '600' },
  copy: { fontSize: 16, color: colors.text },
  muted: { fontSize: 14, color: colors.secondary },
  error: { color: colors.errorText },
  card: { borderWidth: 1, borderRadius: 12, borderColor: colors.border, padding: 14, gap: 10 },
  review: { gap: 6 },
  options: { gap: 8 },
  choicePrompt: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  checkedOption: { borderColor: colors.primary, backgroundColor: colors.subtle },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, color: colors.text, fontSize: 16 },
  coordinate: { width: 70 },
  button: { alignSelf: 'flex-start', minHeight: 40, justifyContent: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 12 },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  primaryText: { color: colors.onPrimary, fontWeight: '600' },
  buttonText: { color: colors.text, fontWeight: '600' },
  disabled: { opacity: 0.5 },
  diagram: { aspectRatio: 1.5, width: '100%', maxWidth: 540, overflow: 'hidden', borderRadius: 8 },
  mark: { position: 'absolute', width: 10, height: 10, marginLeft: -5, marginTop: -5, borderRadius: 5, borderWidth: 1, borderColor: '#fff', backgroundColor: '#bc462c' },
  reference: { width: '100%', height: 180 },
  explanation: { backgroundColor: colors.subtle, borderRadius: 8, padding: 12, gap: 6 },
});
