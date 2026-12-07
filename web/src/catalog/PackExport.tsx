import { useState } from "react";
import type { LessonPackManifest, PackExportPreview } from "@learnt/protocol";
import { api } from "../api.ts";
import { downloadJson } from "../downloadJson.ts";
import { ActivityContent, SourceCredits } from "./PackMaterial.tsx";

export function PackExport({ pack }: { pack: LessonPackManifest }) {
  const [activityIds, setActivityIds] = useState(() => pack.activities.map(({ id }) => id));
  const [omitted, setOmitted] = useState<string[]>([]);
  const [preview, setPreview] = useState<PackExportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function review(omitAssetIds: string[] = []) {
    setOmitted(omitAssetIds);
    setError(null);
    setBusy(true);
    try {
      setPreview(await api.previewPackExport({ id: pack.id, version: pack.version, activityIds, omitAssetIds }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not prepare the export.");
    } finally {
      setBusy(false);
    }
  }

  const share = preview?.manifest;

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
    <p className="catalog-meta">Share selected activities, referenced files, source credits, and capability requirements. Learning history stays in this library.</p>
    {error && <p role="alert">{error}</p>}
    {!preview && <button className="btn btn--secondary" type="button" disabled={busy || activityIds.length === 0} onClick={() => void review()}>
      {busy ? "Preparing…" : "Preview export"}
    </button>}
    {preview && share && <section className="catalog-export__preview" aria-label="Export preview" aria-busy={busy}>
      <h3>What the recipient receives</h3>
      <p><strong>{share.title}</strong> · By {share.author} · v{share.version}</p>
      <p>{share.description}</p>
      {share.activities.map((activity) => <details key={activity.id} className="catalog-activity">
        <summary>{activity.title}</summary>
        <ActivityContent activity={activity} />
      </details>)}
      {preview.assets.length > 0 && <fieldset disabled={busy}>
        <legend>Referenced files</legend>
        {preview.assets.map(({ id, title, activityTitles, status }) => {
          const available = status === "included" || status === "omitted";
          const file = share.assets?.find((asset) => asset.id === id);
          return <div key={id} className="pack-file">
            {available ? <label>
              <input type="checkbox" checked={!omitted.includes(id)} aria-label={`Include ${title}`}
                onChange={(event) => void review(event.currentTarget.checked ? omitted.filter((key) => key !== id) : [...omitted, id])} />
              {title}
              {status === "omitted" && <span className="catalog-meta">· Omitted</span>}
            </label> : <p><strong>{title}</strong> · {status === "missing" ? "Missing file" : "Damaged file"} · Excluded</p>}
            <p className="catalog-meta">Used by {activityTitles.join(", ")}</p>
            {file?.data && <img alt={title} src={`data:${file.mime};base64,${file.data}`} />}
          </div>;
        })}
      </fieldset>}
      <SourceCredits sources={share.sources} />
      <p className="catalog-meta">Required capabilities · {share.requires.length
        ? share.requires.map(({ id, minimumVersion }) => `${id} v${minimumVersion} or compatible`).join(", ")
        : "None"}</p>
      <button className="btn btn--primary" type="button" disabled={busy || Boolean(error)}
        onClick={() => downloadJson(`${share.id}-${share.version}.json`, share, 0)}>Download export</button>
      {error && <button className="btn btn--secondary" type="button" disabled={busy}
        onClick={() => void review(omitted)}>Refresh preview</button>}
    </section>}
  </details>;
}
