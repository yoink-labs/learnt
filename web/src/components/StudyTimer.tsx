import { useEffect, useRef, useState } from "react";
import { STUDY_CLOCK_LABEL, StudyClock, studyDuration, studyTargetLabel, type StudyClockView } from "@learnt/protocol";
import { api } from "../api.ts";
import "./study-timer.css";

export function StudyTimer({ lessonId }: { lessonId: string }) {
  const timer = useRef<StudyClock | null>(null);
  const [view, setView] = useState<StudyClockView | null>(null);
  const [edit, setEdit] = useState<{ minutes: string; revision: number } | null>(null);

  useEffect(() => {
    const focused = () => document.visibilityState === "visible" && document.hasFocus();
    const clock = new StudyClock(api, lessonId, focused(), setView);
    timer.current = clock;
    const focus = () => clock.focus(focused());
    const blur = () => clock.focus(false);
    const input = () => clock.activity();
    const inputEvents = ["keydown", "pointerdown", "pointermove", "wheel", "input"] as const;
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", blur);
    window.addEventListener("pageshow", focus);
    for (const event of inputEvents) window.addEventListener(event, input, { capture: true, passive: true });
    return () => {
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", blur);
      window.removeEventListener("pageshow", focus);
      for (const event of inputEvents) window.removeEventListener(event, input, true);
      timer.current = null;
      clock.close();
    };
  }, [lessonId]);

  const time = view?.time;
  return <section className="study-timer" aria-label="Study time">
    <div className="study-timer__readout">
      <span className={`status-dot${view?.status === "active" ? "" : " status-dot--off"}`} aria-hidden="true" />
      <strong aria-label="Minutes and seconds of active study">{time ? studyDuration(time.activeMs) : "–:––"}</strong>
      <span className="meta" role="status">{STUDY_CLOCK_LABEL[view?.status ?? "loading"]}</span>
    </div>
    <div className="study-timer__actions">
      <button type="button" className="btn btn--secondary btn--small" disabled={!time || time.tracking === false || view?.busy || view?.status === "disconnected"}
        onClick={() => timer.current?.pauseOrResume()}>{time?.manualPaused ? "Resume timer" : "Pause timer"}</button>
      {!edit && <button type="button" className="link-btn" disabled={!time || view.busy || view.status === "disconnected"}
        onClick={() => time && setEdit({ minutes: String(Math.round(time.activeMs / 60_000)), revision: time.revision })}>Correct minutes</button>}
      {time?.goalId && <a className="study-link" href={`#/study/${encodeURIComponent(time.goalId)}`}>Study plan</a>}
    </div>
    {time?.targetProgress && <div className="study-timer__actions">
      {[studyTargetLabel(time.targetProgress.daily, "Daily"), studyTargetLabel(time.targetProgress.weekly, "Weekly")].map((label) =>
        label && <small className="meta" key={label}>{label}</small>)}
    </div>}
    {edit && <form className="study-timer__actions" onSubmit={(event) => {
      event.preventDefault();
      void timer.current?.correct(Number(edit.minutes), edit.revision).then((saved) => { if (saved) setEdit(null); });
    }}>
      <label>Recorded minutes <input type="number" min="0" max="1000000" required value={edit.minutes}
        onChange={(event) => setEdit({ ...edit, minutes: event.target.value })} /></label>
      <button className="btn btn--primary btn--small" disabled={view?.busy || view?.status === "disconnected"}>Save minutes</button>
      <button type="button" className="link-btn" disabled={view?.busy} onClick={() => setEdit(null)}>Cancel</button>
    </form>}
    {view?.error && <p className="form-error" role="alert">{view.error}</p>}
  </section>;
}
