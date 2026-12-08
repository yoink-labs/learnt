import { useEffect, useRef, useState } from "react";
import {
  CODE_PREDICTION_MAX, CODE_TESTS_MAX, CODE_TIMEOUT_MS, codeRunPreview, codeRunStatusText,
  type CanvasObject, type CodeRun, type CodeRunHistory, type SelectionAttachment,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { errorText, Intents } from "../chat.ts";

interface Props {
  lessonId: string;
  draft: CanvasObject;
  display: string;
  connected: boolean;
  ready: boolean;
  requiresPrediction: boolean;
  onDiscuss(attachment: SelectionAttachment): void;
}

export function CodeRuns({ lessonId, draft, display, connected, ready, requiresPrediction, onDiscuss }: Props) {
  const testKey = `learnt:tests:${lessonId}:${draft.id}`;
  const [tests, setTests] = useState<string | null>(() => {
    try { return sessionStorage.getItem(testKey); } catch { return null; }
  });
  const [latest, setLatest] = useState<CodeRunHistory | null>(null);
  const [older, setOlder] = useState<CodeRunHistory | null>(null);
  const [selected, setSelected] = useState("");
  const [action, setAction] = useState<"start" | "cancel" | "older" | null>(null);
  const [error, setError] = useState("");
  const [prediction, setPrediction] = useState("");
  const [loadError, setLoadError] = useState("");
  const intents = useRef(new Intents());

  const runs = [...(latest?.runs ?? []), ...(older?.runs ?? []).filter((run) => !latest?.runs.some(({ id }) => id === run.id))];
  const active = latest?.runs.find((run) => run.status === "running");
  const showing = runs.find((run) => run.id === selected) ?? runs[0];
  const testSource = tests ?? latest?.runs[0]?.tests ?? "";
  const before = older ? older.before : latest?.before;
  const showingCurrent = showing?.revision.revision === draft.revision && showing.source === display;
  const canStart = ready && latest !== null && !action && !active && (!requiresPrediction || !!prediction.trim());

  useEffect(() => {
    if (!connected || action) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let running = false;
      try {
        const history = await api.codeRuns(lessonId);
        if (disposed) return;
        running = history.runs.some((run) => run.status === "running");
        setLatest(history);
        setLoadError("");
      } catch (err) {
        if (disposed) return;
        setLoadError(errorText(err));
      }
      timer = setTimeout(() => void refresh(), running ? 250 : 3_000);
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [lessonId, connected, action]);

  const editTests = (value: string) => {
    setTests(value);
    try { sessionStorage.setItem(testKey, value); } catch { /* The editor still works without storage. */ }
  };

  const put = (run: CodeRun) => setLatest((history) => ({
    runs: history?.runs.some(({ id }) => id === run.id)
      ? history.runs.map((item) => item.id === run.id ? run : item)
      : [run, ...(history?.runs ?? [])],
    before: history?.before ?? null,
  }));

  const start = async () => {
    const revision = { objectId: draft.id, revision: draft.revision };
    const input = { revision, tests: testSource, ...(requiresPrediction && { prediction }) };
    const key = JSON.stringify(input);
    if (intents.current.busy(key) || !canStart) return;
    setAction("start");
    setError("");
    try {
      await intents.current.once(key, async (commandId) => {
        const run = await api.startCodeRun(lessonId, { commandId, ...input });
        put(run);
        setSelected(run.id);
        setPrediction("");
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAction(null);
    }
  };

  const cancel = async () => {
    if (!active || action) return;
    setAction("cancel");
    setError("");
    try {
      const run = await api.cancelCodeRun(lessonId, active.id);
      put(run);
      setSelected(run.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAction(null);
    }
  };

  const loadOlder = async () => {
    if (!before || action) return;
    setAction("older");
    setError("");
    try {
      const page = await api.codeRuns(lessonId, before);
      setOlder((previous) => ({ runs: [...(previous?.runs ?? []), ...page.runs], before: page.before }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAction(null);
    }
  };

  return (
    <section className="work__runner" aria-label="Run code and tests">
      <details className="work__paper work__tests">
        <summary>Tests <span className="meta">Optional</span></summary>
        <p className="meta" id="work-test-help">Use <code>test(name, callback)</code> and <code>assert.equal(actual, expected)</code> for synchronous JavaScript tests.</p>
        <textarea className="work__source work__source--code" aria-label="JavaScript tests" aria-describedby="work-test-help"
          value={testSource} maxLength={CODE_TESTS_MAX} spellCheck={false}
          placeholder={'test("adds two numbers", () => assert.equal(add(2, 3), 5));'}
          onChange={(event) => editTests(event.target.value)} />
      </details>
      {requiresPrediction && <label className="work__prediction work__paper">
        <span>What will this code print?</span>
        <textarea className="work__source work__source--code" value={prediction} maxLength={CODE_PREDICTION_MAX}
          onChange={(event) => setPrediction(event.target.value)} spellCheck={false} disabled={action === "start"}
          placeholder='Enter your prediction (or “No output”)' required />
      </label>}
      <div className="work__actions">
        <button type="button" className="btn btn--primary btn--small" disabled={!canStart}
          onClick={() => void start()}>{action === "start" ? "Starting…" : testSource.trim() ? "Run code and tests" : "Run code"}</button>
        {active && <button type="button" className="btn btn--secondary btn--small" disabled={!connected || !!action}
          onClick={() => void cancel()}>{action === "cancel" ? "Cancelling…" : "Cancel run"}</button>}
        <span className="meta">JavaScript · {CODE_TIMEOUT_MS / 1_000}s limit</span>
      </div>
      {(error || loadError) && <p className="work__error" role="alert">{error || loadError}</p>}
      {showing && (
        <div className="work__paper" aria-label="Code run history">
          <div className="work__paper-head">
            <span role="status">{codeRunStatusText[showing.status]} · Revision {showing.revision.revision}</span>
            <select aria-label="Saved code attempt" value={showing.id} onChange={(event) => setSelected(event.target.value)}>
              {runs.map((run) => <option key={run.id} value={run.id}>
                {new Date(run.startedAt).toLocaleTimeString()} · Rev {run.revision.revision} · {codeRunStatusText[run.status]}
              </option>)}
            </select>
          </div>
          <div className="work__run-detail">
            <details key={showing.id} open={!showingCurrent}>
              <summary>Submitted code{showing.tests.trim() ? " and tests" : ""}</summary>
              <pre aria-label="Submitted code">{showing.source}</pre>
              {showing.tests.trim() && <pre aria-label="Submitted tests">{showing.tests}</pre>}
            </details>
            <div className={showing.prediction != null ? "work__run-comparison" : undefined}>
              {showing.prediction != null && <div className="work__run-result">
                <h3>Your prediction</h3>
                <pre className="work__run-output" aria-label="Saved prediction">{showing.prediction}</pre>
              </div>}
              <div className="work__run-result">
                {showing.prediction != null && <h3>Actual output</h3>}
                <div className="work__run-output" aria-label="Run output">
                  {showing.updates.length ? showing.updates.map((update, index) => {
                    if (update.type === "truncated") return <p key={index} className="meta">Output limit reached. Additional output was omitted.</p>;
                    if (update.type === "test") return <p key={index} className={update.result.passed ? "" : "work__error"}>
                      {update.result.passed ? "PASS" : "FAIL"} · {update.result.name}{update.result.detail && ` · ${update.result.detail}`}
                    </p>;
                    return <pre key={index} className={update.stream === "stderr" ? "work__error" : undefined}>{update.text}</pre>;
                  }) : <span className="meta">{showing.status === "running" ? "Waiting for output…" : "No output."}</span>}
                </div>
              </div>
            </div>
            {(showing.status !== "running" || before) && <div className="work__actions">
              {showing.status !== "running" && <button type="button" className="btn btn--secondary btn--small"
                onClick={() => onDiscuss({ kind: "code_run", runId: showing.id, preview: codeRunPreview(showing) })}>
                Discuss this run
              </button>}
              {before && <button type="button" className="link-btn" disabled={!connected || !!action} onClick={() => void loadOlder()}>Load older attempts</button>}
            </div>}
          </div>
        </div>
      )}
    </section>
  );
}
