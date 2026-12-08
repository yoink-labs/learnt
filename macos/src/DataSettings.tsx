import React, { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Linking, Modal, NativeModules, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import {
  hostDiagnosticLabels, HttpError, pairingTime, practicePending, lessonDeletionImpact, storageSize, type ConnectionRoute, type DevicesInfo, type HostDiagnostics, type LibraryData,
  type Lesson, type LessonDeletionPreview, type PairingOffer, type PairedDevice, type RouteCheck,
} from '@learnt/protocol';
import type { SettingsConnection } from './host';
import { practiceCacheLimits, practiceShelf, readPracticeCacheLimit, utf8Size, writePracticeCacheLimit, type PracticeCacheLimit } from './practiceStorage';
import type { colors } from './theme';

interface Props {
  conn: SettingsConnection | null;
  locked: boolean;
  palette: typeof colors;
  scale: number;
}

type Styles = ReturnType<typeof makeStyles>;
const manageHost = Platform.OS === 'macos';

function Button({ styles, label, act, disabled = false }: { styles: Styles; label: string; act: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    style={[styles.button, disabled && styles.disabled]} onPress={act}><Text style={styles.text}>{label}</Text></Pressable>;
}

function Card({ styles, title, children }: { styles: Styles; title: string; children: ReactNode }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.title}>{title}</Text>{children}</View>;
}

export function DeviceSettings({ conn, locked, palette, scale }: Props) {
  const styles = makeStyles(palette, scale);
  const [info, setInfo] = useState<DevicesInfo>();
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [target, setTarget] = useState<PairedDevice | null>(null);
  const [checks, setChecks] = useState<Partial<Record<ConnectionRoute, RouteCheck>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const api = conn?.api;

  const [diagnostics, setDiagnostics] = useState<HostDiagnostics>();
  const [diagnosticsMessage, setDiagnosticsMessage] = useState('');
  const [diagnosticsRetry, setDiagnosticsRetry] = useState(0);
  useEffect(() => {
    if (!api) return;
    let active = true;
    setDiagnostics(undefined);
    setDiagnosticsMessage('');
    void api.diagnostics().then((result) => {
      if (active) setDiagnostics(result);
    }, (failure: unknown) => {
      if (!active) return;
      setDiagnosticsMessage(failure instanceof HttpError && failure.status === 404
        ? 'This host does not provide diagnostics.' : 'Host readiness is unavailable.');
    });
    return () => { active = false; };
  }, [api, diagnosticsRetry, locked]);
  const readiness = diagnostics && hostDiagnosticLabels(diagnostics);

  useEffect(() => {
    if (!api || locked) return;
    let active = true;
    const refresh = async () => {
      if (pending.current) return;
      try {
        const next = await api.devices();
        if (!active || pending.current) return;
        setInfo(next);
        setOffer((previous) => previous && (next.pairing ?? (Date.parse(previous.expiresAt) <= Date.now() ? previous : null)));
      } catch (failure) {
        if (active && !pending.current) setError((failure as Error).message);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => { active = false; clearInterval(timer); };
  }, [api, locked]);

  async function run(action: () => Promise<void>) {
    if (locked || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) { setError((failure as Error).message); }
    finally { pending.current = false; setBusy(false); }
  }

  const pair = () => api && run(async () => setOffer(await api.createPairing()));
  const cancel = () => api && run(async () => { await api.cancelPairing(); setOffer(null); });
  const disabled = locked || busy;

  return <View style={styles.stack}>
    <Card styles={styles} title="Host readiness">
      {readiness ? <>
        <Text style={styles.text}>Host · {readiness.host}</Text>
        <Text style={styles.text}>Library database · {readiness.database}</Text>
        <Text style={styles.text}>Tutor provider · {readiness.provider}</Text>
      </> : <Text style={styles.meta}>{diagnosticsMessage || (api ? 'Checking host readiness…' : 'Connect to the Mac to check readiness.')}</Text>}
      <Button styles={styles} label="Refresh readiness" disabled={!api} act={() => setDiagnosticsRetry((value) => value + 1)} />
    </Card>
    {!info ? <Text style={styles.meta}>{locked ? 'Connect to the Mac to manage paired devices.' : 'Loading devices…'}</Text> : <>
      <Card styles={styles} title="Host Mac">
        <Text style={styles.text}>{info.hostName ?? 'Mac host'}</Text>
        <Text selectable style={styles.meta}>{info.fingerprint}</Text>
      </Card>
      <Card styles={styles} title="learnt account">
        <Text style={styles.text}>{info.routes?.some((route) => route.kind === 'Relay' && route.configured)
          ? 'This Mac is registered for relay.' : 'This Mac has no relay registration.'}</Text>
        {info.relayAccountUrl && <Button styles={styles} label="Open relay account"
          act={() => void run(async () => { await Linking.openURL(info.relayAccountUrl!); })} disabled={disabled} />}
      </Card>
      <Card styles={styles} title="Paired devices">
        {info.devices.length === 0 && <Text style={styles.meta}>No paired devices.</Text>}
        {info.devices.map((device) => <View key={device.id} style={styles.row}>
          <Text style={styles.text}>{device.name}</Text>
          <Text style={styles.meta}>{device.route ?? 'Disconnected'}{device.latencyMs === undefined ? '' : ` · ${device.latencyMs} ms`}</Text>
          {!!device.lastSeenAt && <Text style={styles.meta}>Last seen {new Date(device.lastSeenAt).toLocaleString()}</Text>}
          {target?.id === device.id ? <>
            <Text style={styles.text}>This will close the session on {device.name}. The device will need to pair again.</Text>
            <View style={styles.actions}>
              <Button styles={styles} label="Cancel" disabled={busy} act={() => setTarget(null)} />
              <Button styles={styles} label="Confirm revoke" disabled={disabled} act={() => api && void run(async () => {
                await api.revokeDevice(device.id); setTarget(null); setInfo(await api.devices());
              })} />
            </View>
          </> : <Button styles={styles} label={`Revoke ${device.name}`} disabled={disabled} act={() => setTarget(device)} />}
        </View>)}
        <Button styles={styles} label="Pair a device" disabled={disabled} act={() => void pair()} />
      </Card>
      <Card styles={styles} title="Connection routes">
        {info.routes?.map((route) => {
          const result = checks[route.kind];
          return <View style={styles.row} key={route.kind}>
            <View style={styles.actions}>
              <Text style={styles.text}>{route.kind}</Text>
              <Switch accessibilityLabel={`Enable ${route.kind} route`} value={route.configured && route.enabled}
                disabled={disabled || !route.configured} onValueChange={(enabled) => api && void run(async () => {
                  const { routes } = await api.setConnectionRoute(route.kind, enabled);
                  setInfo((previous) => previous && { ...previous, routes });
                  setChecks((previous) => ({ ...previous, [route.kind]: undefined }));
                })} />
            </View>
            <Text style={styles.meta}>{route.detail}{route.latencyMs !== undefined && ` · ${route.latencyMs} ms`}</Text>
            {route.addresses.map((address) => <Text key={address} selectable style={styles.meta}>{address}</Text>)}
            <Button styles={styles} label={`Test ${route.kind} connection`} disabled={disabled}
              act={() => api && void run(async () => {
                const check = await api.checkConnectionRoute(route.kind);
                setChecks((previous) => ({ ...previous, [route.kind]: check }));
              })} />
            {result && <Text accessibilityLiveRegion="polite" style={styles.meta}>
              {result.detail}{result.latencyMs === undefined ? '' : ` · ${result.latencyMs} ms`}
            </Text>}
          </View>;
        })}
      </Card>
    </>}
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!locked && offer && <NativePairing offer={offer} styles={styles} busy={busy} error={error} onClose={() => void cancel()} onNew={() => void pair()} />}
  </View>;
}

function NativePairing({ offer, styles, busy, error, onClose, onNew }: {
  offer: PairingOffer; styles: Styles; busy: boolean; error: string; onClose: () => void; onNew: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const expired = Date.parse(offer.expiresAt) <= now;
  const unit = offer.qr ? Math.floor(168 / (offer.qr.length + 8)) : 0;

  return <Modal transparent onRequestClose={onClose}>
    <View style={styles.shade}>
      <View style={styles.dialog} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={styles.title}>Pair a new device</Text>
        <Text style={styles.text}>Scan the QR code or enter the code in Pair with a Mac on your phone.</Text>
        <View style={styles.actions}>
          {!expired && offer.qr && <View accessible accessibilityRole="image" accessibilityLabel="Pairing QR code"
            style={{ backgroundColor: 'white', padding: unit * 4 }}>
            {offer.qr.map((row, index) => <View key={index} style={{ flexDirection: 'row' }}>
              {[...row].map((pixel, column) => <View key={column} style={{ width: unit, height: unit, backgroundColor: pixel === '1' ? 'black' : 'white' }} />)}
            </View>)}
          </View>}
          <View style={styles.stack}>
            {!expired && <Text selectable style={styles.title}>{offer.code}</Text>}
            <Text style={styles.meta}>{expired ? 'This code has expired.' : `Single use · expires in ${pairingTime(offer.expiresAt, now)}`}</Text>
            <Text style={styles.text}>{offer.hostName}</Text>
            <Text selectable style={styles.text}>{offer.fingerprint}</Text>
            {offer.urls.map((url) => <Text key={url} selectable style={styles.meta}>{url}</Text>)}
          </View>
        </View>
        <Text style={styles.text}>Confirm the same fingerprint on the phone before continuing.</Text>
        {!!error && <Text style={styles.error}>{error}</Text>}
        <View style={styles.actions}>
          <Button styles={styles} label="Cancel" disabled={busy} act={onClose} />
          {expired && <Button styles={styles} label="New code" disabled={busy} act={onNew} />}
        </View>
      </View>
    </View>
  </Modal>;
}

export function NativeLibraryData({ conn, locked, palette, scale, children, backupVersion, windowId }: Props & { children?: ReactNode; backupVersion?: number; windowId?: string }) {
  const styles = makeStyles(palette, scale);
  const [data, setData] = useState<LibraryData>();
  const [filtered, setFiltered] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [cacheLimit, setCacheLimit] = useState<PracticeCacheLimit>(500);
  const [preview, setPreview] = useState<LessonDeletionPreview>();
  const [showLessons, setShowLessons] = useState(false);
  const [message, setMessage] = useState('');
  const packs = useSyncExternalStore(practiceShelf.subscribe, practiceShelf.snapshot);
  const api = conn?.api;

  useEffect(() => {
    let active = true;
    const fail = (failure: Error) => { if (active) setError(failure.message); };
    void practiceShelf.load().catch(fail);
    void readPracticeCacheLimit().then((limit) => { if (active) setCacheLimit(limit); }, fail);
    if (manageHost && api && !locked) void Promise.all([api.libraryData(), api.lessons()]).then(([snapshot, result]) => {
      if (active) { setData(snapshot); setLessons(result.lessons); }
    }, fail);
    return () => { active = false; };
  }, [api, locked, backupVersion]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) {
      if (failure instanceof HttpError && failure.code === 'lesson_changed') setPreview(undefined);
      setError((failure as Error).message);
    }
    finally { setBusy(false); }
  }

  const categories = data ? [
    { title: 'Database', bytes: data.databaseBytes, color: '#6366f1' },
    { title: 'Images', bytes: data.imageBytes, color: '#0891b2' },
    { title: 'Other assets', bytes: data.otherAssetBytes, color: '#ca8a04' },
  ] : [];
  const total = categories.reduce((sum, item) => sum + item.bytes, 0);
  const unused = data?.assets.filter((asset) => !asset.references) ?? [];
  const assets = filtered ? unused : data?.assets ?? [];
  const pending = packs?.reduce((sum, pack) => sum + practicePending(pack), 0) ?? 0;

  return <View style={styles.stack}>
    {data && <Card styles={styles} title="Library location and storage">
      <Text selectable style={styles.text}>{data.location}</Text>
      <Text style={styles.title}>{storageSize(total)} in the active library</Text>
      <View style={styles.bar}>{categories.filter(({ bytes }) => bytes > 0).map(({ title, bytes, color }) =>
        <View key={title} style={{ flex: bytes / total, backgroundColor: color }} />)}</View>
      {data.lastBackup && <Text style={styles.meta}>Last backup · {new Date(data.lastBackup.createdAt).toLocaleString()} · {storageSize(data.lastBackup.size)}</Text>}
      <View style={styles.actions}>{categories.map(({ title, bytes }) =>
        <Text key={title} style={styles.meta}>{title} · {storageSize(bytes)}</Text>)}</View>
    </Card>}
    {children}
    {manageHost && <Card styles={styles} title="Library assets">
      {data ? <>
        <View style={styles.actions}>
          <Button styles={styles} label={`All (${data.assets.length})`} act={() => setFiltered(false)} disabled={!filtered} />
          <Button styles={styles} label={`Unreferenced (${unused.length})`} act={() => setFiltered(true)} disabled={filtered} />
        </View>
        {!assets.length && <Text style={styles.meta}>{filtered ? 'No unreferenced assets.' : 'No assets in this library.'}</Text>}
        {assets.map((asset) => <View key={asset.hash} style={styles.row}>
          <Text style={styles.text}>{asset.name} · {storageSize(asset.size)}</Text>
          <Text style={styles.meta}>{asset.references ? `${asset.references} references · ${asset.lessons.map(({ title }) => title).join(', ')}` : 'Unreferenced'}</Text>
        </View>)}
      </> : <Text style={styles.meta}>{locked ? 'Connect to the Mac to view library storage.' : 'Loading library assets…'}</Text>}
    </Card>}
    <Card styles={styles} title="This device’s downloads">
      <Text style={styles.text}>Download limit · {storageSize(cacheLimit * 1024 ** 2)}</Text>
      <View style={styles.actions}>{practiceCacheLimits.map((limit) =>
        <Button key={limit} styles={styles} label={storageSize(limit * 1024 ** 2)} disabled={busy || limit === cacheLimit}
          act={() => void run(async () => { await writePracticeCacheLimit(limit); setCacheLimit(limit); })} />)}</View>
      {packs === null ? <Text style={styles.meta}>Loading downloads…</Text> :
        packs.length === 0 ? <Text style={styles.meta}>No downloads on this device. Open Offline practice to download questions.</Text> :
          packs.map((pack) => <View key={pack.download.id} style={styles.row}>
            <Text style={styles.text}>{pack.download.goal} · {storageSize(utf8Size(JSON.stringify(pack)))}</Text>
            <Text style={styles.meta}>{pack.download.questions.length} questions</Text>
            <Button styles={styles} label="Remove" disabled={busy || practicePending(pack) > 0}
              act={() => void run(() => practiceShelf.remove(pack.download.id))} />
            {practicePending(pack) > 0 && <Text style={styles.meta}>Sync the saved answers before removing this download.</Text>}
          </View>)}
    </Card>
    <Card styles={styles} title="Pending uploads">
      <Text style={styles.text}>{packs === null ? 'Checking this device…' : `${pending} pending on this device`}</Text>
      {pending > 0 && <Button styles={styles} label="Retry uploads" disabled={!api || locked || busy}
        act={() => api && void run(() => practiceShelf.sync(async () => (await api.session()).fingerprint, api.practiceUpload))} />}
    </Card>
    {manageHost && <>
    <Card styles={styles} title="Export library">
      <Text style={styles.text}>Save current lesson text, notebook passages, canvas diagrams and their stored images in a ZIP archive.</Text>
      <Button styles={styles} label="Export ZIP" disabled={locked || busy || !conn || !windowId} act={() => conn && windowId && void run(async () => {
        const path: string | null = await NativeModules.LearntLaunch.exportLibrary(conn.hostUrl, windowId);
        if (path) setMessage('Library export saved.');
      })} />
    </Card>
    <Card styles={styles} title="Model provider context">
      <Text style={styles.text}>A tutor request can include messages, selected lesson material, relevant learning evidence and images you attach. Provider requests exclude full library backups and pairing credentials.</Text>
    </Card>
    <Card styles={styles} title="Delete data">
      <Text style={styles.text}>Preview a lesson before permanently deleting it. Stored image files stay available to other lessons.</Text>
      <Button styles={styles} label={showLessons ? 'Hide lessons' : 'Choose a lesson'} disabled={locked || busy || !lessons.length}
        act={() => { setShowLessons(!showLessons); setPreview(undefined); }} />
      {showLessons && !preview && lessons.map((lesson) => <Button key={lesson.id} styles={styles} label={`Preview ${lesson.title}`}
        disabled={locked || busy} act={() => api && void run(async () => {
          setMessage('');
          setPreview(await api.lessonDeletionPreview(lesson.id));
        })} />)}
      {preview && <View style={styles.row}>
        <Text style={styles.title}>{preview.title}</Text>
        <Text style={styles.meta}>{lessonDeletionImpact(preview)}</Text>
        {preview.blocked && <Text style={styles.text}>{preview.blocked}</Text>}
        <View style={styles.actions}>
          <Button styles={styles} label="Cancel preview" disabled={busy} act={() => setPreview(undefined)} />
          {!preview.blocked && <Button styles={styles} label="Permanently delete lesson" disabled={locked || busy}
            act={() => api && void run(async () => {
              await api.deleteLibraryLesson(preview.id, preview.confirmation);
              setMessage(`Deleted ${preview.title}.`);
              setShowLessons(false);
              setPreview(undefined);
              const [snapshot, result] = await Promise.all([api.libraryData(), api.lessons()]);
              setData(snapshot);
              setLessons(result.lessons);
            })} />}
        </View>
      </View>}
    </Card>
    </>}
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.text}>{message}</Text>}
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function makeStyles(c: typeof colors, scale: number) {
  return StyleSheet.create({
    stack: { gap: 12 },
    card: { padding: 14, gap: 8, borderWidth: 1, borderColor: c.hairline, borderRadius: 8 },
    row: { paddingVertical: 8, gap: 5, borderTopWidth: 1, borderColor: c.hairline },
    title: { color: c.text, fontWeight: '700', fontSize: 15 * scale },
    text: { color: c.text, fontSize: 13 * scale },
    meta: { color: c.secondary, fontSize: 12 * scale },
    error: { color: c.errorText, fontSize: 13 * scale },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' },
    button: { alignSelf: 'flex-start', borderColor: c.border, borderWidth: 1, borderRadius: 5, paddingHorizontal: 9, paddingVertical: 5 },
    disabled: { opacity: 0.5 },
    bar: { flexDirection: 'row', minHeight: 9, overflow: 'hidden', borderRadius: 5 },
    shade: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0008', padding: 18 },
    dialog: { gap: 14, padding: 20, width: '100%', maxWidth: 520, borderRadius: 12, backgroundColor: c.canvas },
  });
}
