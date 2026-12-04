import { useState } from "react";
import type { ProfileKey, SettingsSnapshot } from "@learnt/protocol";
import { api } from "../api.ts";
import { Card, EditField, Row } from "./fields.tsx";
import type { SaveSetting } from "./useSettings.ts";

const AVAILABILITY_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export function Profile({ snapshot, save, signOut }: { snapshot: SettingsSnapshot; save: SaveSetting; signOut: () => void }) {
  const { profile, profileSetBy: by, sequence, account } = snapshot;
  const [error, setError] = useState("");
  const edit = (key: ProfileKey, value: string | number[] | null, expected = sequence) => save({ kind: "profile.set", key, value }, expected);
  const field = (key: "displayName" | "timezone" | "description", label: string, description: string, multiline = false) =>
    <Row label={label} description={description} by={by[key]}>
      <EditField label={label} value={profile[key]} sequence={sequence} commit={(value, expected) => edit(key, value, expected)} multiline={multiline} />
      {by[key] !== "default" && <button type="button" className="link-btn" onClick={() => { void edit(key, null).catch((e: Error) => setError(e.message)); }}>Reset {label.toLowerCase()}</button>}
    </Row>;

  return <>
    {error && <p className="setting-error" role="alert">{error}</p>}
    <Card title="Learner profile">
      {field("displayName", "Display name", "The name the tutor can use in a lesson.")}
      {field("timezone", "Timezone", "Use a timezone name such as America/New_York or UTC.")}
      {field("description", "About you", "A short description the tutor can use in any lesson.", true)}
    </Card>
    <Card title="Weekly availability">
      <Row label="Study days" description="Enter how many minutes you can study on each day. A zero marks a day off." by={by.availability}>
        {by.availability !== "default" && <button type="button" className="link-btn" onClick={() => { void edit("availability", null).catch((e: Error) => setError(e.message)); }}>Reset availability</button>}
      </Row>
      <div className="availability-grid">
        {AVAILABILITY_DAYS.map((day, index) => <label className="availability-day" key={day}>
          {day.slice(0, 3)}
          <EditField label={`${day} study minutes`} type="number" min={0} max={1440}
            value={String(profile.availability[index])} sequence={sequence} commit={(value, expected) => {
              if (value.trim() === "") return Promise.reject(new Error("Enter whole minutes or zero for a day off."));
              return edit("availability", profile.availability.map((minutes, i) => i === index ? Number(value) : minutes), expected);
            }} />
        </label>)}
      </div>
    </Card>
    <Card title="Learnt account">
      <Row label="Local library session" description={`This ${account.client === "web" ? "browser" : "Mac"} is signed in to the Mac host. Open learnt from its launcher to sign in again.`} scope="Account" by="learner">
        <button type="button" className="btn btn--secondary" onClick={() => {
          void api.signOut().then(signOut, (e: Error) => setError(e.message));
        }}>Sign out</button>
      </Row>
      <Row label="Active sessions" scope="Account" by="learner">
        <span>{account.webSessions} web · {account.macSessions} Mac</span>
      </Row>
    </Card>
  </>;
}
