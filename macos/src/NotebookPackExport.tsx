import React, { useRef, useState } from 'react';
import { Image, NativeModules, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, packActivityCaption, type LessonPackManifest, type NotebookPage, type PackExportPreview } from '@learnt/protocol';
import type { HostConnection } from './host';
import { Prose } from './markdown/Prose';
import type { colors } from './theme';

const fileStatus = {
  included: 'Included',
  omitted: 'Omitted',
  missing: 'Missing file · Excluded',
  damaged: 'Damaged file · Excluded',
  pack_limit: 'Exceeds pack limits · Excluded',
};

export function NotebookPackExport({ conn, lessonId, lessonTitle, windowId, pages, palette, scale, close }: {
  conn: HostConnection;
  lessonId: string;
  lessonTitle: string;
  windowId: string;
  pages: NotebookPage[];
  palette: typeof colors;
  scale: number;
  close: () => void;
}) {
  const styles = makeStyles(palette, scale);
  const [title, setTitle] = useState(lessonTitle.slice(0, 120));
  const [source, setSource] = useState('');
  const [author, setAuthor] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [omitted, setOmitted] = useState<string[]>([]);
  const [preview, setPreview] = useState<PackExportPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; retry?: string[] }>();
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const pageIds = selected.filter((id) => pages.some((page) => page.id === id));

  async function run(task: () => Promise<void>, retry?: string[]) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      await task();
    } catch (failure) {
      setError({ message: errorText(failure), retry });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const review = (omitAssetIds?: string[]) => run(async () => {
    const selection = { title: title.trim(), credit: { title: source.trim(), author: author.trim() }, pageIds };
    const requested = omitAssetIds ?? omitted;
    setOmitted(requested);
    if (omitAssetIds) {
      setPreview(await conn.api.previewLessonPackExport(lessonId, { ...selection, omitAssetIds }));
      return;
    }

    // Editing pages can remove references. Reapply exclusions only to images
    // the host still finds in the new selection.
    const next = await conn.api.previewLessonPackExport(lessonId, selection);
    const stillReferenced = requested.filter((id) => next.assets.some((asset) => asset.id === id));
    setOmitted(stillReferenced);
    setPreview(stillReferenced.length ? await conn.api.previewLessonPackExport(lessonId, {
      ...selection, omitAssetIds: stillReferenced,
    }) : next);
  }, omitAssetIds);

  const save = (manifest: LessonPackManifest) => run(async () => {
    const written: boolean = await NativeModules.LearntLaunch.saveLessonPack(
      windowId, `${manifest.id}-${manifest.version}.json`, JSON.stringify(manifest),
    );
    setSaved(written);
  });

  const field = (label: string, value: string, change: (value: string) => void, maxLength: number) =>
    <View style={styles.field}>
      <Text style={styles.text}>{label}</Text>
      <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={change}
        editable={!busy} maxLength={maxLength} />
    </View>;

  const button = (label: string, onPress: () => void, disabled = busy, primary = false) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={[styles.button, primary && styles.primary, disabled && styles.disabled]}>
      <Text style={[styles.text, primary && styles.onPrimary]}>{label}</Text>
    </Pressable>;

  const checkbox = (label: string, checked: boolean, onPress: () => void, disabled = busy) =>
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled }}
      disabled={disabled} onPress={onPress} style={[styles.checkbox, disabled && styles.disabled]}>
      <Text style={styles.text} accessibilityElementsHidden>{checked ? '☑' : '☐'}  {label}</Text>
    </Pressable>;

  return <View style={styles.root} accessibilityLabel="Lesson pack export">
    <View style={styles.header}>
      <Text style={styles.title} accessibilityRole="header">Export lesson pack</Text>
      {button('Close', close)}
    </View>
    <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.content}>
        {error && <Text style={styles.error} accessibilityRole="alert">{error.message}</Text>}
        {preview ? <>
          <Text style={styles.heading} accessibilityRole="header">What the recipient receives</Text>
          <Text style={styles.meta}>{preview.manifest.title} · By {preview.manifest.author}</Text>
          {preview.manifest.activities.map((activity) => <View key={activity.id} style={styles.card}>
            <Text style={styles.heading}>{activity.title}</Text>
            <Prose text={activity.explanation ?? ''} style={styles.text} />
          </View>)}
          <Text style={styles.heading} accessibilityRole="header">Source credit</Text>
          {preview.manifest.sources.map((credit) => <Text key={credit.id} style={styles.text}>{credit.title} · {credit.author}</Text>)}
          {!!preview.assets.length && <Text style={styles.heading} accessibilityRole="header">Referenced images</Text>}
          {preview.assets.map(({ id, title, status, activityTitles }) => {
            const image = preview.manifest.assets?.find((asset) => asset.id === id);
            const toggleable = status === 'included' || status === 'omitted';
            return <View key={id} style={styles.card}>
              {toggleable ? checkbox(`Include ${title}`, status === 'included', () =>
                review(status === 'included' ? [...new Set([...omitted, id])] : omitted.filter((key) => key !== id)))
                : <Text style={styles.text}>{title}</Text>}
              <Text style={styles.meta}>{fileStatus[status]} · {activityTitles.join(', ')}</Text>
              {image && <>
                <Image accessibilityLabel={title} source={{ uri: `data:${image.mime};base64,${image.data}` }}
                  resizeMode="contain" style={styles.image} />
                {preview.manifest.activities.filter((activity) => activity.assetIds?.includes(id)).map((activity) => {
                  const caption = packActivityCaption(activity, image);
                  return caption && <Text key={activity.id} style={styles.meta}>{activity.title} · {caption}</Text>;
                })}
              </>}
            </View>;
          })}
        </> : <>
          <Text style={styles.meta}>Share saved passages, referenced images, and a source credit. Learning history stays in this library.</Text>
          {field('Pack title', title, setTitle, 120)}
          {field('Source title', source, setSource, 200)}
          {field('Author or creator', author, setAuthor, 120)}
          <Text style={styles.heading} accessibilityRole="header">Notebook pages to share</Text>
          {pages.map((page) => <React.Fragment key={page.id}>
            {checkbox(page.title, pageIds.includes(page.id), () => setSelected(
              pageIds.includes(page.id) ? pageIds.filter((id) => id !== page.id) : [...pageIds, page.id],
            ), busy || (pageIds.length >= 64 && !pageIds.includes(page.id)))}
          </React.Fragment>)}
        </>}
      </View>
    </ScrollView>
    <View style={styles.footer}>
      {saved && <Text style={styles.text} accessibilityRole="alert">Lesson pack saved</Text>}
      {busy && <Text style={styles.meta} accessibilityRole="alert">Working…</Text>}
      {preview ? <>
        {button('Edit selection', () => { setPreview(undefined); setError(undefined); setSaved(false); })}
        {error?.retry && button('Retry preview', () => review(error.retry))}
        {button('Save lesson pack', () => save(preview.manifest), busy || !!error?.retry, true)}
      </> : button('Preview export', () => review(),
        busy || !pageIds.length || !title.trim() || !source.trim() || !author.trim(), true)}
    </View>
  </View>;
}

const makeStyles = (palette: typeof colors, scale: number) => StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.canvas },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderColor: palette.hairline },
  scroll: { flex: 1 },
  content: { padding: 16, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', padding: 16, gap: 8, borderTopWidth: 1, borderColor: palette.hairline },
  title: { color: palette.text, fontSize: 20 * scale, fontWeight: '600' },
  heading: { color: palette.text, fontSize: 15 * scale, fontWeight: '600' },
  text: { color: palette.text, fontSize: 14 * scale },
  meta: { color: palette.secondary, fontSize: 13 * scale },
  error: { color: palette.errorText, fontSize: 14 * scale },
  field: { gap: 4 },
  input: { color: palette.text, backgroundColor: palette.canvas, fontSize: 14 * scale, padding: 7, borderWidth: 1, borderColor: palette.border, borderRadius: 5 },
  card: { backgroundColor: palette.sidebar, padding: 10, gap: 6, borderWidth: 1, borderColor: palette.hairline, borderRadius: 6 },
  image: { width: '100%', maxWidth: 360, height: 140 },
  checkbox: { alignSelf: 'flex-start', paddingVertical: 4 },
  button: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 6, backgroundColor: palette.subtle },
  primary: { backgroundColor: palette.primary },
  onPrimary: { color: palette.onPrimary },
  disabled: { opacity: 0.45 },
});
