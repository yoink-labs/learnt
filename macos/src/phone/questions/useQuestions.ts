import { useEffect, useMemo, useState } from 'react';
import {
  AnswerStore, currentQuestion, HttpError, newCommandId, type RecordEvidenceResult, type SubmitAnswerResult,
} from '@learnt/protocol';
import type { HostConnection } from '../../host';

export function useQuestions(conn: Pick<HostConnection, 'api'>, lessonId: string, sequence: number | undefined, onRevoked: () => void) {
  const controller = useMemo(() => {
    const active = { current: true };
    async function request<T>(op: () => Promise<T>): Promise<T> {
      try {
        return await op();
      } catch (error) {
        if (active.current && error instanceof HttpError && error.status === 401) onRevoked();
        throw error;
      }
    }
    const store = new AnswerStore(lessonId, {
      questions: (id) => request(() => conn.api.questions(id)),
      submit: (id, command) => request(() => conn.api.command<SubmitAnswerResult>(id, command)),
      record: (id, command) => request(() => conn.api.command<RecordEvidenceResult>(id, command)),
      saveDraft: (id, questionId, text) => request(() => conn.api.saveQuestionDraft(id, questionId, text)),
      newId: newCommandId,
    });
    return { store, active };
  }, [conn, lessonId, onRevoked]);
  const { store, active } = controller;
  const [view, setView] = useState(store.state);
  useEffect(() => {
    active.current = true;
    setView(store.state);
    const off = store.subscribe(setView);
    return () => { active.current = false; off(); };
  }, [active, store]);
  useEffect(() => {
    if (sequence !== undefined) store.noteSequence(sequence);
  }, [sequence, store]);

  return { store, view, current: currentQuestion(view) };
}

export type LessonQuestionsController = ReturnType<typeof useQuestions>;
