import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { AnswerStore, type AnswerTransport, type AnswerView, type CanvasState } from "@learnt/protocol";
import { api, HttpError, eventsUrl, libraryApi, newCommandId } from "../api.ts";
import { canvasApi } from "./canvasApi.ts";
import { CanvasSync, type CanvasTransport } from "./canvasSync.ts";
import { HistoryStore, type HistoryTransport, type HistoryView } from "./historyStore.ts";

const browserTransport: CanvasTransport = {
  snapshot: (lessonId) => api.snapshot(lessonId),
  command: (lessonId, command) => canvasApi.command(lessonId, command),
  connect({ onOpen, onFrame, onClose }) {
    const ws = new WebSocket(eventsUrl());
    ws.onopen = onOpen;
    ws.onmessage = (msg) => {
      try {
        onFrame(JSON.parse(String(msg.data)));
      } catch {
        /* ignore a malformed frame */
      }
    };
    ws.onclose = onClose;
    return {
      send: (frame) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(frame)),
      close: () => ws.close(),
    };
  },
  newId: (prefix) => (prefix === "cmd" ? newCommandId() : `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const historyTransport: HistoryTransport = {
  attempt: canvasApi.attempt,
  history: (lessonId) => canvasApi.history(lessonId),
  tutorUndoPreview: canvasApi.tutorUndoPreview,
  canvasAt: (lessonId, sequence) => canvasApi.canvasAt(lessonId, sequence),
  command: (lessonId, command) => canvasApi.historyCommand(lessonId, command),
  newId: () => newCommandId(),
};

const answerTransport: AnswerTransport = {
  questions: (lessonId) => canvasApi.questions(lessonId),
  saveAnswerDraft: api.saveAnswerDraft,
  submit: (lessonId, command) => canvasApi.submitAnswer(lessonId, command),
  record: (lessonId, command) => canvasApi.recordEvidence(lessonId, command),
  saveDraft: (lessonId, questionId, text) => canvasApi.saveQuestionDraft(lessonId, questionId, text),
  newId: () => newCommandId(),
};

/** The lesson canvas: committed objects, this client's pending edits and kept drafts, plus its history. */
export function useCanvas(lessonId: string, library?: string, selection?: {
  questionId: string | null;
  save: (questionId: string | null) => void;
}, diagnostic = false) {
  const saveSelection = selection?.save;
  const sync = useMemo(() => new CanvasSync(lessonId, browserTransport), [lessonId]);
  const history = useMemo(
    () => new HistoryStore(lessonId, historyTransport, () => sync.idle(), (objects) => sync.adopt(objects), () => sync.pendingGesture),
    [lessonId, sync],
  );
  // `beforeSubmit` lets the pane commit a pending keyboard move before the canvas is graded.
  const beforeSubmit = useMemo(() => ({ current: () => {} }), [lessonId]);
  const answers = useMemo(
    () => {
      const host = library ? libraryApi(library) : undefined;
      return new AnswerStore(
        lessonId,
        host ? {
          ...answerTransport,
          questions: host.questions,
          saveAnswerDraft: host.saveAnswerDraft,
          submit: (id, command) => host.command(id, command),
          record: (id, command) => host.command(id, command),
          saveDraft: host.saveQuestionDraft,
        } : answerTransport,
        async () => {
          beforeSubmit.current();
          await sync.idle();
          if (Object.keys(sync.state.conflicts).length) {
            throw new HttpError(409, "edit_conflict", "Resolve the conflicting canvas edit before checking your answer.");
          }

        },
        history,
        saveSelection,
      );
    },
    [lessonId, library, sync, history, beforeSubmit, saveSelection],
  );
  const [state, setState] = useState<CanvasState>(sync.state);
  const [answerView, setAnswerView] = useState<AnswerView>(answers.state);
  const [historyView, setHistoryView] = useState<HistoryView>(history.state);
  const [, setTick] = useState(0);

  useEffect(() => {
    setState(sync.state);
    const off = sync.subscribe((s) => {
      setState(s);
      setTick((t) => t + 1); // error / lastDeleted live on the sync object
      history.noteSequence(s.sequence);
      answers.noteSequence(s.sequence);
    });
    void sync.start();
    return () => {
      off();
      sync.stop();
    };
  }, [sync, history, answers]);

  useLayoutEffect(() => {
    setAnswerView(answers.state);
    return answers.subscribe(setAnswerView);
  }, [answers]);

  const selectedQuestionId = diagnostic ? null : selection?.questionId ?? null;
  useLayoutEffect(() => {
    answers.setAdvanceAfterSubmission(diagnostic);
    answers.restoreSelection(selectedQuestionId);
  }, [answers, diagnostic, selectedQuestionId]);

  useEffect(() => {
    setHistoryView(history.state);
    const off = history.subscribe(setHistoryView);
    void history.refresh();
    return () => {
      off();
    };
  }, [history]);

  return { sync, state, history, historyView, answers, answerView, beforeSubmit };
}
