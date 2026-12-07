import { NativeModules } from 'react-native';
import { newCommandId } from '@learnt/protocol';

export interface HomeAttempt {
  text: string;
  lesson: string;
  message: string;
}

interface HomeQuestion {
  text: string;
  attempt?: HomeAttempt;
}

type Questions = Record<string, HomeQuestion>;

const native = NativeModules.LearntLaunch;
// Older hosts may lack a fingerprint. Only a verified library identity is durable.
const sessionWindows = new WeakMap<object, Map<string, { question?: HomeQuestion }>>();
const clearListeners = new Map<string | object, Set<(text: string) => void>>();
let writes: Promise<unknown> = Promise.resolve();
const openWindows = new Map<string, number>();

/** Every Mac window registers while it is open, so another window never takes its question. */
export function openHomeWindow(windowId: string) {
  openWindows.set(windowId, (openWindows.get(windowId) ?? 0) + 1);
  return () => {
    const remaining = (openWindows.get(windowId) ?? 1) - 1;
    if (remaining) openWindows.set(windowId, remaining);
    else openWindows.delete(windowId);
  };
}

/** A damaged file starts fresh. Refusing it would leave Home unable to start any lesson. */
function parse(raw: string | null): Questions {
  try {
    const parsed: unknown = JSON.parse(raw ?? 'null');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Questions;
  } catch { /* Start fresh. */ }
  return {};
}

function saved(questions: Questions, key: string): HomeQuestion | undefined {
  const question: Partial<HomeQuestion> | undefined = questions[key];
  if (typeof question?.text !== 'string') return undefined;
  const attempt: Partial<HomeAttempt> | undefined = question.attempt;
  const complete = typeof attempt?.text === 'string' && typeof attempt.lesson === 'string' && typeof attempt.message === 'string';
  return complete ? question as HomeQuestion : { text: question.text };
}

function sessionWindow(connection: object, windowId: string) {
  const windows = sessionWindows.get(connection) ?? new Map<string, { question?: HomeQuestion }>();
  const window = windows.get(windowId) ?? {};
  windows.set(windowId, window);
  sessionWindows.set(connection, windows);
  return window;
}

export function homeQuestionStorage(fingerprint: string | undefined, windowId: string, connection: object) {
  const legacyKey = `library:${fingerprint}`;
  // Sibling windows own separate drafts and retries.
  const windows = `${legacyKey}:window:`;
  const key = `${windows}${windowId}`;
  // macOS keeps a window's ID only when it restores that window. After an ordinary quit the next
  // window has a new ID, so it takes the newest question left by a window that is no longer open.
  const abandoned = (questions: Questions) => Object.keys(questions).reverse().find((other) =>
    other.startsWith(windows) && !openWindows.has(other.slice(windows.length)) && saved(questions, other));
  const fallback = fingerprint ? undefined : sessionWindow(connection, windowId);
  const scope = fallback ?? key;

  function update<T extends HomeQuestion | undefined>(change: (previous: HomeQuestion | undefined) => T, adopt = false) {
    const next = writes.then(async () => {
      if (fallback) {
        const question = change(fallback.question);
        fallback.question = question;
        return question;
      }

      for (let i = 0; i < 10; i++) {
        const raw: string | null = await native.readHomeQuestions();
        const questions = parse(raw);
        const windowQuestion = saved(questions, key);
        // Claim an older library-wide draft once. The atomic write makes it private to this window.
        const claimed = windowQuestion ? undefined
          : saved(questions, legacyKey) ? legacyKey : adopt ? abandoned(questions) : undefined;
        const previous = windowQuestion ?? (claimed ? saved(questions, claimed) : undefined);
        const question = change(previous);
        if (question === previous && !claimed) return question;
        if (claimed) delete questions[claimed];
        if (question) questions[key] = question;
        else delete questions[key];
        if (await native.writeHomeQuestions(JSON.stringify(questions), raw)) return question;
      }
      throw new Error('Another window is saving Home questions. Try again.');
    });
    writes = next.catch(() => {});
    return next;
  }

  return {
    read() {
      return update((previous) => previous, true);
    },
    edit(text: string) {
      return update((previous) => text ? { text, attempt: previous?.attempt } : undefined);
    },
    async prepare(text: string) {
      const candidate = { text: text.trim(), lesson: newCommandId(), message: newCommandId() };
      const question = await update((previous) => ({
        text,
        attempt: previous?.attempt?.text === candidate.text ? previous.attempt : candidate,
      }));
      return question.attempt;
    },
    async clear(attempt: HomeAttempt) {
      const remaining = await update((previous) =>
        previous?.attempt?.message === attempt.message && previous.text.trim() === attempt.text ? undefined : previous);
      if (!remaining) clearListeners.get(scope)?.forEach((listener) => listener(attempt.text));
    },
    onClear(listener: (text: string) => void) {
      const listeners = clearListeners.get(scope) ?? new Set();
      listeners.add(listener);
      clearListeners.set(scope, listeners);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) clearListeners.delete(scope);
      };
    },
  };
}
