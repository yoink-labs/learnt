import { useState } from "react";
import type { LessonPackManifest } from "@learnt/protocol";
import { api } from "../api.ts";
import { downloadJson } from "../downloadJson.ts";
import { ActivityContent, SourceCredits } from "./PackMaterial.tsx";

export function PackExport({ pack }: { pack: LessonPackManifest }) {
  const [activityIds, setActivityIds] = useState(() => pack.activities.map(({ id }) => id));
  const [preview, setPreview] = useState<LessonPackManifest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function review() {
    setError(null);
    setBusy(true);
    try {
      setPreview(await api.previewPackExport({ id: pack.id, version: pack.version, activityIds }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not prepare the export.");
    } finally {
      setBusy(false);
    }
  }

  return <details className="catalog-section catalog-export">
    <summary>Export lesson pack</summary>
    <fieldset disabled={busy}>
      <legend>Activities to share</legend>
      {pack.activities.map(({ id, title }) => <label key={id}>
        <input type="checkbox" checked={activityIds.includes(id)} onChange={(event) => {
          setActivityIds(event.currentTarget.checked ? [...activityIds, id] : activityIds.filter((key) => key !== id));
          setPreview(null);
          setError(null);
        }} />
        {title}
      </label>)}
    </fieldset>
    <p className="catalog-meta">The file includes selected teaching materials, related source credits, and capability requirements. Learning history stays in this library.</p>
    {error && <p role="alert">{error}</p>}
    {!preview && <button className="btn btn--secondary" type="button" disabled={busy || activityIds.length === 0} onClick={() => void review()}>
      {busy ? "Preparing…" : "Preview export"}
    </button>}
    {preview && <section className="catalog-export__preview" aria-label="Export preview">
      <h3>What the recipient receives</h3>
      <p><strong>{preview.title}</strong> · By {preview.author} · v{preview.version}</p>
      <p>{preview.description}</p>
      {preview.activities.map((activity) => <details key={activity.id} className="catalog-activity">
        <summary>{activity.title}</summary>
        <ActivityContent activity={activity} />
      </details>)}
      <SourceCredits sources={preview.sources} />
      <p className="catalog-meta">Required capabilities · {preview.requires.length
        ? preview.requires.map(({ id, minimumVersion }) => `${id} v${minimumVersion} or compatible`).join(", ")
        : "None"}</p>
      <button className="btn btn--primary" type="button"
        onClick={() => downloadJson(`${preview.id}-${preview.version}.json`, preview, 0)}>Download export</button>
    </section>}
  </details>;
}
