import { useEffect, useState } from "react";
import { API_PREFIX, lessonDeletionImpact, storageSize, type Lesson, type LessonDeletionPreview, type LibraryData as Snapshot } from "@learnt/protocol";
import { api, assetUrl } from "../api.ts";
import { Card } from "./fields.tsx";

export function LibraryData({ locked }: { locked: boolean }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [unreferenced, setUnreferenced] = useState(false);
  const [error, setError] = useState("");
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [lessonId, setLessonId] = useState("");
  const [preview, setPreview] = useState<LessonDeletionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (locked) return;
    let active = true;
    Promise.all([api.libraryData(), api.lessons()]).then(([result, list]) => {
      if (active) { setData(result); setLessons(list.lessons); setError(""); }
    }, (failure: Error) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [locked]);
  const run = async (action: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try { await action(); }
    catch (failure) { setError((failure as Error).message); setPreview(null); }
    finally { setBusy(false); }
  };
  const categories = data && [
    { title: "Database", bytes: data.databaseBytes, className: "database" },
    { title: "Images", bytes: data.imageBytes, className: "images" },
    { title: "Other assets", bytes: data.otherAssetBytes, className: "other" },
  ];
  const total = categories?.reduce((sum, { bytes }) => sum + bytes, 0) ?? 0;
  const unused = data?.assets.filter((asset) => asset.references === 0) ?? [];
  const assets = unreferenced ? unused : data?.assets ?? [];

  return <>
    {error && <p className="setting-error" role="alert">{error}</p>}
    {data && categories ? <>
      <Card title="Library location and storage">
        <div className="settings-detail">
          <code>{data.location}</code><strong>{storageSize(total)} in the active library</strong>
          <div className="settings-storage-bar" aria-hidden="true">{categories.map(({ title, bytes, className }) =>
            bytes > 0 && <span key={title} className={className} style={{ flexGrow: bytes / total }} />)}</div>
          <ul className="settings-storage-legend">{categories.map(({ title, bytes, className }) =>
            <li key={title}><span className={className} />{title} · {storageSize(bytes)}</li>)}</ul>
        </div>
      </Card>
      <Card title="Library assets" actions={<div className="setting-control">
        <button className="btn btn--secondary btn--small" type="button" aria-pressed={!unreferenced} onClick={() => setUnreferenced(false)}>All ({data.assets.length})</button>
        <button className="btn btn--secondary btn--small" type="button" aria-pressed={unreferenced} onClick={() => setUnreferenced(true)}>Unreferenced ({unused.length})</button>
      </div>}>
        {assets.length ? <div className="settings-table-scroll"><table className="settings-data-table">
          <thead><tr><th>Asset</th><th>Lessons</th><th>References</th><th>Size</th></tr></thead>
          <tbody>{assets.map((asset) => <tr key={asset.hash}>
            <th scope="row"><a href={assetUrl(asset.hash)} target="_blank" rel="noreferrer">{asset.name}</a><small>{asset.mime} · {asset.hash.slice(0, 12)}</small></th>
            <td>{asset.lessons.length ? asset.lessons.map((lesson) => lesson.title).join(", ") : "—"}</td>
            <td>{asset.references || "Unreferenced"}</td>
            <td>{storageSize(asset.size)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="settings-detail">{unreferenced ? "No unreferenced assets." : "No assets in this library."}</p>}
      </Card>
    </> : <p className="settings-empty">{locked ? "Connect to the Mac to view library storage." : "Loading library storage…"}</p>}
    <Card title="Personal backups">
      <div className="settings-detail">
        {data?.lastBackup ? <span>Last backup · {new Date(data.lastBackup.createdAt).toLocaleString()} · {data.lastBackup.title} · {storageSize(data.lastBackup.size)}</span>
          : <span>No backup recorded for this library.</span>}
        <span>Open Library and data in the native Mac app to back up this library or open a backup.</span>
      </div>
    </Card>
    <Card title="Downloads and pending uploads">
      <p className="settings-detail">Open Offline practice on the Mac or iPhone to manage that device’s downloads and sync its answers.</p>
    </Card>
    <Card title="Export library" actions={locked ? undefined : <a className="btn btn--secondary btn--small" href={`${API_PREFIX}/library/data/export`} download>Export ZIP</a>}>
      <p className="settings-detail">Download current lesson text and notebook passages as Markdown, canvas diagrams as SVG, and their stored images.</p>
    </Card>
    <Card title="Model provider context">
      <p className="settings-detail">A tutor request can include messages, selected lesson material, relevant learning evidence and images you attach. Provider requests exclude full library backups and pairing credentials.</p>
    </Card>
    <Card title="Delete data">
      <div className="settings-detail">
        <p className="setting-description">Preview a lesson before permanently deleting it. Stored image files stay available to other lessons.</p>
        {lessons.length > 0 && <div className="setting-control">
          <select aria-label="Lesson to delete" value={lessonId} disabled={locked || busy}
            onChange={(event) => { setLessonId(event.target.value); setPreview(null); setMessage(""); }}>
            <option value="">Choose a lesson</option>
            {lessons.map((lesson) => <option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}
          </select>
          <button className="btn btn--secondary btn--small" type="button" disabled={locked || busy || !lessonId}
            onClick={() => void run(async () => { setMessage(""); setPreview(await api.lessonDeletionPreview(lessonId)); })}>Preview deletion</button>
        </div>}
        {preview && <div className="settings-deletion-preview">
          <strong>{preview.title}</strong>
          <p>{lessonDeletionImpact(preview)}</p>
          {preview.blocked ? <p>{preview.blocked}</p> : <button className="btn btn--secondary btn--small" type="button"
            disabled={locked || busy} onClick={() => void run(async () => {
              await api.deleteLibraryLesson(preview.id, preview.confirmation);
              setMessage(`Deleted ${preview.title}.`);
              setPreview(null);
              setLessonId("");
              const [snapshot, list] = await Promise.all([api.libraryData(), api.lessons()]);
              setData(snapshot);
              setLessons(list.lessons);
            })}>Permanently delete lesson</button>}
        </div>}
        {message && <p role="status">{message}</p>}
      </div>
    </Card>
  </>;
}
