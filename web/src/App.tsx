import { useEffect, useRef, useState } from "react";
import { pruneMissingRecentLessons, type SessionInfo } from "@learnt/protocol";
import { api, HttpError, libraryApi } from "./api.ts";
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
import { OfflineLessons } from "./offline/OfflineLessons.tsx";
import { browserBindingRevision, onRecentLessonsChanged, recentLessons, WEB_LIBRARY } from "./offline/storage.ts";
import { navigate, useRoute } from "./router.ts";

type SessionState = { kind: "loading" } | { kind: "ok"; session: SessionInfo } | { kind: "signed-out" } | { kind: "offline" } | { kind: "unavailable"; message: string };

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
  const [openClassroom, setOpenClassroom] = useState<{ lessonId: string; navigation: number; session: SessionInfo }>();
  const [stagedFiles, setStagedFiles] = useState(() => new Map<string, PickedFile[]>());
  const practiceDrafts = useRef(new Map<string, PracticeComposerDrafts>());

  const lessonRoute = route.name === "lesson" ? route.lessonId : null;
  const [retry, setRetry] = useState(0);
  const denied = useRef(false);
  const checkedLibrary = useRef<string | undefined | null>(null);
  const previousLibrary = useRef<string | undefined>(undefined);
  useEffect(() => {
    return onRecentLessonsChanged(({ data }) => {
      if (data?.removedLesson) {
        setOpenClassroom((visit) => visit?.lessonId === data.removedLesson ? undefined : visit);
      }
      if (!data?.rebound) return;
      setOpenClassroom(undefined);
      checkedLibrary.current = null;
      setStagedFiles(new Map());
      practiceDrafts.current.clear();
      denied.current = true;
      setSession({ kind: "signed-out" });
      setRetry((value) => value + 1);
    });
  }, []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController;
    const refresh = async () => {
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 4000);
      const revision = await browserBindingRevision().catch(() => undefined);
      try {
        const current = await api.session(request.signal);
        if (!active) return;
        denied.current = false;
        if (previousLibrary.current && previousLibrary.current !== current.fingerprint) {
          setStagedFiles(new Map());
          practiceDrafts.current.clear();
        }
        previousLibrary.current = current.fingerprint;
        if (checkedLibrary.current !== current.fingerprint) {
          if (!await recentLessons.bind(WEB_LIBRARY, current.fingerprint, revision).catch(() => true)) return;
          if (!active) return;
          if (current.fingerprint) {
            await pruneMissingRecentLessons(recentLessons, WEB_LIBRARY, current.fingerprint, libraryApi(current.fingerprint), request.signal).catch(() => {});
          }
          if (!active) return;
          checkedLibrary.current = current.fingerprint;
        }
        if (active) setSession((previous) => previous.kind === "ok" &&
          previous.session.fingerprint === current.fingerprint && previous.session.demo === current.demo
          ? previous : { kind: "ok", session: current });
      } catch (error) {
        if (!active) return;
        const e = error as HttpError;
        checkedLibrary.current = null;
        if (e.status === 401 || e.status === 403) {
          denied.current = true;
          setStagedFiles(new Map());
          practiceDrafts.current.clear();
          if (!await recentLessons.bind(WEB_LIBRARY, undefined, revision).catch(() => true)) return;
          if (active) setSession({ kind: "signed-out" });
        } else if ([0, 502, 503, 504].includes(e.status)) {
          if (!denied.current) setSession({ kind: "offline" });
        } else {
          setSession({ kind: "unavailable", message: e.message });
        }
      } finally {
        clearTimeout(timeout);
        if (active) timer = setTimeout(refresh, 3000);
      }
    };
    void refresh();
    return () => { active = false; request?.abort(); clearTimeout(timer); };
  }, [lessonRoute, retry]);

  const signedIn = session.kind === "ok";
  // The open classroom owns in-flight commands, drafts and its event cursor.
  // A fresh visit during an outage uses the saved copy instead.
  useEffect(() => {
    if (session.kind === "ok" && lessonRoute) {
      setOpenClassroom({ lessonId: lessonRoute, navigation, session: session.session });
    } else if (session.kind !== "offline") {
      setOpenClassroom(undefined);
    }
  }, [session, lessonRoute, navigation]);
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
    signOut={() => {
      denied.current = true;
      setRetry((value) => value + 1);
      setStagedFiles(new Map());
      practiceDrafts.current.clear();
      checkedLibrary.current = null;
      void recentLessons.bind(WEB_LIBRARY, undefined).catch(() => {});
      setSession({ kind: "signed-out" });
    }} />;
  if (session.kind === "loading") return <div className="center-note">Opening learnt…</div>;
  if (session.kind === "signed-out")
    return (
      <div className="center-note">
        <h1>Open learnt from its launcher</h1>
        <p>This browser isn't signed in to the learnt host. Start learnt on your Mac; it opens a signed-in window for you.</p>
        <a className="btn btn--secondary" href="#/practice">Offline practice</a>
      </div>
    );
  if (session.kind === "unavailable") return <div className="center-note">
    <h1>Can't open learnt</h1>
    <p>{session.message}</p>
    <a className="btn btn--secondary" href="#/practice">Offline practice</a>
    <button className="btn btn--secondary" onClick={() => setRetry((value) => value + 1)}>Retry</button>
  </div>;

  const offline = session.kind === "offline";
  const offlineView = offline && <OfflineLessons lessonId={lessonRoute} target={route.name === "lesson" ? route.target : undefined}
    retry={() => setRetry((value) => value + 1)} />;
  if (route.name === "lesson") {
    const { lessonId, target } = route;
    const classroomSession = session.kind === "ok" ? session.session
      : openClassroom?.lessonId === lessonId && openClassroom.navigation === navigation ? openClassroom.session : undefined;
    if (!classroomSession) return offlineView;
    const draftScope = `${classroomSession.fingerprint ?? "legacy"}:${lessonId}`;
    return <Classroom key={draftScope} lessonId={lessonId} target={target}
          library={classroomSession.fingerprint} connections={route.connections} demo={classroomSession.demo} appearance={appearance}
          practiceDrafts={practiceDrafts.current}
          files={stagedFiles.get(draftScope) ?? []}
          setFiles={(update) => setStagedFiles((current) => {
            const files = update(current.get(draftScope) ?? []);
            const next = new Map(current);
            if (files.length) next.set(draftScope, files);
            else next.delete(draftScope);
            return next;
          })} />;
  }
  if (offline) return offlineView;

  const demo = session.session.demo;
  if (route.name === "concepts") return <ConceptPage key={route.conceptId} demo={demo} conceptId={route.conceptId} />;
  if (route.name === "assessments") return <AssessmentsPage key={route.runId ?? "library"} runId={route.runId}
    attemptId={route.attemptId} demo={demo} />;
  if (route.name === "catalog") return <Catalog key={String(route.installed)} installed={route.installed} />;
  if (route.name === "bank") return <QuestionBank cardId={route.cardId} demo={demo} />;
  if (route.name === "library") return <LibraryPage key={navigation} query={route.query} filter={route.filter} demo={demo} />;
  if (route.name === "study") return <StudyPage key={route.goalId ?? (route.creating ? "new" : "active")} {...route} demo={demo} />;
  return <Home key={session.session.fingerprint} library={session.session.fingerprint} demo={demo} searchShortcut={appearance.shortcuts.search} />;
}
