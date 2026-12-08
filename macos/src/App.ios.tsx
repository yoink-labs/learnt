/**
 * learnt on iOS (S26): the same React Native app as the Mac client, at phone width. Pair with the Mac, then
 * Home (curiosity prompt, Continue, lessons) and the classroom chat.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { DEFAULT_APPEARANCE, parseDeviceAppearance, parsePairingLink, TEXT_SIZES, type PairedHost, type PairingLink, type TutorInfo } from '@learnt/protocol';
import { check, clearPaired, connection, loadPaired, phoneClientId, savePaired, type PhoneConnection } from './phone/connection';
import { PairScreen } from './phone/PairScreen';
import { HomeScreen } from './phone/HomeScreen';
import { LessonScreen } from './phone/LessonScreen';
import { StudySharingScreen } from './phone/StudySharingScreen';
import { syncPracticeInBackground } from './practiceStorage';
import { PracticeView } from './PracticeView';
import { Settings } from './Settings';
import { getJson, setJson } from './phone/store';
import { colors } from './theme';

export interface Session {
  paired: PairedHost;
  conn: PhoneConnection;
  clientId: string;
  demo: boolean;
  tutor: TutorInfo | null;
}

type Phase =
  | { kind: 'starting' }
  | { kind: 'unpaired'; message: string | null }
  | { kind: 'unreachable'; message: string; paired: PairedHost }
  | { kind: 'connected'; session: Session };

export default function App() {
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const [link, setLink] = useState<PairingLink | null>(null);
  const [practice, setPractice] = useState(false);
  const [study, setStudy] = useState(false);
  const [lessonId, setLessonId] = useState<string | null>(null);
  const [messageId, setMessageId] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appearance, setAppearance] = useState(DEFAULT_APPEARANCE);
  const openLesson = (id: string, message?: string) => {
    setLessonId(id);
    setMessageId(message);
    setSettingsOpen(false);
  };
  useEffect(() => { void getJson<unknown>('learnt.appearance').then((saved) => {
    if (saved) setAppearance(parseDeviceAppearance(saved));
  }).catch(() => {}); }, []);

  const connect = useCallback(async (paired: PairedHost | null) => {
    if (!paired) return setPhase({ kind: 'unpaired', message: null });
    const conn = connection(paired);
    const result = await check(paired, conn);
    if (result.kind === 'connected') {
      const clientId = await phoneClientId();
      const tutor = await conn.api.tutor().catch(() => null);
      setPhase({ kind: 'connected', session: { paired, conn, clientId, demo: result.session.demo, tutor } });
    } else if (result.kind === 'unreachable') {
      conn.remote?.close();
      setPhase({ kind: 'unreachable', message: result.message, paired });
    } else {
      conn.remote?.close();
      await clearPaired();
      setPhase({ kind: 'unpaired', message: result.message });
    }
  }, []);

  useEffect(() => {
    void loadPaired().then(connect);
    const take = (url: string | null) => {
      const parsed = url ? parsePairingLink(url) : null;
      if (parsed) setLink(parsed);
    };
    void Linking.getInitialURL().then(take);
    const sub = Linking.addEventListener('url', (e) => take(e.url));
    return () => sub.remove();
  }, [connect]);

  const remote = phase.kind === 'connected' ? phase.session.conn.remote : undefined;
  useEffect(() => () => remote?.close(), [remote]);

  const saveRelay = async (paired: PairedHost) => {
    await savePaired(paired);
    await connect(paired);
  };

  const revoked = useCallback(() => {
    void clearPaired();
    setLessonId(null);
    setStudy(false);
    setSettingsOpen(false);
    setPhase({ kind: 'unpaired', message: "This phone's pairing was revoked on the Mac. Pair it again to continue." });
  }, []);

  useEffect(() => remote?.subscribe(() => {
    if (remote.isRevoked) revoked();
  }), [remote, revoked]);

  const unpair = useCallback((message: string | null) => {
    void clearPaired();
    setLessonId(null);
    setStudy(false);
    setSettingsOpen(false);
    setPhase({ kind: 'unpaired', message });
  }, []);

  const api = phase.kind === 'connected' ? phase.session.conn.api : undefined;
  const hostKey = phase.kind === 'connected' ? phase.session.paired.fingerprint : undefined;
  const settingsConn = useMemo(() => (api && hostKey ? { api, hostUrl: hostKey } : null), [api, hostKey]);
  useEffect(() => {
    if (api && !practice) return syncPracticeInBackground(api);
  }, [api, practice]);
  // Offline practice while the Mac is unreachable keeps one connection, closed when it is no longer shown.
  const offlinePaired = practice && phase.kind === 'unreachable' ? phase.paired : null;
  const offline = useMemo(() => (offlinePaired ? connection(offlinePaired) : null), [offlinePaired]);
  useEffect(() => () => offline?.remote?.close(), [offline]);

  const practiceEntry = <Pressable accessibilityRole="button" style={styles.practiceEntry} onPress={() => setPractice(true)}>
    <Text style={styles.link}>Offline practice</Text>
  </Pressable>;
  let body: React.ReactNode;
  if (phase.kind === 'starting' && !practice) {
    body = (
      <View style={styles.center}>
        {practiceEntry}
        <ActivityIndicator />
        <Text style={styles.muted}>Connecting to learnt…</Text>
      </View>
    );
  } else if (practice && !link) {
    const paired = phase.kind === 'connected' ? phase.session.paired : phase.kind === 'unreachable' ? phase.paired : null;
    body = <PracticeView api={phase.kind === 'connected' ? phase.session.conn.api : offline?.api}
      fingerprint={paired?.fingerprint} onClose={() => setPractice(false)}
      onPair={phase.kind === 'starting' ? undefined : () => { setPractice(false); unpair('Pair with the same Mac to upload the practice answers saved on this phone.'); }} />;
  } else if (phase.kind === 'unpaired' || phase.kind === 'starting' || link) {
    body = (
      <>{practiceEntry}<PairScreen
        message={phase.kind === 'unpaired' ? phase.message : null}
        link={link}
        onPaired={(paired) => {
          setLink(null);
          setLessonId(null);
          setStudy(false);
          setSettingsOpen(false);
          setPhase({ kind: 'starting' });
          void connect(paired);
        }}
        onCancel={phase.kind !== 'unpaired' ? () => setLink(null) : undefined}
      /></>
    );
  } else if (phase.kind === 'unreachable') {
    body = <>{practiceEntry}<Unreachable message={phase.message} onRetry={() => connect(phase.paired)} onUnpair={() => unpair(null)} /></>;
  } else if (settingsOpen) {
    body = <>
      <Pressable accessibilityRole="button" onPress={() => setSettingsOpen(false)}><Text style={styles.link}>‹ Home</Text></Pressable>
      <Settings conn={settingsConn} appearance={appearance} colors={colors} open={openLesson} change={(patch) => {
        const next = { ...appearance, ...patch };
        setAppearance(next);
        void setJson('learnt.appearance', next).catch(() => {});
      }} />
    </>;
  } else if (lessonId) {
    body = <LessonScreen key={lessonId + (messageId ?? '')} session={phase.session} lessonId={lessonId} messageId={messageId}
      onBack={() => setLessonId(null)} onOpenLesson={openLesson} onRevoked={revoked} />;
  } else if (study) {
    body = <StudySharingScreen conn={phase.session.conn} scale={TEXT_SIZES[appearance.textSize]} onBack={() => setStudy(false)} onRevoked={revoked} />;
  } else {
    body = <>{practiceEntry}<HomeScreen session={phase.session} onOpen={openLesson} onSettings={() => setSettingsOpen(true)}
      onStudy={() => setStudy(true)} onRevoked={revoked} onUnpair={unpair} onRelay={saveRelay} /></>;
  }
  return <SafeAreaView style={styles.root}>{body}</SafeAreaView>;
}

function Unreachable({ message, onRetry, onUnpair }: { message: string; onRetry: () => Promise<void>; onUnpair: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <View style={styles.center} testID="unreachable">
      <Text style={styles.heading}>Mac unreachable</Text>
      <Text style={styles.muted}>{message}</Text>
      <Pressable
        style={styles.primary}
        accessibilityRole="button"
        testID="retry-connection"
        disabled={busy}
        onPress={() => {
          setBusy(true);
          void onRetry().finally(() => setBusy(false));
        }}>
        <Text style={styles.primaryText}>{busy ? 'Retrying…' : 'Retry connection'}</Text>
      </Pressable>
      <Pressable disabled={busy} onPress={onUnpair} accessibilityRole="button">
        <Text style={styles.link}>Pair with another Mac</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  practiceEntry: { alignSelf: 'flex-end', paddingHorizontal: 14 },
  root: { flex: 1, backgroundColor: colors.canvas },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  heading: { fontSize: 22, fontWeight: '600', color: colors.text },
  muted: { color: colors.secondary, fontSize: 15, textAlign: 'center' },
  primary: { backgroundColor: colors.primary, borderRadius: 10, paddingHorizontal: 18, paddingVertical: 11 },
  primaryText: { color: colors.onPrimary, fontSize: 16, fontWeight: '600' },
  link: { color: colors.secondary, fontSize: 15, padding: 8 },
});
