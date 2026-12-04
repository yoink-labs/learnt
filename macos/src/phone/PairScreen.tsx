/**
 * S25 on the phone: enter the Mac's address and the single-use code from Devices › Pair a phone (or open its
 * learnt:// link). A typed code shows the Mac's fingerprint to compare before anything is saved; a link's
 * fingerprint is checked automatically.
 */
import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, normalizeHostUrl, normalizePairingCode, type PairedHost, type PairingLink } from '@learnt/protocol';
import { exchangeCode, savePaired, type PendingPairing } from './connection';
import { colors } from '../theme';

interface Props {
  message: string | null;
  link: PairingLink | null;
  onPaired: (host: PairedHost) => void;
  /** Already paired: a new link offers to switch Macs. */
  onCancel?: () => void;
}

export function PairScreen({ message, link, onPaired, onCancel }: Props) {
  const [host, setHost] = useState('http://127.0.0.1:8765');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPairing | null>(null);

  const finish = async (p: PendingPairing) => {
    try {
      await savePaired(p.host);
      onPaired(p.host);
    } catch (err) {
      setError(`Couldn't save the pairing on this phone: ${errorText(err)}`);
    }
  };

  const pair = async (baseRaw: string, codeRaw: string, fingerprint: string | null) => {
    const base = normalizeHostUrl(baseRaw);
    if (!base || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await exchangeCode(base, codeRaw, fingerprint);
      if (result.verifiedByLink) await finish(result);
      else setPending(result);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!link) return;
    if (link.host) setHost(link.host);
    setCode(link.code);
    if (link.host) void pair(link.host, link.code, link.fingerprint);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link]);

  const canPair = !busy && normalizePairingCode(code).length > 0 && normalizeHostUrl(host) !== null;

  const submit = () => {
    if (!canPair) return;
    const fingerprint = link && normalizePairingCode(code) === normalizePairingCode(link.code) ? link.fingerprint : null;
    void pair(host, code, fingerprint);
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.root}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.brand} accessibilityRole="header">learnt</Text>
        {message && (
          <Text style={styles.warning} testID="pair-message">
            {message}
          </Text>
        )}
        {pending ? (
          <View style={styles.card} testID="pair-confirm-card">
            <Text style={styles.cardTitle}>{pending.verifiedByLink ? 'Fingerprint verified' : 'Confirm the fingerprint'}</Text>
            <Text style={styles.label}>Mac</Text>
            <Text style={styles.value}>{pending.host.hostName ?? pending.host.baseUrl}</Text>
            <Text style={styles.label}>Fingerprint</Text>
            <Text style={styles.fingerprint} testID="pair-fingerprint" selectable>
              {pending.host.fingerprint}
            </Text>
            <Text style={styles.help}>
              Check that the Mac shows the same fingerprint under Devices. If it doesn't, cancel: another computer answered.
            </Text>
            {error && <Text style={styles.error} testID="pair-error">{error}</Text>}
            <Pressable style={styles.primary} onPress={() => void finish(pending)} accessibilityRole="button" testID="pair-confirm">
              <Text style={styles.primaryText}>It matches — finish pairing</Text>
            </Pressable>
            <Pressable onPress={() => setPending(null)} accessibilityRole="button">
              <Text style={styles.link}>Cancel</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Pair with your Mac</Text>
            <Text style={styles.label}>Mac address</Text>
            <TextInput
              style={styles.input}
              value={host}
              onChangeText={setHost}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              accessibilityLabel="Mac address"
              testID="pair-host"
            />
            <Text style={styles.label}>Pairing code</Text>
            <TextInput
              style={[styles.input, styles.code]}
              value={code}
              onChangeText={setCode}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="XXXX-XXXX"
              placeholderTextColor={colors.tertiary}
              accessibilityLabel="Pairing code"
              testID="pair-code"
              onSubmitEditing={submit}
            />
            <Text style={styles.help}>
              On the Mac, open learnt › Devices › Pair a phone. Codes work once and expire after 5 minutes.
            </Text>
            {error && (
              <Text style={styles.error} testID="pair-error">
                {error}
              </Text>
            )}
            <Pressable
              style={[styles.primary, !canPair && styles.disabled]}
              disabled={!canPair}
              onPress={submit}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canPair }}
              testID="pair-button">
              <Text style={styles.primaryText}>{busy ? 'Pairing…' : 'Pair'}</Text>
            </Pressable>
            {onCancel && (
              <Pressable disabled={busy} onPress={onCancel} accessibilityRole="button">
                <Text style={styles.link}>Keep the current Mac</Text>
              </Pressable>
            )}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 20, gap: 16 },
  brand: { fontSize: 34, fontWeight: '700', color: colors.text, marginTop: 12 },
  warning: { backgroundColor: colors.warnBg, color: colors.warnText, padding: 12, borderRadius: 10, fontSize: 15 },
  card: { backgroundColor: colors.subtle, borderRadius: 14, padding: 16, gap: 8 },
  cardTitle: { fontSize: 17, fontWeight: '600', color: colors.text, marginBottom: 4 },
  label: { fontSize: 13, color: colors.secondary, marginTop: 4 },
  value: { fontSize: 16, color: colors.text },
  fingerprint: { fontSize: 18, fontFamily: 'Menlo', color: colors.text, letterSpacing: 1 },
  input: { backgroundColor: colors.canvas, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: colors.text },
  code: { fontFamily: 'Menlo', fontSize: 20, letterSpacing: 2 },
  help: { fontSize: 13, color: colors.tertiary },
  error: { color: colors.errorText, fontSize: 14 },
  primary: { backgroundColor: colors.primary, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 8 },
  primaryText: { color: colors.onPrimary, fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  link: { color: colors.secondary, fontSize: 15, textAlign: 'center', padding: 8 },
});
