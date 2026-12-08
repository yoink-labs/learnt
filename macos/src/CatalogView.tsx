import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { HttpError, newCommandId, type HostApi, type PackagePermission, type PackagePreview, type PackageSummary } from '@learnt/protocol';
import type { colors as themeColors } from './theme';

const permissionNames: Record<PackagePermission, string> = {
  read_activity: 'Read the activity’s position and content',
  run_engine: 'Run its declared engine on the host',
};
const dependencyStatus = { installed: 'Installed', available: 'Ready to install', unavailable: 'Unavailable' };
const releaseKey = ({ id, version }: PackageSummary) => `${id}/${version}`;

type CatalogApi = Pick<HostApi, 'catalog' | 'previewPackage' | 'installPackage'>;
type Styles = ReturnType<typeof makeStyles>;
type Result<T> = { value: T } | { error: string };

export function CatalogView({ api, colors, scale, onInstalled }: {
  api: CatalogApi; colors: typeof themeColors; scale: number; onInstalled(): void;
}) {
  const [catalog, setCatalog] = useState<Result<PackageSummary[]>>();
  const [selected, setSelected] = useState<PackageSummary>();
  const [retry, setRetry] = useState(0);
  const styles = makeStyles(colors, scale);

  useEffect(() => {
    let active = true;
    api.catalog().then(
      ({ packages }) => { if (active) setCatalog({ value: packages.filter((pack) => pack.kind === 'lesson-pack') }); },
      (error: Error) => { if (active) setCatalog({ error: error.message }); },
    );
    return () => { active = false; };
  }, [api, retry]);

  return (
    <View style={styles.root} testID="catalog-view">
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.heading}>Catalog</Text>
        {selected && <Pressable accessibilityRole="button" style={styles.button} onPress={() => setSelected(undefined)}>
          <Text style={styles.action}>Back to lesson packs</Text>
        </Pressable>}
      </View>
      {selected ? <PackPreview key={releaseKey(selected)} api={api} pack={selected} styles={styles} onInstalled={onInstalled} /> : (
        <ScrollView contentContainerStyle={styles.content}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Curated lesson packs</Text>
          {!catalog ? <Text style={styles.meta}>Loading lesson packs…</Text> : 'error' in catalog ? (
            <LoadError message={catalog.error} action="Retry loading catalog" styles={styles} onRetry={() => {
              setCatalog(undefined);
              setRetry((attempt) => attempt + 1);
            }} />
          ) : catalog.value.length ? catalog.value.map((pack) => (
            <Pressable key={releaseKey(pack)} accessibilityRole="button"
              accessibilityLabel={`Preview ${pack.title}, version ${pack.version}, by ${pack.author}`}
              style={styles.pack} onPress={() => setSelected(pack)}>
              <Text style={styles.label}>{pack.title}</Text>
              <Text style={styles.meta}>{pack.author} · v{pack.version}</Text>
              <Text style={styles.body}>{pack.description}</Text>
            </Pressable>
          )) : <Text style={styles.meta}>No curated lesson packs available.</Text>}
        </ScrollView>
      )}
    </View>
  );
}

function PackPreview({ api, pack, styles, onInstalled }: {
  api: CatalogApi; pack: PackageSummary; styles: Styles; onInstalled(): void;
}) {
  const [result, setResult] = useState<Result<{ preview: PackagePreview; commandId: string }>>();
  const [retry, setRetry] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string>();
  const [needsReview, setNeedsReview] = useState(false);
  const pending = useRef(false);
  const source = { type: 'catalog', kind: 'lesson-pack', id: pack.id, version: pack.version } as const;

  useEffect(() => {
    let active = true;
    api.previewPackage({ type: 'catalog', kind: 'lesson-pack', id: pack.id, version: pack.version }).then(
      (preview) => { if (active) setResult({ value: { preview, commandId: newCommandId() } }); },
      (error: Error) => { if (active) setResult({ error: error.message }); },
    );
    return () => { active = false; };
  }, [api, pack, retry]);

  const selection = result && 'value' in result ? result.value : undefined;
  const preview = selection?.preview;
  const manifest = preview?.manifest ?? pack;
  const installed = preview?.installedVersion === manifest.version;
  const requiresInstallation = preview?.dependencies.some(({ status }) => status !== 'installed');
  const canInstall = preview?.manifest.kind === 'lesson-pack' && !installed && !requiresInstallation && !preview.issues.length;

  function reloadPreview() {
    setResult(undefined);
    setInstallError(undefined);
    setNeedsReview(false);
    setRetry((attempt) => attempt + 1);
  }

  async function install() {
    if (!selection || !canInstall || needsReview || pending.current) return;
    pending.current = true;
    setInstalling(true);
    setInstallError(undefined);
    try {
      const receipt = await api.installPackage({
        kind: 'package.install', source, commandId: selection.commandId, previewToken: selection.preview.token,
      });
      const saved = receipt.result.installed.find(({ manifest }) => manifest.kind === 'lesson-pack' && manifest.id === pack.id);
      if (!saved) throw new Error('The host did not confirm the installation.');
      setResult({ value: { ...selection, preview: { ...selection.preview, installedVersion: saved.manifest.version } } });
      onInstalled();
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error));
      setNeedsReview(error instanceof HttpError && error.code === 'package_preview_changed');
    } finally {
      pending.current = false;
      setInstalling(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.content} testID="catalog-pack-preview">
      <View style={styles.group}>
        <Text style={styles.meta}>Lesson pack · v{manifest.version}</Text>
        <Text accessibilityRole="header" style={styles.heading}>{manifest.title}</Text>
        <Text style={styles.meta}>By {manifest.author}</Text>
        <Text style={styles.body}>{manifest.description}</Text>
      </View>
      {!result ? <Text style={styles.meta}>Loading preview…</Text> : 'error' in result ? (
        <LoadError message={result.error} action="Retry loading preview" styles={styles} onRetry={reloadPreview} />
      ) : <>
        {result.value.preview.manifest.kind === 'lesson-pack' && <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Activities</Text>
          {result.value.preview.manifest.activities.map(({ id, title }) => <Text key={id} style={styles.body}>{title}</Text>)}
        </View>}
        <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Pack permissions</Text>
          <Text style={styles.body}>Content only. This pack requests no permissions.</Text>
        </View>
        <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Required capabilities</Text>
          {result.value.preview.dependencies.length === 0 && <Text style={styles.body}>No capabilities required.</Text>}
          {result.value.preview.dependencies.map(({ requirement, status, capability, activities }) => (
            <View key={requirement.id} style={styles.pack}>
              <Text accessibilityRole="header" style={styles.label}>{capability?.title ?? requirement.id}</Text>
              <Text style={status === 'unavailable' ? styles.warning : styles.meta}>{dependencyStatus[status]}</Text>
              <Text style={styles.meta}>Requires v{requirement.minimumVersion} or later in the same major version</Text>
              {activities.length > 0 && <Text style={styles.body}>Used by {activities.join(', ')}</Text>}
              {capability && <>
                <Text style={styles.meta}>Executable capability · v{capability.version} · {capability.author}</Text>
                <Text style={styles.label}>Capability permissions</Text>
                {capability.permissions.length > 0 ? capability.permissions.map((permission) => (
                  <Text key={permission} style={styles.body}>{permissionNames[permission]}</Text>
                )) : <Text style={styles.body}>No permissions requested.</Text>}
              </>}
            </View>
          ))}
        </View>
        {(result.value.preview.issues.length > 0 || requiresInstallation) && <View style={styles.notice}>
          <Text accessibilityRole="header" style={styles.warning}>Installation blocked</Text>
          {result.value.preview.issues.map((issue, index) => <Text key={index} style={styles.warning}>{issue}</Text>)}
          {requiresInstallation && <Text style={styles.warning}>All required capabilities must already be installed.</Text>}
        </View>}
        {installed && <Text style={styles.label}>Installed in your library</Text>}
        {needsReview && installError ? (
          <LoadError message={installError} action="Review updated preview" styles={styles} onRetry={reloadPreview} />
        ) : <>
          {installError && <Text accessibilityRole="alert" style={styles.error}>{installError}</Text>}
          {canInstall && <Pressable accessibilityRole="button" testID="confirm-catalog-install" style={styles.confirm}
            disabled={installing} onPress={install}>
            <Text style={styles.confirmLabel}>{installing ? 'Installing lesson pack…' : 'Confirm installation'}</Text>
          </Pressable>}
        </>}
      </>}
    </ScrollView>
  );
}

function LoadError({ message, action, styles, onRetry }: { message: string; action: string; styles: Styles; onRetry(): void }) {
  return <View style={styles.group}>
    <Text accessibilityRole="alert" style={styles.error}>{message}</Text>
    <Pressable accessibilityRole="button" style={styles.button} onPress={onRetry}><Text style={styles.action}>{action}</Text></Pressable>
  </View>;
}

function makeStyles(colors: typeof themeColors, scale: number) {
  return StyleSheet.create({
    root: { flex: 1 },
    header: { paddingHorizontal: 24, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.hairline, gap: 4 },
    content: { padding: 24, gap: 16, width: '100%', maxWidth: 760, alignSelf: 'center' },
    heading: { fontSize: 24 * scale, fontWeight: '600', color: colors.text },
    sectionTitle: { fontSize: 17 * scale, fontWeight: '600', color: colors.text },
    label: { fontSize: 14 * scale, fontWeight: '600', color: colors.text },
    body: { fontSize: 14 * scale, color: colors.text },
    meta: { fontSize: 13 * scale, color: colors.secondary },
    action: { fontSize: 14 * scale, color: colors.tutorInk },
    button: { alignSelf: 'flex-start', paddingVertical: 6 },
    confirm: { alignSelf: 'flex-start', backgroundColor: colors.primary, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 6 },
    confirmLabel: { fontSize: 14 * scale, fontWeight: '600', color: colors.onPrimary },
    group: { gap: 6 },
    pack: { backgroundColor: colors.subtle, borderRadius: 8, padding: 14, gap: 5 },
    notice: { backgroundColor: colors.warnBg, borderRadius: 8, padding: 14, gap: 5 },
    warning: { fontSize: 14 * scale, color: colors.warnText },
    error: { fontSize: 14 * scale, color: colors.errorText },
  });
}
