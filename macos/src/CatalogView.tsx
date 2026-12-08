import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorText, type HostApi, type PackagePermission, type PackagePreview, type PackageSummary } from '@learnt/protocol';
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
type SavePrompts = (filename: string, json: string) => Promise<boolean>;

export function CatalogView({ api, colors, scale, savePrompts }: {
  api: CatalogApi; colors: typeof themeColors; scale: number; savePrompts: SavePrompts;
}) {
  const [catalog, setCatalog] = useState<Result<PackageSummary[]>>();
  const [selected, setSelected] = useState<PackageSummary>();
  const [kind, setKind] = useState<'lesson-pack' | 'prompt-collection'>('lesson-pack');
  const [retry, setRetry] = useState(0);
  const styles = makeStyles(colors, scale);
  const collections = kind === 'prompt-collection';
  const section = collections ? 'prompt collections' : 'lesson packs';
  const entries = catalog && 'value' in catalog ? catalog.value.filter((entry) => entry.kind === kind) : [];

  useEffect(() => {
    let active = true;
    api.catalog().then(
      ({ packages }) => { if (active) setCatalog({ value: packages }); },
      (error: Error) => { if (active) setCatalog({ error: error.message }); },
    );
    return () => { active = false; };
  }, [api, retry]);

  return (
    <View style={styles.root} testID="catalog-view">
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.heading}>Catalog</Text>
        {selected && <Pressable accessibilityRole="button" style={styles.button} onPress={() => setSelected(undefined)}>
          <Text style={styles.action}>Back to {section}</Text>
        </Pressable>}
        {!selected && <View style={styles.sections}>
          {(['lesson-pack', 'prompt-collection'] as const).map((entryKind) => (
            <Pressable key={entryKind} accessibilityRole="button" accessibilityState={{ selected: entryKind === kind }}
              style={styles.button} onPress={() => setKind(entryKind)}>
              <Text style={[styles.action, entryKind === kind && styles.activeSection]}>
                {entryKind === 'lesson-pack' ? 'Lesson packs' : 'Prompt collections'}
              </Text>
            </Pressable>
          ))}
        </View>}
      </View>
      {selected ? (selected.kind === 'prompt-collection'
        ? <CollectionPreview key={releaseKey(selected)} api={api} collection={selected} styles={styles} savePrompts={savePrompts} />
        : <PackPreview key={releaseKey(selected)} api={api} pack={selected} styles={styles} />) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Curated {section}</Text>
          {!catalog ? <Text style={styles.meta}>Loading {section}…</Text> : 'error' in catalog ? (
            <LoadError message={catalog.error} action="Retry loading catalog" styles={styles} onRetry={() => {
              setCatalog(undefined);
              setRetry((attempt) => attempt + 1);
            }} />
          ) : entries.length ? entries.map((pack) => (
            <Pressable key={releaseKey(pack)} accessibilityRole="button"
              accessibilityLabel={`Preview ${pack.title}, version ${pack.version}, by ${pack.author}`}
              style={styles.pack} onPress={() => setSelected(pack)}>
              <Text style={styles.label}>{pack.title}</Text>
              <Text style={styles.meta}>{pack.author} · v{pack.version}</Text>
              <Text style={styles.body}>{pack.description}</Text>
            </Pressable>
          )) : <Text style={styles.meta}>No curated {section} available.</Text>}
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

function CollectionPreview({ api, collection, styles, savePrompts }: {
  api: CatalogApi; collection: PackageSummary; styles: Styles; savePrompts: SavePrompts;
}) {
  const [result, setResult] = useState<Result<PackagePreview>>();
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Result<string>>();
  const pending = useRef(false);

  useEffect(() => {
    let active = true;
    void api.previewPackage({ type: 'catalog', kind: 'prompt-collection', id: collection.id, version: collection.version })
      .then((preview) => {
        if (!active) return;
        const { manifest } = preview;
        if (manifest.kind !== 'prompt-collection' || manifest.id !== collection.id || manifest.version !== collection.version) {
          throw new Error('The host returned a different catalog release.');
        }
        setResult({ value: preview });
      })
      .catch((failure: unknown) => { if (active) setResult({ error: errorText(failure) }); });
    return () => { active = false; };
  }, [api, collection, retry]);

  const preview = result && 'value' in result ? result.value : undefined;
  const manifest = preview?.manifest;
  const header = manifest ?? collection;

  async function download() {
    if (manifest?.kind !== 'prompt-collection' || preview?.issues.length || pending.current) return;
    pending.current = true;
    setSaving(true);
    setNotice(undefined);
    try {
      const filename = `${manifest.id}-${manifest.version}.json`;
      if (await savePrompts(filename, JSON.stringify({ prompts: manifest.prompts }))) {
        setNotice({ value: 'Prompts downloaded.' });
      }
    } catch (failure) {
      setNotice({ error: errorText(failure) });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return <ScrollView contentContainerStyle={styles.content} testID="catalog-collection-preview">
    <View style={styles.group}>
      <Text style={styles.meta}>Prompt collection · v{header.version}</Text>
      <Text accessibilityRole="header" style={styles.heading}>{header.title}</Text>
      <Text style={styles.meta}>By {header.author}</Text>
      <Text style={styles.body}>{header.description}</Text>
    </View>
    {!result ? <Text style={styles.meta}>Loading preview…</Text> : 'error' in result ? (
      <LoadError message={result.error} action="Retry loading preview" styles={styles} onRetry={() => {
        setResult(undefined);
        setRetry((attempt) => attempt + 1);
      }} />
    ) : manifest?.kind === 'prompt-collection' && <>
      <View style={styles.group}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Teaching prompts</Text>
        {manifest.prompts.map(({ title, text }, index) => (
          <View key={index} style={styles.pack}>
            <Text style={styles.label}>{title}</Text>
            <Text selectable style={styles.body}>{text}</Text>
          </View>
        ))}
      </View>
      {!!manifest.suggestedActivities?.length && <View style={styles.group}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Suggested activities</Text>
        {manifest.suggestedActivities.map((activity, index) => <Text key={index} style={styles.body}>{activity}</Text>)}
      </View>}
      {!!manifest.requiresPacks?.length && <View style={styles.group}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>Lesson packs used by the suggested activities</Text>
        {manifest.requiresPacks.map(({ id, title, minimumVersion }) => (
          <Text key={id} style={styles.body}>{title} · v{minimumVersion} or later</Text>
        ))}
      </View>}
      {result.value.issues.length ? <View accessibilityRole="alert" style={styles.notice}>
        <Text accessibilityRole="header" style={styles.warning}>Download is blocked</Text>
        {result.value.issues.map((issue, index) => <Text key={index} style={styles.warning}>{issue}</Text>)}
      </View> : <View style={styles.group}>
        <Text style={styles.meta}>Import the downloaded file in Library settings → Prompts.</Text>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: saving }} disabled={saving}
          style={styles.button} onPress={() => void download()}>
          <Text style={styles.action}>{saving ? 'Saving prompts…' : 'Download prompts'}</Text>
        </Pressable>
        {notice && ('error' in notice ? <Text accessibilityRole="alert" style={styles.error}>{notice.error}</Text>
          : <Text accessibilityLiveRegion="polite" style={styles.meta}>{notice.value}</Text>)}
      </View>}
    </>}
  </ScrollView>;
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
    sections: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
    activeSection: { fontWeight: '700', color: colors.text },
    group: { gap: 6 },
    pack: { backgroundColor: colors.subtle, borderRadius: 8, padding: 14, gap: 5 },
    notice: { backgroundColor: colors.warnBg, borderRadius: 8, padding: 14, gap: 5 },
    warning: { fontSize: 14 * scale, color: colors.warnText },
    error: { fontSize: 14 * scale, color: colors.errorText },
  });
}
