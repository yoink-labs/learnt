import React, { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, type PairedHost, type RemoteClient } from '@learnt/protocol';
import type { Session } from '../App.ios';
import { colors } from '../theme';
import { clearEnrollment, enrollRelay } from './relay';

export function RouteControl({ remote }: { remote: RemoteClient }) {
  const [status, setStatus] = useState(() => ({ route: remote.route, issue: remote.connectionIssue }));
  useEffect(() => {
    const update = () => setStatus({ route: remote.route, issue: remote.connectionIssue });
    update();
    return remote.subscribe(update);
  }, [remote]);
  const label = status.route ? `Connected via ${status.route}` : status.issue ?? 'Connecting to Mac…';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} testID="route-status"
      disabled={remote.routes.length < 2}
      onPress={() => Alert.alert('Connection route', 'The phone can use another route if this one is unavailable.', [
        { text: 'Automatic', onPress: () => remote.select(null) },
        ...remote.routes.map((kind) => ({ text: kind, onPress: () => remote.select(kind) })),
        { text: 'Cancel', style: 'cancel' },
      ])}>
      <Text style={styles.route}>{label}</Text>
    </Pressable>
  );
}

export function RelaySetup({ session, onRelay }: { session: Session; onRelay: (paired: PairedHost) => Promise<void> }) {
  const [shown, setShown] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!session.paired.remote?.relay || session.paired.relay) return null;
  const submit = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onRelay(await enrollRelay(session.paired, session.conn, code));
      await clearEnrollment(session.paired.deviceId);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.setup}>
      <Pressable accessibilityRole="button" onPress={() => setShown(!shown)} disabled={busy}>
        <Text style={styles.action}>{shown ? 'Close relay setup' : 'Set up relay'}</Text>
      </Pressable>
      {shown && (
        <>
          <Text style={styles.route}>Generate an iPhone setup code on the relay account page.</Text>
          <TextInput accessibilityLabel="iPhone setup code" placeholder="Setup code" secureTextEntry
            style={styles.input} autoCapitalize="none" autoCorrect={false} value={code}
            onChangeText={setCode} editable={!busy} />
          <Pressable accessibilityRole="button" onPress={() => void submit()} disabled={busy || !code.trim()}>
            <Text style={styles.action}>{busy ? 'Connecting…' : 'Connect relay'}</Text>
          </Pressable>
          {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  route: { fontSize: 13, color: colors.secondary },
  setup: { gap: 8, alignItems: 'flex-start' },
  action: { fontSize: 14, fontWeight: '600', color: colors.primary, paddingVertical: 6 },
  input: { alignSelf: 'stretch', color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 9 },
  error: { fontSize: 14, color: colors.errorText },
});
