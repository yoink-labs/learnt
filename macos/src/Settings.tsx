import React, { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  ANNOTATION_INKS, chooseDefaultTutor, consultantChoices, DEFAULT_APPEARANCE, editableRouting, handoffLabel, HttpError, moveFallback,
  newCommandId, withConsultants, SET_BY_LABEL, TEXT_SIZES, type DeviceAppearance, type SettingsSnapshot, type SetBy, type TutorRouting, type SettingsEdit,
} from '@learnt/protocol';
import { DeviceSettings, NativeLibraryData } from './DataSettings';
import { LearningSettingsView } from './LearningSettings';
import { PromptSettings } from './PromptSettings';
import { ProfileSettings } from './ProfileSettings';
import { LibraryBackup } from './LibraryBackup';
import type { SettingsConnection } from './host';
import { ClassroomAppearance } from './ClassroomAppearance';
import { DEFAULT_MAC_DEVICE_APPEARANCE, type MacShortcuts, type ChangeAppearance, type ShortcutCapture } from './appearance';
import type { colors } from './theme';

interface Props {
  conn: SettingsConnection | null;
  windowId?: string;
  appearance: DeviceAppearance;
  change: ChangeAppearance;
  macShortcuts?: MacShortcuts;
  captureShortcut?: ShortcutCapture;
  colors: typeof colors;
  open: (lesson: string, message?: string, goal?: boolean) => void;
  initialSection?: keyof typeof headings;
  choosePromptFile?: () => Promise<string | null>;
  backup?: Pick<ComponentProps<typeof LibraryBackup>, 'available' | 'restoredTitle' | 'onOpen' | 'onReturn' | 'onReturnToLesson'>;
}

const lastSeenByHost = new Map<string, { snapshot: SettingsSnapshot; at: string }>();

const headings = {
  profile: 'Profile',
  models: 'Models & routing',
  prompts: 'Prompts',
  appearance: 'Appearance & accessibility',
  learning: 'Learning & tutoring',
  'study-time': 'Study time',
  devices: 'Devices and connection',
  library: 'Library and data',
};

export function Settings({ conn, windowId, appearance, change, macShortcuts, captureShortcut, colors: palette, open, backup, initialSection, choosePromptFile }: Props) {
  const [section, setSection] = useState<keyof typeof headings>(initialSection ?? (backup?.restoredTitle ? 'library' : 'models'));
  const [search, setSearch] = useState('');
  const [backupVersion, setBackupVersion] = useState(0);
  const [cache, setCache] = useState(() => conn ? lastSeenByHost.get(conn.hostUrl) : undefined);
  const [offline, setOffline] = useState(!conn);
  const [checkingHost, setCheckingHost] = useState(!!conn);
  const [signedOut, setSignedOut] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);
  const [error, setError] = useState('');
  const [setup, setSetup] = useState(false);
  const styles = makeStyles(palette, TEXT_SIZES[appearance.textSize]);

  const refresh = useCallback(async () => {
    if (!conn) return;
    const current = ++revision.current;
    try {
      const snapshot = await conn.api.settings();
      if (current !== revision.current) return;
      const next = { snapshot, at: new Date().toISOString() };
      setCache(next);
      lastSeenByHost.set(conn.hostUrl, next);
      setOffline(false);
      setSignedOut(false);
    } catch (failure) {
      if (current !== revision.current) return;
      if (failure instanceof HttpError && failure.status === 401) {
        setCache(undefined);
        lastSeenByHost.delete(conn.hostUrl);
        setSignedOut(true);
        setOffline(false);
      } else setOffline(true);
    } finally {
      if (current === revision.current) setCheckingHost(false);
    }
  }, [conn]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!pending.current) void refresh(); }, 6000);
    return () => { ++revision.current; clearInterval(timer); };
  }, [refresh]);

  const snapshot = cache?.snapshot;
  const locked = offline || saving || signedOut;
  const updateHost = async (action: () => Promise<unknown>, reportError: (message: string) => void = setError): Promise<boolean> => {
    if (!conn || locked || pending.current) return false;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await action();
      await refresh();
      return true;
    } catch (failure) {
      if (failure instanceof HttpError && [0, 401, 409].includes(failure.status)) await refresh();
      reportError(failure instanceof Error ? failure.message : 'Could not save settings.');
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const save = (edit: SettingsEdit, expectedSequence = snapshot?.sequence, reportError?: (message: string) => void) => {
    if (!conn || expectedSequence === undefined) return Promise.resolve(false);
    return updateHost(() => conn.api.settingsCommand({ ...edit, commandId: newCommandId(), expectedSequence }), reportError);
  };
  const correct = (id: string, expectedRevision: number, minutes: number) => conn ?
    updateHost(() => conn.api.updateStudyTime(id, { kind: 'correct', client: newCommandId(), expectedRevision, minutes })) : Promise.resolve(false);
  const update = (routing: TutorRouting) => save({ kind: 'routing.set', routing });

  const Button = ({ label, act, disabled = false, active = false }: { label: string; act: () => void; disabled?: boolean; active?: boolean }) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected: active }} disabled={disabled}
      style={[styles.button, active && styles.selected, disabled && styles.disabled]} onPress={act}><Text style={styles.text}>{label}</Text></Pressable>;
  const Label = ({ name, scope = 'Library', by = 'default' }: { name: string; scope?: string; by?: SetBy }) =>
    <View style={styles.labels}><Text style={styles.label}>{name}</Text><Text style={styles.pill}>{scope}</Text><Text style={styles.meta}>{SET_BY_LABEL[by]}</Text></View>;
  const Row = ({ name, by, local, children }: { name: string; by?: SetBy; local?: boolean; children: ReactNode }) =>
    <View style={styles.row}><Label name={name} by={by} scope={local ? 'Per device' : 'Library'} /><View style={styles.choices}>{children}</View></View>;
  const localBy = (key: keyof DeviceAppearance) => appearance[key] === DEFAULT_APPEARANCE[key] ? 'default' as const : 'learner' as const;
  const toggle = (label: string, value: boolean, onValueChange: (value: boolean) => void, disabled = locked) =>
    <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} disabled={disabled} />;
  const route = snapshot && editableRouting(snapshot.tutor);
  const consultants = route ? consultantChoices(route) : [];
  const by = snapshot?.routingSetBy;
  const catalog = snapshot?.tutor.models ?? [];
  const modelName = (id: string) => catalog.find((model) => model.id === id)?.label ?? id;
  const active = route?.tutors[0]?.modelId;
  const query = search.trim().toLowerCase();
  const profileAvailable = Platform.OS === 'macos';
  const showProfile = profileAvailable && query.split(/\s+/).every((word) =>
    'profile learner display name timezone time zone about you description weekly availability study days minutes'.includes(word));
  const showModels = 'models default tutor auto routing reasoning effort fallback triggers consultant provider background connections recent routes'.includes(query);
  const showDevices = Platform.OS === 'macos' && 'devices and connection phone pair revoke lan tailscale relay fingerprint'.includes(query);
  const showLibrary = 'library and data storage assets downloads personal backups save open restore export'.includes(query);
  const showPrompts = 'prompts teaching focus import export'.includes(query);
  const showLearning = query.split(/\s+/).every((word) => 'learning tutoring topic pace observation evidence coaching preferences goals focuses lessons archive restore delete'.includes(word));
  const showTime = query.split(/\s+/).every((word) => 'study time tracking idle focus targets reminders minutes correction review intervals'.includes(word));
  const appearanceTerms = 'appearance accessibility text size theme dark light annotation reduced motion keyboard';
  const showAppearance = macShortcuts ? query.split(/\s+/).every((word) =>
    `${appearanceTerms} default chat and canvas split on-screen math shortcuts rebind reset equation editor notebook selection search library`.includes(word))
    : appearanceTerms.includes(query);

  return <View style={styles.root}>
    {offline && <View style={styles.banner} accessibilityRole="alert">
      <Text style={styles.warning}>{section === 'devices' ? `Settings from ${snapshot?.host ?? 'the Mac host'} are unavailable.` : `${snapshot?.host ?? 'The Mac host'} is unreachable.`} {cache ? `Last seen ${new Date(cache.at).toLocaleString()}.` : 'No previous connection.'}</Text>
      {conn && <Button label="Retry" act={() => void refresh()} />}
    </View>}
    {signedOut && <Text style={styles.warning}>Open learnt from its launcher to sign in to the Mac host.</Text>}
    <View style={styles.nav}>
      <TextInput accessibilityLabel="Search settings" placeholder="Search settings…" placeholderTextColor={palette.tertiary}
        style={styles.search} value={search} onChangeText={setSearch} />
      {showProfile && <Button label={offline ? 'Profile · Locked' : 'Profile'} active={section === 'profile'}
        act={() => { setSection('profile'); setSearch(''); }} />}
      {showModels && <Button label={offline ? 'Models · Locked' : 'Models'} active={section === 'models'}
        act={() => { setSection('models'); setSearch(''); }} />}
      {showAppearance && <Button label="Appearance" active={section === 'appearance'} act={() => { setSection('appearance'); setSearch(''); }} />}
      {showPrompts && <Button label={offline ? 'Prompts · Locked' : 'Prompts'} active={section === 'prompts'}
        act={() => { setSection('prompts'); setSearch(''); }} />}
      {showDevices && <Button label={offline ? 'Devices and connection · Locked' : 'Devices and connection'} active={section === 'devices'}
        act={() => { setSection('devices'); setSearch(''); }} />}
      {showLearning && <Button label={offline ? 'Learning · Locked' : 'Learning'} active={section === 'learning'}
        act={() => { setSection('learning'); setSearch(''); }} />}
      {showTime && <Button label={offline ? 'Study time · Locked' : 'Study time'} active={section === 'study-time'}
        act={() => { setSection('study-time'); setSearch(''); }} />}
      {showLibrary && <Button label={offline && Platform.OS === 'macos' ? 'Library and data · Locked' : 'Library and data'} active={section === 'library'} act={() => { setSection('library'); setSearch(''); }} />}
      {!showProfile && !showModels && !showAppearance && !showPrompts && !showLearning && !showTime && !showLibrary && !showDevices
        && <Text style={styles.meta}>No settings match.</Text>}
    </View>
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{headings[section]}</Text>
      {profileAvailable && section === 'profile' ? (
        snapshot ? <ProfileSettings snapshot={snapshot} save={save} locked={locked || checkingHost}
          readOnly={offline || signedOut} palette={palette} scale={TEXT_SIZES[appearance.textSize]} />
        : <Text style={styles.meta}>{offline ? 'No host settings were cached.' : signedOut ? 'Sign in to view host settings.' : 'Loading settings…'}</Text>
      ) : section === 'devices' && !signedOut ? <DeviceSettings key={conn?.hostUrl} conn={conn} locked={locked || checkingHost} palette={palette} scale={TEXT_SIZES[appearance.textSize]} />
        : section === 'library' ? <NativeLibraryData key={conn?.hostUrl} conn={conn} locked={locked || checkingHost} palette={palette}
          scale={TEXT_SIZES[appearance.textSize]} backupVersion={backupVersion} windowId={windowId}>
          {backup && <LibraryBackup {...backup} conn={conn} locked={locked || checkingHost} palette={palette} scale={TEXT_SIZES[appearance.textSize]}
            onSaved={() => setBackupVersion((version) => version + 1)} />}
        </NativeLibraryData>
      : section === 'learning' || section === 'study-time' ? <>
        {error !== '' && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
        {snapshot ? <LearningSettingsView key={section} snapshot={snapshot} section={section} save={save} correct={correct}
          deletion={conn && Platform.OS === 'macos' ? {
            preview: conn.api.lessonDeletionPreview,
            remove: (id, confirmation) => updateHost(() => conn.api.deleteLibraryLesson(id, confirmation)),
          } : undefined}
          locked={locked} open={open} palette={palette} scale={TEXT_SIZES[appearance.textSize]} /> :
          <Text style={styles.meta}>{offline ? 'No host settings were cached.' : 'Loading settings…'}</Text>}
      </> : section === 'prompts' ? <>
        {error !== '' && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
        {snapshot && <PromptSettings conn={conn} snapshot={snapshot} colors={palette} scale={TEXT_SIZES[appearance.textSize]}
          locked={locked} save={save} choosePromptFile={choosePromptFile} />}
      </> : section === 'appearance' ? <>
        <Row name="Theme" by={localBy('theme')} local>{(['light', 'dark', 'system'] as const).map((theme) =>
          <Button key={theme} label={theme[0]!.toUpperCase() + theme.slice(1)} active={appearance.theme === theme} act={() => change({ theme })} />)}</Row>
        <Row name="Text size" by={localBy('textSize')} local>{(Object.keys(TEXT_SIZES) as (keyof typeof TEXT_SIZES)[]).map((textSize) =>
          <Button key={textSize} label={textSize[0]!.toUpperCase() + textSize.slice(1)} active={appearance.textSize === textSize} act={() => change({ textSize })} />)}</Row>
        <Row name="Reduced motion" by={localBy('reducedMotion')} local>{toggle('Reduced motion', appearance.reducedMotion, (reducedMotion) => change({ reducedMotion }), false)}</Row>
        <Row name="Tutor annotation color" by={localBy('annotation')} local>{(Object.keys(ANNOTATION_INKS) as (keyof typeof ANNOTATION_INKS)[]).map((annotation) =>
          <Button key={annotation} label={ANNOTATION_INKS[annotation].label} active={appearance.annotation === annotation} act={() => change({ annotation })} />)}</Row>
        <View style={styles.preview}><Text style={styles.ink}>Tutor · The two rings cross at this point.</Text></View>
        {macShortcuts && captureShortcut
          ? <ClassroomAppearance split={appearance.split} mathKeyboard={appearance.mathKeyboard} shortcuts={macShortcuts}
            change={change} capture={captureShortcut} palette={palette} scale={TEXT_SIZES[appearance.textSize]} />
          : <Row name="Open Settings" local><Text style={styles.text}>⌘ ,</Text></Row>}
        <Button label="Reset appearance" act={() => change(macShortcuts ? DEFAULT_MAC_DEVICE_APPEARANCE : DEFAULT_APPEARANCE)} />
      </> : snapshot && route ? <>
        {error !== '' && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
        {!catalog.length && !snapshot.tutor.routing ? <View style={styles.panel}>
          <Text style={styles.label}>No model provider available</Text>
          <Text style={styles.text}>{snapshot.tutor.readiness.detail ?? 'Connect a model provider on the Mac host.'}</Text>
          <Button label="Sign in on the Mac" disabled={locked} act={() => setSetup(!setup)} />
        </View> : <>
          {snapshot.tutor.readiness.providers?.length ? snapshot.tutor.readiness.providers.map((provider) =>
            <View style={styles.row} key={provider.id}>
              <Label name={provider.label} scope="Host" by={provider.authenticated ? 'learner' : 'default'} />
              <Text style={styles.text}>{provider.available ? 'Available' : provider.authenticated ? 'Unavailable' : provider.installed ? 'Signed out' : 'Install required'}</Text>
              {!provider.authenticated && provider.loginCommand && <Button label="Sign in on the Mac" disabled={locked} act={() => setSetup(!setup)} />}
            </View>) : <Row name="Provider status"><Text style={styles.text}>{snapshot.tutor.readiness.detail ?? snapshot.tutor.readiness.provider ?? 'Local provider'}</Text></Row>}
          <Row name="Default tutor" by={by}>{catalog.filter((model) => model.classroom).map((model) =>
            <Button key={model.id} label={model.label} active={active === model.id} disabled={locked} act={() => void update(chooseDefaultTutor(route, model.id))} />)}</Row>
          <Row name="Auto routing" by={by}>{toggle('Auto routing', route.auto, (auto) => void update({ ...route, auto }), locked || !active)}</Row>
          <Row name="Background connections model" by={by}>
            <Button label="None" active={!route.backgroundModel} disabled={locked || !active} act={() => void update({ ...route, backgroundModel: null })} />
            {catalog.map((model) => <Button key={model.id} label={model.label} active={route.backgroundModel === model.id} disabled={locked || !active}
              act={() => void update({ ...route, backgroundModel: model.id })} />)}
          </Row>
          <Text style={styles.subheading}>Enabled models & consultation</Text>
          {catalog.map((model) => {
            const tutor = route.tutors.find((item) => item.modelId === model.id);
            const consultant = consultants.find((item) => item.modelId === model.id);
            const pick = { modelId: model.id, effort: null };
            const setEffort = (effort: string | null) => void update(withConsultants({
              ...route, tutors: route.tutors.map((item) => item === tutor ? { ...item, effort } : item),
            }, consultants.map((item) => item === consultant ? { ...item, effort } : item)));
            return <Row key={model.id} name={model.label} by={by}>
              {model.classroom && <Button label={tutor ? 'Enabled' : 'Enable'} active={!!tutor} disabled={locked || model.id === active}
                act={() => void update({ ...route, tutors: tutor ? route.tutors.filter((item) => item !== tutor) : [...route.tutors, pick] })} />}
              <Button label={consultant ? 'Consulted when needed' : 'Allow consultation'} active={!!consultant} disabled={locked || !active}
                act={() => void update(withConsultants(route, consultant ? consultants.filter((item) => item !== consultant) : [...consultants, tutor ?? pick]))} />
              {(tutor || consultant) && [null, ...model.efforts].map((effort) => <Button key={effort ?? 'default'}
                label={effort ?? 'Provider effort'} active={(tutor ?? consultant)?.effort === effort} disabled={locked} act={() => setEffort(effort)} />)}
            </Row>;
          })}
          <Text style={styles.subheading}>Fallback order</Text>
          {route.tutors.map((model, index) => <Row key={model.modelId} name={`${index + 1}. ${modelName(model.modelId)}`} by={by}>
            {index === 0 ? <Text style={styles.meta}>Default</Text> : <>
              <Button label="Move up" disabled={locked || index === 1} act={() => void update(moveFallback(route, index, index - 1))} />
              <Button label="Move down" disabled={locked || index === route.tutors.length - 1} act={() => void update(moveFallback(route, index, index + 1))} />
            </>}
          </Row>)}
          <Row name="Usage limit" by={by}>{toggle('Fallback on usage limit', route.fallbackOnUsageLimit ?? true, (fallbackOnUsageLimit) => void update({ ...route, fallbackOnUsageLimit }), locked || !active)}</Row>
          <Row name="Model unavailable" by={by}>{toggle('Fallback when model is unavailable', route.fallbackOnUnavailable ?? true, (fallbackOnUnavailable) => void update({ ...route, fallbackOnUnavailable }), locked || !active)}</Row>
          <Row name="Provider error" by={by}>{toggle('Fallback after provider error', route.fallbackOnProviderFailure, (fallbackOnProviderFailure) => void update({ ...route, fallbackOnProviderFailure }), locked || !active)}</Row>
          <Row name="Timeout" by={by}>{toggle('Fallback after timeout', route.fallbackOnTimeout ?? false, (fallbackOnTimeout) => void update({ ...route, fallbackOnTimeout }), locked || !active)}</Row>
          <Row name="Context overflow" by={by}>{toggle('Fallback on context overflow', route.fallbackOnContextOverflow ?? false, (fallbackOnContextOverflow) => void update({ ...route, fallbackOnContextOverflow }), locked || !active)}</Row>
          {snapshot.tutor.routing && <Button label="Reset routing" disabled={locked} act={() => void update({ tutors: [], consultant: null, auto: false, fallbackOnProviderFailure: false })} />}
          <Text style={styles.subheading}>Recent routes</Text>
          {!snapshot.routes.length && <Text style={styles.meta}>Routes appear after a turn with configured routing.</Text>}
          {snapshot.routes.map(({ turnId, route: chosen, title }) => <View key={turnId} style={styles.panel}>
            <Text style={styles.label}>{chosen.active.label} · {title}</Text>
            {chosen.switches.length ? chosen.switches.map((step, i) => <Text style={styles.text} key={i}>{handoffLabel(step.reason)} · {step.from.label} → {step.to.label}</Text>)
              : <Text style={styles.text}>{chosen.selectedBy === 'continuation' ? 'Continued with the active tutor' : 'Used the configured default tutor'}</Text>}
            {chosen.consultant && <Text style={styles.meta}>Consulted {chosen.consultant.label}</Text>}
          </View>)}
        </>}
        {setup && <View style={styles.panel}>
          <Text style={styles.text}>Connect a tutor provider on the Mac host, then check its status.</Text>
          {snapshot.tutor.readiness.providers?.map((provider) => provider.loginCommand && <Text style={styles.text} selectable key={provider.id}>{provider.loginCommand}</Text>)}
          <Button label="Check provider status" disabled={locked} act={() => void refresh()} />
        </View>}
      </> : <Text style={styles.meta}>{offline ? 'No host settings were cached.' : signedOut ? 'Sign in to view host settings.' : 'Loading settings…'}</Text>}
    </ScrollView>
  </View>;
}

function makeStyles(c: typeof colors, scale: number) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: c.canvas },
    nav: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12, borderBottomWidth: 1, borderColor: c.hairline },
    search: { borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 8, color: c.text, fontSize: 13 * scale, minWidth: 140 },
    content: { padding: 18, gap: 8 },
    heading: { color: c.text, fontWeight: '700', fontSize: 22 * scale, marginBottom: 8 },
    subheading: { color: c.text, fontWeight: '600', fontSize: 15 * scale, marginTop: 10 },
    banner: { backgroundColor: c.warnBg, padding: 10, gap: 7, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
    warning: { color: c.warnText, fontSize: 13 * scale },
    error: { color: c.errorText, fontSize: 13 * scale },
    button: { borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, alignSelf: 'flex-start', backgroundColor: c.canvas },
    selected: { backgroundColor: c.active },
    disabled: { opacity: 0.45 },
    text: { color: c.text, fontSize: 13 * scale },
    meta: { color: c.secondary, fontSize: 11 * scale },
    pill: { color: c.secondary, fontSize: 10 * scale, backgroundColor: c.subtle, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
    label: { color: c.text, fontWeight: '600', fontSize: 13 * scale },
    labels: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 },
    row: { gap: 7, borderBottomWidth: 1, borderColor: c.hairline, paddingBottom: 8 },
    panel: { gap: 6, backgroundColor: c.subtle, padding: 10, borderRadius: 6 },
    preview: { borderLeftWidth: 2, borderStyle: 'dashed', borderColor: c.tutorInk, padding: 8 },
    ink: { color: c.tutorInk, fontSize: 13 * scale },
  });
}
