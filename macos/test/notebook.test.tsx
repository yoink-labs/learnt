import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ComponentProps } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { CanvasObject, LessonCommand, NotebookPage, NotebookPosition } from '@learnt/protocol';
import { NotebookView } from '../src/NotebookView';
import { moveAppToBackground } from './notebook-native';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const satellite = {
  id: 'ring', kind: 'ring', text: 'Satellite A', x: 40, y: 40, width: 200, height: 200,
  revision: 1, author: 'tutor', createdBy: 'tutor',
} as CanvasObject;
const page = (id: string, title: string): NotebookPage => ({
  id, title, revision: 1, author: 'learner', createdBy: 'learner', source: null, updatedAt: '',
  blocks: [{ id: 'diagram', kind: 'diagram', objectIds: ['ring'], author: 'learner', createdBy: 'learner', source: null }],
});
const first = page('first', 'First');
const second = page('second', 'Second');
const third = page('third', 'Third');
const layout = (height: number) => ({ nativeEvent: { layout: { height, width: 400 } } });
const scroll = (y: number) => ({ nativeEvent: { contentOffset: { y } } });

async function mount(t: TestContext, pages: NotebookPage[], read: () => Promise<NotebookPosition | null> = async () => null) {
  const positions: NotebookPosition[] = [];
  const commands: LessonCommand[] = [];
  const offsets: number[] = [];
  const focused: string[] = [];
  const conn = {
    api: {
      notebookPosition: async () => ({ position: await read() }),
      saveNotebookPosition: async (_lesson: string, _client: string, position: NotebookPosition) => {
        positions.push(position);
        return { position };
      },
      command: async (_lesson: string, command: LessonCommand) => {
        commands.push(command);
        return {};
      },
    },
  } as ComponentProps<typeof NotebookView>['conn'];
  const props = { conn, lessonId: 'lesson', active: true, objects: [satellite], openCanvas() {} };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<NotebookView {...props} pages={pages} />, {
      createNodeMock: (element) => ({
        focus: () => focused.push(element.props.children[0].props.children),
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
      }),
    });
  });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = (label: string) => {
    const node = tree.root.findAllByType('NativePressable').find((candidate: ReactTestInstance) =>
      candidate.findAllByType('NativeText').some((text) => text.children.join('') === label));
    assert.ok(node, `Missing button ${label}`);
    return node;
  };
  const scroller = () => {
    const node = tree.root.findAllByType('NativeScrollView').find((candidate: ReactTestInstance) => candidate.props.onScroll);
    assert.ok(node);
    return node;
  };
  const input = () => tree.root.findByProps({ accessibilityLabel: 'Diagram label' });
  return {
    positions, commands, offsets, focused, scroller, button, input,
    show: async (next: NotebookPage[]) => { await act(async () => tree.update(<NotebookView {...props} pages={next} />)); },
    press: async (label: string) => { await act(async () => button(label).props.onPress()); },
    optionDown: async (label: string) => {
      await act(async () => button(label).props.onKeyDown({ nativeEvent: { key: 'ArrowDown', altKey: true } }));
    },
    measure: async (viewport: number, height: number) => {
      await act(async () => {
        scroller().props.onLayout(layout(viewport));
        scroller().findAllByType('NativeView').find((view) => view.props.onLayout)?.props.onLayout(layout(height));
      });
    },
    contentHeight: async (height: number) => {
      await act(async () =>
        scroller().findAllByType('NativeView').find((view) => view.props.onLayout)?.props.onLayout(layout(height)));
    },
  };
}

test('refocuses the same outline row after each of two keyboard moves', async (t) => {
  const view = await mount(t, [first, second, third]);
  await view.optionDown('First');
  assert.deepEqual(view.focused, []);
  await view.show([second, first, third]);
  assert.deepEqual(view.focused, ['First']);
  await view.optionDown(view.focused[0]!);
  await view.show([second, third, first]);
  assert.deepEqual(view.focused, ['First', 'First']);
  assert.deepEqual(view.commands.map((command) => command.kind === 'notebook.reorder' &&
    [command.pageId, command.direction, command.expectedOrder]), [
    ['first', 1, ['first', 'second', 'third']],
    ['first', 1, ['second', 'first', 'third']],
  ]);
});

test('moving the implicit first page preserves its selection, position and label draft', async (t) => {
  const view = await mount(t, [first, second]);
  await view.measure(400, 920);
  await act(async () => view.scroller().props.onScroll(scroll(180)));
  await view.press('Edit label');
  await act(async () => view.input().props.onChangeText('My unsaved label'));

  await view.press('Move page down');
  await view.show([second, first]);
  assert.equal(view.button('First').props.accessibilityState.selected, true);
  assert.equal(view.input().props.value, 'My unsaved label');
  assert.deepEqual(view.offsets, [0]);
  await act(async () => moveAppToBackground());
  assert.deepEqual(view.positions, [{ pageId: 'first', scrollTop: 0 }, { pageId: 'first', scrollTop: 180 }]);
});

test('relaunch restores the host offset after delayed content and ignores stale scroll callbacks', async (t) => {
  let loaded!: (position: NotebookPosition) => void;
  const view = await mount(t, [first, second], () => new Promise((resolve) => { loaded = resolve; }));
  const oldScroller = view.scroller().props;
  await view.measure(500, 950);

  await act(async () => loaded({ pageId: 'second', scrollTop: 480 }));
  await view.contentHeight(480);
  assert.deepEqual(view.offsets, [], 'the new page needs its own viewport measurement');
  await act(async () => oldScroller.onLayout(layout(500)));
  assert.deepEqual(view.offsets, []);
  await view.measure(360, 300);
  assert.deepEqual(view.offsets, [0]);
  await act(async () => view.scroller().props.onScroll(scroll(80)));
  assert.deepEqual(view.positions, []);
  await view.contentHeight(480);
  assert.deepEqual(view.offsets, [0, 120]);
  await act(async () => {
    oldScroller.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(120));
  });
  assert.deepEqual(view.positions, []);

  await view.contentHeight(1000);
  assert.deepEqual(view.offsets, [0, 120, 480]);
  await act(async () => {
    view.scroller().props.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(120));
    view.scroller().props.onScroll(scroll(480));
    oldScroller.onScroll(scroll(0));
  });
  assert.deepEqual(view.positions, []);

  await act(async () => view.scroller().props.onScroll(scroll(520)));
  await act(async () => moveAppToBackground());
  assert.deepEqual(view.positions, [{ pageId: 'second', scrollTop: 520 }]);
});
