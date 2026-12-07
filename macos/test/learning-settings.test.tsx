import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  createHostApi, DEFAULT_APPEARANCE, DEFAULT_LEARNING_PREFERENCES, type LessonDeletionPreview,
  type LearningItem, type SettingsCommand, type SettingsSnapshot,
} from '@learnt/protocol';
import { Settings } from '../src/Settings';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac Learning archives and restores a focus and confirms permanent lesson deletion', async (t) => {
  const hostUrl = 'http://127.0.0.1:8175';
  const lesson: LearningItem = { id: 'lesson1', title: 'Fraction notes', archived: false };
  const focus: LearningItem = { id: 'fractions', title: 'fractions', archived: false };
  const preview: LessonDeletionPreview = {
    id: lesson.id, title: lesson.title, messages: 2, notebookPages: 1, canvasObjects: 0, drafts: 1,
    attempts: 0, cards: 0, evidence: 0, conceptLinks: 0, blocked: null, confirmation: 'current-preview',
  };
  const snapshot: SettingsSnapshot = {
    schemaVersion: 1, sequence: 0, host: 'Study Mac',
    profile: { displayName: '', description: '', timezone: 'UTC', availability: [0, 0, 0, 0, 0, 0, 0] },
    profileSetBy: { displayName: 'default', description: 'default', timezone: 'default', availability: 'default' },
    tutor: { adapter: 'fake', readiness: { ready: true, adapter: 'fake', provider: null, detail: null }, models: [] },
    routingSetBy: 'default', routes: [], prompts: [], defaultPromptId: '', defaultPromptSetBy: 'default',
    focuses: [], lessons: [], focusInstructions: {}, account: { client: 'mac', webSessions: 0, macSessions: 1 },
    learning: {
      preferences: DEFAULT_LEARNING_PREFERENCES, preferenceSetBy: {}, topics: [], goals: [],
      lessons: [lesson], focuses: [focus], time: [],
      targetProgress: { daily: { activeMs: 0, targetMinutes: 0 }, weekly: { activeMs: 0, targetMinutes: 0 } },
    },
  };
  let deletes = 0;
  const api = createHostApi({
    baseUrl: hostUrl,
    fetch: async (url, init) => {
      switch (new URL(url).pathname) {
        case '/api/v1/settings':
          return Response.json(snapshot);
        case '/api/v1/settings/commands': {
          const command = JSON.parse(String(init?.body)) as SettingsCommand;
          assert.equal(command.kind, 'learning.focus_archive');
          assert.equal(command.topic, focus.id);
          assert.equal(command.expectedSequence, snapshot.sequence);
          focus.archived = command.archived;
          return Response.json({ sequence: ++snapshot.sequence });
        }
        case '/api/v1/library/data/lessons/lesson1':
          if (!init?.method || init.method === 'GET') return Response.json(preview);
          assert.equal(init.method, 'DELETE');
          assert.equal(new Headers(init.headers).get('if-match'), '"current-preview"');
          deletes++;
          snapshot.learning!.lessons = [];
          return Response.json({ deleted: true });
        default:
          throw new Error(`Unexpected request ${url}`);
      }
    },
  });
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Settings initialSection="learning" appearance={DEFAULT_APPEARANCE} colors={colors} change={() => {}} open={() => {}}
      conn={{ hostUrl, api, imageSource: () => { throw new Error('Unexpected image'); }, openSocket: () => { throw new Error('Unexpected socket'); } }} />);
  });
  t.after(async () => { await act(async () => tree.unmount()); });
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  const press = async (label: string, index = 0) => {
    const button = tree.root.findAllByType('NativePressable').filter((node) => node.findByType('NativeText').children.join('') === label)[index];
    assert.ok(button, `Missing button ${label}`);
    assert.equal(button.props.disabled, false);
    await act(async () => button.props.onPress());
  };
  await press('Archive');
  assert.match(text(), /Archived focus/);
  await press('Restore');
  assert.match(text(), /Active focus/);
  await press('Delete', 1);
  assert.match(text(), /2 messages, 1 notebook page and 1 saved draft/);
  await press('Cancel');
  assert.equal(deletes, 0);
  await press('Delete', 1);
  await press('Delete lesson permanently');
  assert.equal(deletes, 1);
  assert.doesNotMatch(text(), /Fraction notes/);
});
