import { useState } from "react";
import { LockIcon } from "../components/icons.tsx";
import { AppSidebar } from "../components/AppSidebar.tsx";
import { navigate } from "../router.ts";
import { Appearance } from "./Appearance.tsx";
import { DevicesConnection } from "./DevicesConnection.tsx";
import { LibraryData } from "./LibraryData.tsx";
import { Models } from "./Models.tsx";
import { Learning, StudyTimeSettings } from "./Learning.tsx";
import { Profile } from "./Profile.tsx";
import { Prompts } from "./Prompts.tsx";
import { findSections, SECTIONS, type Section } from "./sections.ts";
import type { Appearance as Preferences } from "./appearance.ts";
import { useSettings } from "./useSettings.ts";
import "./settings.css";

export function Settings({ section, appearance, changeAppearance, signOut }: {
  section: Section; appearance: Preferences; changeAppearance: (patch: Partial<Preferences>) => void; signOut: () => void;
}) {
  const { correctTime, deleteLesson, snapshot, lastSeen, connection, refreshing, refresh, saving, save, clearSession } = useSettings();
  const [query, setQuery] = useState("");
  const matched = findSections(query);
  const offline = connection === "offline";
  const signedOut = connection === "signed-out";
  const locked = connection !== "online";
  const hostOwned = section !== "appearance";
  const active = SECTIONS[section];
  const devicesSection = section === "devices";
  return <div className="app-shell settings-shell">
    <AppSidebar active="settings" lessons={snapshot?.lessons ?? []} classroomId={snapshot?.lessons[0]?.id}
      demo={snapshot?.tutor.adapter === "demo"} offline={offline} offlineLabel={devicesSection ? "Settings unavailable" : undefined} />
    <main className="settings-main">
      {offline && <div className="settings-banner" role="alert">
        <div><span className="settings-warning-dot" /><strong>{devicesSection ? `Settings from ${snapshot?.host ?? "the Mac host"} are unavailable.` : `${snapshot?.host ?? "The Mac host"} is unreachable.`}</strong>
          <span> {lastSeen ? `Last seen ${new Date(lastSeen).toLocaleString()}.` : "No previous connection."} Host settings are read-only.</span></div>
        <button className="btn btn--secondary btn--small" type="button" disabled={refreshing} onClick={() => void refresh()}>Retry</button>
      </div>}
      {signedOut && <div className="settings-banner" role="alert">Open learnt from its launcher to sign in to the Mac host.</div>}
      <header className="topbar">
        <div className="crumbs"><a className="settings-mobile-home crumb" href="#/">Home</a><span className="settings-mobile-home crumb-sep">/</span><span className="crumb">Settings</span><span className="crumb-sep">/</span><span className="crumb crumb--current">{active.label}</span></div>
        {hostOwned && offline && <span className="setting-scope">Read-only · Last known values</span>}
      </header>
      <div className="settings-layout">
        <aside className="settings-nav" aria-label="Settings sections">
          <input type="search" aria-label="Search settings" placeholder="Search settings…" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && matched[0]) { navigate(`/settings/${matched[0]}`); setQuery(""); } }} />
          <nav>
            {matched.map((id) => <a key={id} className={id === section ? "active" : ""} aria-current={id === section ? "page" : undefined}
              href={`#/settings/${id}`} onClick={() => setQuery("")}>
              <span>{SECTIONS[id].label}</span>{offline && id !== "appearance" && <span aria-label="Locked" title="Host settings unavailable"><LockIcon /></span>}
            </a>)}
          </nav>
          {!matched.length && <p className="setting-description">No settings match.</p>}
        </aside>
        <div className="settings-scroll">
          <div className="settings-content">
            <div className="settings-header"><div><h1>{active.title}</h1><p>{active.description}</p></div>
              <span className="setting-scope">{hostOwned ? offline ? "Host locked" : "Host · Mac" : "Per device"}</span>
            </div>
            {section === "devices" && !signedOut ? <DevicesConnection locked={locked} /> :
              section === "library" && !signedOut ? <LibraryData locked={locked} /> :
              section === "appearance" ? <Appearance value={appearance} change={changeAppearance} /> : snapshot ?
              section === "prompts" ? <Prompts snapshot={snapshot} save={save} offline={locked} saving={saving} /> :
                <fieldset className="settings-host-fields" disabled={locked || saving}>
                  {section === "profile" && <Profile snapshot={snapshot} save={save} signOut={() => { clearSession(); signOut(); }} />}
                  {section === "learning" && <Learning data={snapshot.learning} save={save} sequence={snapshot.sequence} deleteLesson={deleteLesson} />}
                  {section === "study-time" && <StudyTimeSettings data={snapshot.learning} save={save} sequence={snapshot.sequence} correctTime={correctTime} />}
                  {section === "models" && <Models snapshot={snapshot} save={save} offline={locked || saving} retry={() => void refresh()} />}
                </fieldset>
              : <p className="settings-empty">{offline ? "No host settings were cached." : signedOut ? "Sign in to view host settings." : "Loading settings…"}</p>}
          </div>
        </div>
      </div>
    </main>
  </div>;
}
