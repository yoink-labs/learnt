import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ComponentProps } from 'react';
import { Clipboard } from 'react-native';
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

async function mount(t: TestContext, pages: NotebookPage[], read: () => Promise<NotebookPosition | null> = async () => null,
  write: (command: LessonCommand) => Promise<unknown> = async () => ({})) {
  const positions: NotebookPosition[] = [];
  const commands: LessonCommand[] = [];
  const offsets: number[] = [];
  const focused: string[] = [];
  let equationTrigger = 0;
  const conn = {
    api: {
      notebookPosition: async () => ({ position: await read() }),
      saveNotebookPosition: async (_lesson: string, _client: string, position: NotebookPosition) => {
        positions.push(position);
        return { position };
      },
      command: async (_lesson: string, command: LessonCommand) => {
        commands.push(command);
        return write(command);
      },
    },
  } as ComponentProps<typeof NotebookView>['conn'];
  const props = { conn, lessonId: 'lesson', lessonTitle: 'Lesson', windowId: 'window', active: true, objects: [satellite], openCanvas() {}, openSource() {} };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<NotebookView {...props} pages={pages} />, {
      createNodeMock: (element) => {
        const label = element.props.accessibilityLabel;
        const name = element.type === 'NativeTextInput' && label?.startsWith('LaTeX') ? 'LaTeX input'
          : label?.startsWith('Edit equation: ') ? `Equation ${++equationTrigger}`
          : label ?? element.props.children?.[0]?.props.children;
        return {
          focus: () => focused.push(name),
          scrollTo: ({ y }: { y: number }) => offsets.push(y),
        };
      },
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
    equationButtons: () => tree.root.findAllByType('NativePressable')
      .filter((node) => node.props.accessibilityLabel?.startsWith('Edit equation: ')),
    lineButton: (line: number) => tree.root.findAllByType('NativePressable')
      .find((node) => node.props.accessibilityLabel === `Line ${line}`)!,
    latexField: () => tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel?.startsWith('LaTeX')),
    show: async (next: NotebookPage[], active = true) => {
      await act(async () => tree.update(<NotebookView {...props} active={active} pages={next} />));
    },
    press: async (label: string) => { await act(async () => button(label).props.onPress()); },
    optionMove: async (label: string, key = 'ArrowDown') => {
      await act(async () => button(label).props.onKeyDown({ nativeEvent: { key, altKey: true } }));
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
  await view.optionMove('First');
  assert.deepEqual(view.focused, []);
  await view.show([second, first, third]);
  assert.deepEqual(view.focused, ['First']);
  await view.optionMove(view.focused[0]!);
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
  assert.deepEqual(view.offsets, []);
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
  assert.deepEqual(view.offsets, []);
  await act(async () => view.scroller().props.onScroll(scroll(80)));
  assert.deepEqual(view.positions, []);
  await view.contentHeight(480);
  assert.deepEqual(view.offsets, [120]);
  await act(async () => {
    oldScroller.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(120));
  });
  assert.deepEqual(view.positions, []);

  await view.contentHeight(1000);
  assert.deepEqual(view.offsets, [120, 480]);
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

test('moving a different row above the implicit first page keeps the draft and focuses the moved row', async (t) => {
  const view = await mount(t, [first, second]);
  await view.measure(400, 920);
  await view.press('Edit label');
  await act(async () => view.input().props.onChangeText('My unsaved label'));

  await view.optionMove('Second', 'ArrowUp');
  await view.show([second, first]);

  assert.equal(view.button('First').props.accessibilityState.selected, true);
  assert.equal(view.input().props.value, 'My unsaved label');
  assert.deepEqual(view.focused, ['Second']);
  assert.deepEqual(view.positions, [{ pageId: 'first', scrollTop: 0 }]);
});

test('scrolling after hiding and showing a retained page needs no native scrollTo echo', async (t) => {
  const pages = [first, second];
  const view = await mount(t, pages, async () => ({ pageId: 'first', scrollTop: 300 }));
  await view.measure(360, 1000);
  await act(async () => view.scroller().props.onScroll(scroll(300)));

  await view.show(pages, false);
  await act(async () => view.scroller().props.onScroll(scroll(0)));
  await view.show(pages);
  // The native view is still at 300, so it never emits another event at 300.
  await act(async () => view.scroller().props.onScroll(scroll(350)));
  await act(async () => moveAppToBackground());

  assert.deepEqual(view.offsets, [300]);
  assert.deepEqual(view.positions, [{ pageId: 'first', scrollTop: 350 }]);
});

test('a rounded restore echo enables saving without replacing the desired offset', async (t) => {
  const view = await mount(t, [first], async () => ({ pageId: 'first', scrollTop: 480 }));
  await view.measure(360, 1000);
  await act(async () => view.scroller().props.onScroll(scroll(479)));
  assert.deepEqual(view.positions, []);
  await act(async () => view.scroller().props.onScroll(scroll(0)));
  await act(async () => moveAppToBackground());
  assert.deepEqual(view.positions, [{ pageId: 'first', scrollTop: 0 }]);
});

test('an immediate user scroll replaces a coalesced restore echo, after obsolete layout callbacks', async (t) => {
  const view = await mount(t, [first], async () => ({ pageId: 'first', scrollTop: 480 }));
  await view.measure(360, 480);
  await view.contentHeight(1000);
  assert.deepEqual(view.offsets, [120, 480]);
  await act(async () => {
    view.scroller().props.onScroll(scroll(0));
    view.scroller().props.onScroll(scroll(119));
  });
  await act(async () => moveAppToBackground());
  assert.deepEqual(view.positions, []);

  await act(async () => view.scroller().props.onScroll(scroll(555)));
  await act(async () => moveAppToBackground());
  assert.deepEqual(view.positions, [{ pageId: 'first', scrollTop: 555 }]);
});

test('a remote reorder preserves the implicit page and its unsaved diagram label', async (t) => {
  const view = await mount(t, [first, second]);
  await view.measure(400, 920);
  await view.press('Edit label');
  await act(async () => view.input().props.onChangeText('My unsaved label'));
  await view.show([second, first]);
  assert.equal(view.button('First').props.accessibilityState.selected, true);
  assert.equal(view.input().props.value, 'My unsaved label');
});

test('a saved passage copies its inline and multiline equations', async (t) => {
  const inline = String.raw`\sqrt{ x }`;
  const block = '\n  a + b\n  = c\n';
  const clipboard: string[] = [];
  t.mock.method(Clipboard, 'setString', (value: string) => clipboard.push(value));
  const passage: NotebookPage = {
    ...first,
    blocks: [{ id: 'passage', kind: 'passage', author: 'learner', createdBy: 'learner', source: null,
      text: `$${inline}$\n\n$$${block}$$` }],
  };
  const view = await mount(t, [passage]);
  await view.press('Copy LaTeX');
  await view.press('Copy LaTeX');
  assert.deepEqual(clipboard, [inline, block]);
});

const duplicateText = '**First** $x^2$, then $x^2$. Keep the `literal $x^2$`.';
const mathPage: NotebookPage = {
  ...first,
  blocks: [
    { id: 'math', kind: 'passage', author: 'learner', createdBy: 'learner', source: null, text: duplicateText },
    ...first.blocks,
  ],
};

test('activating the second identical rendered equation focuses the editor and cancel restores its trigger', async (t) => {
  const view = await mount(t, [mathPage]);
  const buttons = view.equationButtons();
  assert.deepEqual(buttons.map(({ props }) => [props.accessibilityRole, props.accessibilityLabel, props.disabled]), [
    ['button', 'Edit equation: x^2', false], ['button', 'Edit equation: x^2', false],
  ]);
  await act(async () => buttons[1]!.props.onPress());
  assert.equal(view.latexField()?.props.value, 'x^2');
  assert.equal(view.latexField()?.props.autoFocus, true);
  await act(async () => view.latexField()!.props.onChangeText('x^9'));
  await view.press('Cancel equation');
  assert.equal(view.latexField(), undefined);
  assert.deepEqual(view.focused, ['Equation 2']);
  assert.deepEqual(view.commands, []);
  assert.deepEqual(view.equationButtons().map(({ props }) => props.accessibilityLabel), ['Edit equation: x^2', 'Edit equation: x^2']);
});

test('saving replaces only the activated equation and restores focus after the saved page updates', async (t) => {
  let acknowledge!: (receipt: object) => void;
  const view = await mount(t, [mathPage], undefined, () => new Promise((resolve) => { acknowledge = resolve; }));
  const updatedText = '**First** $x^2$, then $x^3$. Keep the `literal $x^2$`.';
  await act(async () => view.equationButtons()[1]!.props.onPress());
  await act(async () => view.latexField()!.props.onChangeText('x^3'));
  await view.press('Save equation');
  assert.deepEqual(view.commands.map(({ commandId: _id, ...command }) => command), [{
    kind: 'notebook.compose', pageId: mathPage.id, expectedRevision: 1,
    blocks: [
      { id: 'math', kind: 'passage', text: updatedText },
      { id: 'diagram', kind: 'diagram', objectIds: ['ring'] },
    ],
  }]);
  assert.equal(view.button('Cancel equation').props.disabled, true);
  assert.deepEqual(view.focused, []);
  await view.show([{ ...mathPage, revision: 2, blocks: [
    { ...mathPage.blocks[0]!, kind: 'passage', text: updatedText }, ...first.blocks,
  ] }]);
  await act(async () => acknowledge({}));
  assert.equal(view.latexField(), undefined);
  assert.deepEqual(view.focused, ['Equation 2']);
  assert.deepEqual(view.equationButtons().map(({ props }) => props.accessibilityLabel), ['Edit equation: x^2', 'Edit equation: x^3']);
  await act(async () => view.equationButtons()[1]!.props.onPress());
  assert.equal(view.latexField()?.props.value, 'x^3');
});

test('editing a quoted block equation preserves its Markdown continuation markers', async (t) => {
  const view = await mount(t, [{ ...mathPage, blocks: [{
    id: 'math', kind: 'passage', author: 'learner', createdBy: 'learner', source: null,
    text: '> Proof $$a\n> = b$$',
  }] }]);
  await act(async () => view.equationButtons()[0]!.props.onPress());
  assert.equal(view.latexField()?.props.value, 'a\n= b');
  assert.equal(view.button('Block equation').props.accessibilityState.selected, true);
  await act(async () => view.latexField()!.props.onChangeText('c\n= b'));
  await view.press('Save equation');
  const command = view.commands[0];
  assert.ok(command?.kind === 'notebook.compose');
  assert.deepEqual(command.blocks, [{ id: 'math', kind: 'passage', text: '> Proof $$c\n> = b$$' }]);
});

test('inserting after line 1 focuses line 2 and reopens the saved derivation in aligned columns', async (t) => {
  const lines = [String.raw`  2x + \frac{ 4 }{2} = 8 `, '  2x = 6', ' x = 3  '];
  const separator = String.raw`\\`;
  const passage = (rows: string[]) => `Solve for x.\n\n$$${rows.join(separator)}$$\n\nCheck the result.`;
  const block = { id: 'math', kind: 'passage' as const, author: 'learner' as const, createdBy: 'learner' as const,
    source: null, text: passage(lines) };
  const savedPage = { ...mathPage, blocks: [block] };
  const view = await mount(t, [savedPage]);
  await act(async () => view.equationButtons()[0]!.props.onPress());
  await act(async () => view.lineButton(1).props.onPress());
  assert.equal(view.latexField()?.props.value, lines[0]);
  const focusCount = view.focused.length;
  await view.press('Insert after line 1');
  assert.deepEqual(view.focused.slice(focusCount), ['LaTeX input']);
  assert.equal(view.lineButton(2).props.accessibilityState.selected, true);
  assert.equal(view.latexField()?.props.accessibilityLabel, 'LaTeX for line 2');
  assert.equal(view.latexField()?.props.value, '');
  assert.deepEqual(view.latexField()?.props.selection, { start: 0, end: 0 });

  const inserted = '  2x + 2 = 8 ';
  await act(async () => view.latexField()!.props.onChangeText(inserted));
  await view.press('Save equation');
  const command = view.commands[0];
  assert.ok(command?.kind === 'notebook.compose');
  const expected = [lines[0]!, inserted, ...lines.slice(1)];
  assert.deepEqual(command.blocks, [{ id: block.id, kind: 'passage', text: passage(expected) }]);
  assert.equal(view.latexField(), undefined);

  const saved = command.blocks[0]!;
  assert.ok(saved.kind === 'passage');
  const reopened = await mount(t, [{ ...savedPage, revision: 2, blocks: [{ ...block, text: saved.text }] }]);
  const equation = reopened.equationButtons()[0]!;
  const cells = equation.findAllByType('NativeView').filter((node) => node.props.onLayout);
  assert.equal(cells.length, expected.length * 2);
  for (const cell of cells.filter((_, index) => index % 2 === 1)) {
    const glyphs = cell.findAllByType('NativeText').map((node) => node.children.join('')).join('');
    assert.match(glyphs, /^=/);
  }
  await act(async () => {
    cells.forEach((cell, index) => cell.props.onLayout({ nativeEvent: { layout: { width: 30 + index * 10 } } }));
  });
  // Every equals sign starts after the same measured left column width.
  for (const cell of cells.filter((_, index) => index % 2 === 0)) {
    assert.deepEqual(cell.parent?.props.style[1], { width: 98 });
  }
  await act(async () => equation.props.onPress());
  for (const [index, source] of expected.entries()) {
    await act(async () => reopened.lineButton(index + 1).props.onPress());
    assert.equal(reopened.latexField()?.props.value, source);
  }
});

test('a failed equation save keeps the draft and a newer passage blocks a stale replacement', async (t) => {
  const view = await mount(t, [mathPage], undefined, async () => { throw new Error('The save failed'); });
  await act(async () => view.equationButtons()[1]!.props.onPress());
  await act(async () => view.latexField()!.props.onChangeText('x^3'));
  await view.press('Save equation');
  assert.equal(view.latexField()?.props.value, 'x^3');
  assert.equal(view.button('Save equation').props.disabled, false);
  assert.deepEqual(view.focused, []);

  await view.show([{ ...mathPage, revision: 2, blocks: [
    { ...mathPage.blocks[0]!, kind: 'passage', text: `Updated. ${duplicateText}` }, ...first.blocks,
  ] }]);
  assert.equal(view.button('Save equation').props.disabled, true);
  await view.press('Save equation');
  assert.equal(view.commands.length, 1);
  await view.press('Cancel equation');
  assert.equal(view.latexField(), undefined);
});
