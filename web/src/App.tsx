import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "@learnt/protocol";
import { api, HttpError } from "./api.ts";
import { ConceptPage } from "./concepts/Concepts.tsx";
import { Classroom, type PracticeComposerDrafts } from "./components/Classroom.tsx";
import { StudyPage } from "./components/StudyPlan.tsx";
import { AssessmentsPage } from "./assessment/AssessmentsPage.tsx";
import { practiceShelf, syncPracticeIfPending } from "./practice/storage.ts";
import { PracticePage } from "./practice/PracticePage.tsx";
import { Home } from "./components/Home.tsx";
import { QuestionBank } from "./bank/QuestionBank.tsx";
import type { PickedFile } from "./attachments/files.ts";
import { Catalog } from "./catalog/Catalog.tsx";
import { LibraryPage } from "./search/LibraryPage.tsx";
import { APPEARANCE_KEY, applyAppearance, embeddedMac, useAppearance, useShortcut } from "./settings/appearance.ts";
import { Settings } from "./settings/Settings.tsx";
import { SECTIONS } from "./settings/sections.ts";
import { navigate, useRoute } from "./router.ts";

type SessionState = { kind: "loading" } | { kind: "ok"; session: SessionInfo } | { kind: "signed-out" } | { kind: "offline"; message: string };

export function App() {
  const { route, navigation } = useRoute();
  const [appearance, updateAppearance] = useAppearance();
  useShortcut(embeddedMac ? undefined : appearance.shortcuts.settings, () => { if (route.name !== "settings") navigate("/settings"); });
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyAppearance(appearance, document.documentElement, media.matches);
    apply();
    if (!embeddedMac) {
      try { localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance)); } catch { /* Storage may be unavailable. */ }
    }
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [appearance]);
  useEffect(() => {
    if (route.name === "practice") document.title = "Offline practice · learnt";
    if (route.name === "home") document.title = "learnt";
    if (route.name === "study") document.title = "Study plan · learnt";
    if (route.name === "settings") document.title = `${SECTIONS[route.section].label} · Settings · learnt`;
  }, [route]);
  const [session, setSession] = useState<SessionState>({ kind: "loading" });
  const [stagedFiles, setStagedFiles] = useState(() => new Map<string, PickedFile[]>());
  const practiceDrafts = useRef(new Map<string, PracticeComposerDrafts>());

  const viewingSettings = route.name === "settings";
  useEffect(() => {
    if (viewingSettings) return;
    let active = true;
    api
      .session()
      .then((s) => { if (active) setSession({ kind: "ok", session: s }); })
      .catch((e: HttpError) =>
        active && setSession(e.status === 401 ? { kind: "signed-out" } : { kind: "offline", message: e.message }),
      );
    return () => { active = false; };
  }, [viewingSettings]);

  const signedIn = session.kind === "ok";
  const viewingPractice = route.name === "practice";
  useEffect(() => {
    if (!signedIn || viewingPractice) return;
    let active = true;
    const retry = () => {
      void syncPracticeIfPending(practiceShelf, api.session, api.practiceUpload, () => active).catch(() => {});
    };
    void practiceShelf.load().then(retry).catch(() => {});
    window.addEventListener("online", retry);
    const timer = window.setInterval(retry, 5000);
    return () => {
      active = false;
      window.removeEventListener("online", retry);
      window.clearInterval(timer);
    };
  }, [signedIn, viewingPractice]);

  if (route.name === "practice") return <PracticePage key={route.goalId ?? "practice"} initialGoalId={route.goalId} />;
  if (route.name === "settings") return <Settings section={route.section} appearance={appearance} changeAppearance={updateAppearance}
    signOut={() => setSession({ kind: "signed-out" })} />;
  if (session.kind === "loading") return <div className="center-note">Opening learnt…</div>;
  if (session.kind === "signed-out")
    return (
      <div className="center-note">
        <h1>Open learnt from its launcher</h1>
        <p>This browser isn't signed in to the learnt host. Start learnt on your Mac; it opens a signed-in window for you.</p>
        <a className="btn btn--secondary" href="#/practice">Offline practice</a>
      </div>
    );
  if (session.kind === "offline")
    return (
      <div className="center-note">
        <h1>Can't reach the learnt host</h1>
        <p>{session.message}</p>
        <a className="btn btn--secondary" href="#/practice">Offline practice</a>
        <a className="btn btn--secondary" href="#/settings">Settings</a>
        <button className="btn btn--secondary" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    );

  const demo = session.session.demo;
  if (route.name === "concepts") return <ConceptPage demo={demo} />;
  if (route.name === "assessments") return <AssessmentsPage key={route.runId ?? "library"} runId={route.runId} demo={demo} />;
  if (route.name === "catalog") return <Catalog key={String(route.installed)} installed={route.installed} />;
  if (route.name === "bank") return <QuestionBank cardId={route.cardId} demo={demo} />;
  if (route.name === "library") return <LibraryPage key={navigation} query={route.query} filter={route.filter} demo={demo} />;
  if (route.name === "lesson") {
    const { lessonId, target } = route;
    return <Classroom key={lessonId} lessonId={lessonId} target={target} connections={route.connections} demo={demo} appearance={appearance}
      practiceDrafts={practiceDrafts.current}
      files={stagedFiles.get(lessonId) ?? []}
      setFiles={(update) => setStagedFiles((current) => {
        const files = update(current.get(lessonId) ?? []);
        const next = new Map(current);
        if (files.length) next.set(lessonId, files);
        else next.delete(lessonId);
        return next;
      })} />;
  }
  if (route.name === "study") return <StudyPage key={route.goalId ?? (route.creating ? "new" : "active")} {...route} demo={demo} />;
  return <Home demo={demo} searchShortcut={appearance.shortcuts.search} />;
}
