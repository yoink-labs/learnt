import React, { useEffect, useRef, useState } from 'react';
import { NativeModules, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorText, type PersonalBackupPreview, type RestoredLibrary, type SavedPersonalBackup } from '@learnt/protocol';
import type { SettingsConnection } from './host';
import type { colors } from './theme';
import { saveLocalLessonDrafts } from './useLessonDraft';

interface Props {
  conn: SettingsConnection | null;
  locked: boolean;
  palette: typeof colors;
  scale: number;
  available: boolean;
  restoredTitle: string | null;
  onOpen: (directory: string, title: string) => Promise<void>;
  onReturn: () => Promise<void>;
  onReturnToLesson?: () => void;
  onSaved?: () => void;
}

const native = NativeModules.LearntLaunch;
const date = (value: string) => new Date(value).toLocaleString();

export function LibraryBackup({ conn, locked, palette, scale, available, restoredTitle, onOpen, onReturn, onReturnToLesson, onSaved }: Props) {
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState('');
  const [saved, setSaved] = useState<SavedPersonalBackup>();
  const [candidate, setCandidate] = useState<{ path: string; preview: PersonalBackupPreview }>();
  const [libraries, setLibraries] = useState<RestoredLibrary[]>([]);
  const pending = useRef(false);
  const styles = makeStyles(palette, scale);
  const unavailable = locked || !conn || !!busy;

  useEffect(() => {
    if (!available || !conn || locked || restoredTitle) return;
    let active = true;
    void conn.api.restoredLibraries().then(({ libraries }) => {
      if (active) setLibraries(libraries);
    }, (err: unknown) => { if (active) setFailure(errorText(err)); });
    return () => { active = false; };
  }, [available, conn, locked, restoredTitle]);

  async function run(status: string, work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(status);
    setFailure('');
    try {
      await work();
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      pending.current = false;
      setBusy('');
    }
  }

  const save = () => conn && run('Saving personal backup…', async () => {
    const path: string | null = await native.choosePersonalBackup(true);
    if (!path) return;
    await saveLocalLessonDrafts(conn);
    setSaved(await conn.api.savePersonalBackup(path));
    onSaved?.();
  });

  const choose = () => conn && run('Validating personal backup…', async () => {
    const path: string | null = await native.choosePersonalBackup(false);
    if (!path) return;
    setCandidate(undefined);
    const { preview } = await conn.api.previewPersonalBackup(path);
    setCandidate({ path, preview });
  });

  const restore = () => conn && candidate && run('Opening separate library…', async () => {
    await saveLocalLessonDrafts(conn);
    const { dataDir } = await conn.api.restorePersonalBackup(candidate.path, candidate.preview.fingerprint);
    await onOpen(dataDir, candidate.preview.title);
    setCandidate(undefined);
  });

  const button = (label: string, act: () => void, disabled: boolean, primary = false) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
      style={[styles.button, primary && styles.primary, disabled && styles.disabled]} onPress={act}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>;

  return <View style={styles.stack}>
    <View style={styles.card}>
      <Text style={styles.title}>Personal backups</Text>
      <Text style={styles.text}>A personal backup includes private learning history, notebook revisions, canvas assets, attempts and library preferences. Sign-ins, device pairings and device downloads stay on their respective devices.</Text>
      {available ? <>
        <Text style={styles.meta}>Your backup includes committed edits and saves local message drafts first. Save any canvas or notebook edits in the lesson before backing up or switching libraries.</Text>
        {onReturnToLesson && button('Return to lesson', onReturnToLesson, !!busy)}
        <View style={styles.actions}>
          {button('Back up library', () => void save(), unavailable, true)}
          {restoredTitle
            ? button('Return to original library', () => void run('Returning to the original library…', onReturn), !!busy)
            : button('Open backup', () => void choose(), unavailable)}
        </View>
        {busy !== '' && <Text accessibilityRole="alert" style={styles.meta}>{busy}</Text>}
        {failure !== '' && <Text accessibilityRole="alert" style={styles.error}>{failure}</Text>}
        {saved && <View style={styles.details}>
          <Text style={styles.title}>Backup saved</Text>
          <Text style={styles.text}>{saved.path}</Text>
          <Text style={styles.meta}>{date(saved.createdAt)} · Includes committed edits at the time of the snapshot</Text>
        </View>}
      </> : <Text style={styles.meta}>Open the packaged Mac app to save and restore personal backups.</Text>}
    </View>
    {candidate && <View style={styles.card}>
      <Text style={styles.title}>{candidate.preview.title}</Text>
      <Text style={styles.text}>Validated personal backup</Text>
      <Text style={styles.meta}>{date(candidate.preview.createdAt)} · {candidate.preview.lessonCount} {candidate.preview.lessonCount === 1 ? 'lesson' : 'lessons'}</Text>
      <Text style={styles.text}>Open a separate copy of this library. You can return to your original library from Settings.</Text>
      <View style={styles.actions}>
        {button('Open separate library', () => void restore(), unavailable, true)}
        {button('Cancel', () => setCandidate(undefined), !!busy)}
      </View>
    </View>}
    {libraries.length > 0 && !candidate && <View style={styles.card}>
      <Text style={styles.title}>Restored libraries</Text>
      {libraries.map((library) => <View key={library.dataDir} style={styles.details}>
        <Text style={styles.text}>{library.title}</Text>
        <Text style={styles.meta}>Restored {date(library.restoredAt)}</Text>
        <View style={styles.actions}>{button('Open ' + library.title, () => void run('Opening separate library…', async () => {
          if (!conn) return;
          await saveLocalLessonDrafts(conn);
          await onOpen(library.dataDir, library.title);
        }), unavailable)}</View>
      </View>)}
    </View>}
  </View>;
}

function makeStyles(palette: typeof colors, scale: number) {
  return StyleSheet.create({
    stack: { gap: 14 },
    card: { gap: 12, padding: 16, borderWidth: 1, borderColor: palette.hairline, borderRadius: 10, alignItems: 'flex-start' },
    details: { gap: 4, alignSelf: 'stretch', borderTopWidth: 1, borderTopColor: palette.hairline, paddingTop: 12 },
    title: { color: palette.text, fontSize: 15 * scale, fontWeight: '600' },
    text: { color: palette.text, fontSize: 13 * scale, lineHeight: 19 * scale },
    meta: { color: palette.secondary, fontSize: 12 * scale, lineHeight: 18 * scale },
    error: { color: palette.errorText, fontSize: 13 * scale },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    button: { borderWidth: 1, borderColor: palette.hairline, borderRadius: 6, paddingVertical: 7, paddingHorizontal: 11 },
    primary: { backgroundColor: palette.active },
    buttonText: { color: palette.text, fontSize: 13 * scale, fontWeight: '500' },
    disabled: { opacity: 0.55 },
  });
}
