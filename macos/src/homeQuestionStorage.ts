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
const sessionQuestions = new WeakMap<object, HomeQuestion>();
const clearListeners = new Map<string | object, Set<(text: string) => void>>();
let writes: Promise<unknown> = Promise.resolve();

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

export function homeQuestionStorage(fingerprint: string | undefined, connection: object) {
  const key = fingerprint ? `library:${fingerprint}` : undefined;
  const scope = key ?? connection;

  function update<T extends HomeQuestion | undefined>(change: (previous: HomeQuestion | undefined) => T) {
    const next = writes.then(async () => {
      if (!key) {
        const question = change(sessionQuestions.get(connection));
        if (question) sessionQuestions.set(connection, question);
        else sessionQuestions.delete(connection);
        return question;
      }

      for (let i = 0; i < 10; i++) {
        const raw: string | null = await native.readHomeQuestions();
        const questions = parse(raw);
        const previous = saved(questions, key);
        const question = change(previous);
        if (question === previous) return question;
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
    async read() {
      await writes;
      return key ? saved(parse(await native.readHomeQuestions()), key) : sessionQuestions.get(connection);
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
