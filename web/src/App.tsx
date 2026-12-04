import { useEffect, useState } from "react";
import type { SessionInfo } from "@learnt/protocol";
import { api, HttpError } from "./api.ts";
import { Classroom } from "./components/Classroom.tsx";
import { Home } from "./components/Home.tsx";
import { useRoute } from "./router.ts";

type SessionState = { kind: "loading" } | { kind: "ok"; session: SessionInfo } | { kind: "signed-out" } | { kind: "offline"; message: string };

export function App() {
  const route = useRoute();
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
  return route.name === "lesson" ? <Classroom key={route.lessonId} lessonId={route.lessonId} target={route.target} demo={demo} /> : <Home demo={demo} />;
}
