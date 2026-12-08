import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { HostApi, PackagePermission, PackagePreview, PackageSummary } from '@learnt/protocol';
import type { colors as themeColors } from './theme';

const permissionNames: Record<PackagePermission, string> = {
  read_activity: 'Read the activity’s position and content',
  run_engine: 'Run its declared engine on the host',
};
const dependencyStatus = { installed: 'Installed', available: 'Ready to install', unavailable: 'Unavailable' };
const releaseKey = ({ id, version }: PackageSummary) => `${id}/${version}`;

type CatalogApi = Pick<HostApi, 'catalog' | 'previewPackage'>;
type Styles = ReturnType<typeof makeStyles>;
type Result<T> = { value: T } | { error: string };

export function CatalogView({ api, colors, scale }: { api: CatalogApi; colors: typeof themeColors; scale: number }) {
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
      {selected ? <PackPreview key={releaseKey(selected)} api={api} pack={selected} styles={styles} /> : (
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

function PackPreview({ api, pack, styles }: { api: CatalogApi; pack: PackageSummary; styles: Styles }) {
  const [result, setResult] = useState<Result<PackagePreview>>();
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    api.previewPackage({ type: 'catalog', kind: 'lesson-pack', id: pack.id, version: pack.version }).then(
      (value) => { if (active) setResult({ value }); },
      (error: Error) => { if (active) setResult({ error: error.message }); },
    );
    return () => { active = false; };
  }, [api, pack, retry]);

  const manifest = result && 'value' in result ? result.value.manifest : pack;
  return (
    <ScrollView contentContainerStyle={styles.content} testID="catalog-pack-preview">
      <View style={styles.group}>
        <Text style={styles.meta}>Lesson pack · v{manifest.version}</Text>
        <Text accessibilityRole="header" style={styles.heading}>{manifest.title}</Text>
        <Text style={styles.meta}>By {manifest.author}</Text>
        <Text style={styles.body}>{manifest.description}</Text>
      </View>
      {!result ? <Text style={styles.meta}>Loading preview…</Text> : 'error' in result ? (
        <LoadError message={result.error} action="Retry loading preview" styles={styles} onRetry={() => {
          setResult(undefined);
          setRetry((attempt) => attempt + 1);
        }} />
      ) : <>
        <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Pack permissions</Text>
          <Text style={styles.body}>Content only. This pack requests no permissions.</Text>
        </View>
        <View style={styles.group}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Required capabilities</Text>
          {result.value.dependencies.length === 0 && <Text style={styles.body}>No capabilities required.</Text>}
          {result.value.dependencies.map(({ requirement, status, capability, activities }) => (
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
        {result.value.issues.length > 0 && <View style={styles.notice}>
          <Text accessibilityRole="header" style={styles.warning}>Installation blocked</Text>
          {result.value.issues.map((issue, index) => <Text key={index} style={styles.warning}>{issue}</Text>)}
        </View>}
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
    group: { gap: 6 },
    pack: { backgroundColor: colors.subtle, borderRadius: 8, padding: 14, gap: 5 },
    notice: { backgroundColor: colors.warnBg, borderRadius: 8, padding: 14, gap: 5 },
    warning: { fontSize: 14 * scale, color: colors.warnText },
    error: { fontSize: 14 * scale, color: colors.errorText },
  });
}
