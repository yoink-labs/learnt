import { useEffect, useState } from "react";
import type { SessionInfo } from "@learnt/protocol";
import { api, HttpError } from "./api.ts";
import { Classroom } from "./components/Classroom.tsx";
import { StudyPage } from "./components/StudyPlan.tsx";
import { Home } from "./components/Home.tsx";
import { QuestionBank } from "./bank/QuestionBank.tsx";
import { LibraryPage } from "./search/LibraryPage.tsx";
import { useRoute } from "./router.ts";

type SessionState = { kind: "loading" } | { kind: "ok"; session: SessionInfo } | { kind: "signed-out" } | { kind: "offline"; message: string };

export function App() {
  const { route, navigation } = useRoute();
  const [session, setSession] = useState<SessionState>({ kind: "loading" });

  useEffect(() => {
    api
      .session()
      .then((s) => setSession({ kind: "ok", session: s }))
      .catch((e: HttpError) =>
        setSession(e.status === 401 ? { kind: "signed-out" } : { kind: "offline", message: e.message }),
      );
  }, []);

  if (session.kind === "loading") return <div className="center-note">Opening learnt…</div>;
  if (session.kind === "signed-out")
    return (
      <div className="center-note">
        <h1>Open learnt from its launcher</h1>
        <p>This browser isn't signed in to the learnt host. Start learnt on your Mac; it opens a signed-in window for you.</p>
      </div>
    );
  if (session.kind === "offline")
    return (
      <div className="center-note">
        <h1>Can't reach the learnt host</h1>
        <p>{session.message}</p>
        <button className="btn btn--secondary" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    );

  const demo = session.session.demo;
  if (route.name === "bank") return <QuestionBank cardId={route.cardId} demo={demo} />;
  if (route.name === "library") return <LibraryPage key={navigation} query={route.query} filter={route.filter} demo={demo} />;
  if (route.name === "lesson") return <Classroom key={route.lessonId} lessonId={route.lessonId} target={route.target} demo={demo} />;
  if (route.name === "study") return <StudyPage key={route.goalId ?? (route.creating ? "new" : "active")} {...route} demo={demo} />;
  return <Home demo={demo} />;
}
