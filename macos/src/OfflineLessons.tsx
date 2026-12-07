import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { layoutObjects, placedBounds, type CanvasObject, type RecentLesson } from '@learnt/protocol';
import { Prose } from './markdown/Prose';
import { MathText } from './math/MathText';
import { CanvasDrawing } from './phone/canvas/CanvasDrawing';
import { recentLessons } from './recentLessonStorage';
import type { colors as defaultColors } from './theme';

export function OfflineLessons({ slot, fingerprint, lessonId, colors, scale, openLesson, openPractice, openSettings, retry }: {
  slot: string;
  fingerprint?: string;
  lessonId: string | null;
  colors: typeof defaultColors;
  scale: number;
  openLesson: (id: string | null) => void;
  openPractice: () => void;
  openSettings: () => void;
  retry?: () => void;
}) {
  const [entries, setEntries] = useState<RecentLesson[]>();
  useEffect(() => {
    let active = true;
    void recentLessons.list(slot, fingerprint).then(
      (items) => { if (active) setEntries(items); },
      () => { if (active) setEntries([]); },
    );
    return () => { active = false; };
  }, [slot, fingerprint]);
  const lesson = entries?.find((item) => item.snapshot.lesson.id === lessonId);
  const link = (label: string, action: () => void) => <Pressable accessibilityRole="button" onPress={action}>
    <Text style={{ color: colors.tutorInk, fontSize: 14 * scale, textDecorationLine: 'underline' }}>{label}</Text>
  </Pressable>;
  const title = lesson?.snapshot.lesson.title ?? (lessonId && entries ? 'Lesson unavailable offline' : 'Recent lessons');
  return <View style={{ flex: 1, padding: 24, gap: 12, backgroundColor: colors.canvas }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
      {lessonId && link('Recent lessons', () => openLesson(null))}
      {link('Offline practice', openPractice)}
      {link('Settings', openSettings)}
      {retry && link('Retry connection', retry)}
    </View>
    <Text accessibilityRole="alert" style={{ color: colors.warnText, fontSize: 14 * scale }}>
      {lesson ? 'Offline · Saved lesson' : "Can't reach the learnt host"}
    </Text>
    {!retry && <Text style={{ color: colors.secondary }}>Reopen learnt to start the local host again.</Text>}
    <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 25 * scale, fontWeight: '700' }}>{title}</Text>
    {lesson ? <LessonCopy key={lesson.snapshot.lesson.id} lesson={lesson} colors={colors} scale={scale} />
      : !entries ? <Text style={{ color: colors.text }}>Checking saved lessons…</Text>
      : lessonId ? <Text style={{ color: colors.text }}>Reconnect to the learnt host to open this lesson.</Text>
      : entries.length ? <ScrollView contentContainerStyle={{ gap: 12 }}>
        {entries.map(({ snapshot }) => <View key={snapshot.lesson.id}>{link(snapshot.lesson.title, () => openLesson(snapshot.lesson.id))}</View>)}
      </ScrollView>
      : <Text style={{ color: colors.text }}>Lessons you open online can be available here.</Text>}
  </View>;
}

function LessonCopy({ lesson, colors, scale }: { lesson: RecentLesson; colors: typeof defaultColors; scale: number }) {
  const { snapshot, assets, reading } = lesson;
  const scroll = useRef<ScrollView>(null);
  const placed = useRef(false);
  const body = { color: colors.text, fontSize: 15 * scale };
  const heading = { color: colors.text, fontSize: 18 * scale, fontWeight: '700' as const };
  const savedImage = (key: string, hash: string, title: string) => assets[hash]
    ? <Image key={key} accessibilityLabel={title} source={{ uri: assets[hash] }} style={{ width: 280, height: 180 }} resizeMode="contain" />
    : <Text key={key} style={body}>{title} · Image unavailable offline</Text>;
  return <>
    <Text style={body}>Reconnect to send a message or edit this lesson.</Text>
    <ScrollView ref={scroll} contentContainerStyle={{ gap: 16, paddingBottom: 24 }} onContentSizeChange={() => {
      if (placed.current) return;
      placed.current = true;
      const anchor = reading?.anchor;
      if (anchor?.atEnd) scroll.current?.scrollToEnd({ animated: false });
      else if (anchor) scroll.current?.scrollTo({ y: anchor.offset, animated: false });
    }}>
      {snapshot.packMaterial && <View>
        <Text style={heading}>{snapshot.packMaterial.activity.title}</Text>
        <Prose style={body} text={snapshot.packMaterial.activity.prompt} />
        {snapshot.packMaterial.activity.diagram && <Text style={body}>{snapshot.packMaterial.activity.diagram.rows.join('\n')}</Text>}
        <Prose style={body} text={snapshot.packMaterial.activity.explanation} />
        {snapshot.packMaterial.assets?.map((file) => savedImage(file.id, file.hash, file.title))}
      </View>}
      {snapshot.messages.length === 0 && <Text style={body}>No messages yet.</Text>}
      {snapshot.messages.map((message) => <View key={message.id} style={{ padding: 12, gap: 8, borderWidth: 1, borderColor: colors.hairline, borderRadius: 8 }}>
        <Text style={heading}>{message.author === 'tutor' ? 'Tutor' : 'You'}</Text>
        {message.author === 'tutor' ? <Prose style={body} text={message.text} /> : <MathText style={body} text={message.text} />}
        {message.attachments?.map((attachment) => {
          const name = attachment.page ? `${attachment.name}, page ${attachment.page}` : attachment.name;
          return savedImage(name, attachment.hash, name);
        })}
      </View>)}
      {snapshot.objects.length > 0 && <View>
        <Text accessibilityRole="header" style={heading}>Canvas</Text>
        <OfflineDiagram objects={snapshot.objects} assets={assets} background={colors.canvas} />
        {snapshot.objects.some((object) => object.assetHash && !assets[object.assetHash]) && <Text style={body}>Some canvas images are unavailable offline.</Text>}
      </View>}
      {!!snapshot.notebook?.length && <Text accessibilityRole="header" style={heading}>Notebook</Text>}
      {snapshot.notebook?.map((page) => <View key={page.id} style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={heading}>{page.title}</Text>
        {page.blocks.map((block) => block.kind === 'passage' ? <Prose key={block.id} style={body} text={block.text} />
          : <OfflineDiagram key={block.id} objects={snapshot.objects.filter((object) => block.objectIds.includes(object.id))} assets={assets} background={colors.canvas} />)}
      </View>)}
    </ScrollView>
  </>;
}

function OfflineDiagram({ objects, assets, background }: { objects: CanvasObject[]; assets: RecentLesson['assets']; background: string }) {
  const [width, setWidth] = useState(0);
  const placed = layoutObjects(objects);
  if (!placed.length) return null;
  const boxes = placed.map(placedBounds);
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  const height = 220;
  const zoom = Math.min(1.5, (width - 32) / Math.max(1, right - x), (height - 32) / Math.max(1, bottom - y));
  return <View style={{ height, overflow: 'hidden', backgroundColor: background }}
    accessible accessibilityRole="image" accessibilityLabel="Saved canvas diagram"
    onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
    {zoom > 0 && <CanvasDrawing objects={placed} selected={null} trail={[]} arrow={false}
      viewport={{ zoom, x: (x + right - width / zoom) / 2, y: (y + bottom - height / zoom) / 2 }}
      imageSource={(hash) => ({ uri: assets[hash] ?? '', headers: { authorization: '' } })} />}
  </View>;
}
