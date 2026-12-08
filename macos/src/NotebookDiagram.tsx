import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { LABEL_MAX, layoutObjects, placedBounds, type CanvasObject } from '@learnt/protocol';
import type { HostConnection } from './host';
import { Prose } from './markdown/Prose';
import { CanvasDrawing, objectName } from './phone/canvas/CanvasDrawing';
import { colors } from './theme';

export function NotebookDiagram({ conn, objects, missing, busy, save, open }: {
  conn: HostConnection;
  objects: CanvasObject[];
  missing: boolean;
  busy: boolean;
  save: (objectId: string, expectedRevision: number, text: string) => Promise<boolean>;
  open: (objectId: string) => void;
}) {
  const [width, setWidth] = useState(0);
  const placed = layoutObjects(objects);
  const boxes = placed.map(placedBounds);
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const diagramWidth = Math.max(...boxes.map((box) => box.x + box.width)) - x;
  const diagramHeight = Math.max(...boxes.map((box) => box.y + box.height)) - y;
  const height = 220;
  const pad = 16;
  const zoom = width > 2 * pad && placed.length
    ? Math.min(1.5, (width - 2 * pad) / Math.max(1, diagramWidth), (height - 2 * pad) / Math.max(1, diagramHeight))
    : 0;
  return (
    <View style={styles.content}>
      {!!placed.length && <View style={[styles.art, { height }]} accessible accessibilityRole="image"
        accessibilityLabel="Placed canvas diagram" onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
        {zoom > 0 && <CanvasDrawing objects={placed} selected={null} trail={[]} arrow={false}
          viewport={{ zoom, x: x - (width / zoom - diagramWidth) / 2, y: y - (height / zoom - diagramHeight) / 2 }}
          imageSource={conn.imageSource} />}
      </View>}
      {missing && <Text style={styles.secondary}>Some objects in this diagram were removed from the canvas.</Text>}
      {objects.map((object) => <Label key={object.id} object={object} name={objectName(object)} busy={busy} save={save} open={open} />)}
    </View>
  );
}

function Label({ object, name, busy, save, open }: {
  object: CanvasObject;
  name: string;
  busy: boolean;
  save: (objectId: string, expectedRevision: number, text: string) => Promise<boolean>;
  open: (objectId: string) => void;
}) {
  const [edit, setEdit] = useState<{ revision: number; text: string } | null>(null);
  const changed = !!edit && edit.revision !== object.revision;
  const submit = async () => {
    if (!edit || changed || busy) return;
    if (await save(object.id, edit.revision, edit.text)) setEdit((current) => current === edit ? null : current);
  };
  return (
    <View style={styles.content}>
      {object.transcription?.format === 'text' ? <Text style={styles.body}>{object.text}</Text> : <Prose style={styles.body} text={name} />}
      {(object.author === 'tutor' || object.createdBy === 'tutor') &&
        <Text style={styles.tutor}>{object.author === 'learner' ? 'Tutor · Edited by you' : 'Tutor'}</Text>}
      {edit ? (
        <>
          <TextInput autoFocus accessibilityLabel="Diagram label" value={edit.text} maxLength={LABEL_MAX}
            style={styles.input} onChangeText={(text) => setEdit({ ...edit, text })} onSubmitEditing={() => void submit()} />
          {changed && <Text style={styles.secondary} accessibilityRole="alert">The canvas label changed. Review it above before saving your draft.</Text>}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={busy} onPress={changed
              ? () => setEdit({ ...edit, revision: object.revision })
              : () => void submit()}>
              <Text style={styles.link}>{changed ? 'Keep my label draft' : 'Save label'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setEdit(null)}><Text style={styles.link}>Cancel</Text></Pressable>
          </View>
        </>
      ) : (
        <View style={styles.actions}>
          <Pressable accessibilityRole="link" onPress={() => open(object.id)}><Text style={styles.link}>Open on canvas ↗</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => setEdit({ revision: object.revision, text: object.text })}>
            <Text style={styles.link}>Edit label</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: 6 },
  art: { backgroundColor: '#fbfbf9', borderRadius: 8, borderWidth: 1, borderColor: colors.hairline, overflow: 'hidden' },
  body: { color: colors.text, fontSize: 14 },
  tutor: { color: colors.tutorInk, fontSize: 12, fontWeight: '600' },
  secondary: { color: colors.secondary, fontSize: 13 },
  link: { color: colors.text, fontSize: 13, textDecorationLine: 'underline' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 6, padding: 6, color: colors.text },
});
