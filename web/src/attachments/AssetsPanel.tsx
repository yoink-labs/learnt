import { useEffect, useRef, useState } from "react";
import { MAX_ASSET_CAPTION, errorText, type AssetReference, type LessonAsset } from "@learnt/protocol";
import { api, assetUrl, HttpError } from "../api.ts";
import { MathText } from "../math/MathText.tsx";

export const attachmentTitle = ({ name, page }: { name: string; page?: number }) => page ? `${name} · page ${page}` : name;
const assetKey = ({ hash, page }: LessonAsset) => `${hash}:${page ?? 0}`;
const sourceName = { web: "Web", phone: "Phone", mac: "Mac", unknown: "Device unknown" };
const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function AssetsPanel({ lessonId, title, sequence, onClose, onReference, onPlace }: {
  lessonId: string;
  title: string;
  sequence: number;
  onClose(): void;
  onReference(reference: AssetReference): void;
  onPlace(hash: string, page?: number): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [assets, setAssets] = useState<LessonAsset[]>();
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState<LessonAsset | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEdit] = useState<{ key: string; field: "name" | "caption"; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [metadataVersion, setMetadataVersion] = useState(0);
  const busy = saving || deleting;
  const [error, setError] = useState("");
  const asset = assets?.find((item) => assetKey(item) === selected) ?? assets?.[0];
  const edit = asset && editing?.key === assetKey(asset) ? editing : null;

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    void api.lessonAssets(lessonId).then(({ assets }) => {
      if (active) setAssets(assets);
    }, (err: unknown) => {
      if (active) setError(errorText(err));
    });
    return () => { active = false; };
  }, [lessonId, sequence, metadataVersion]);

  const editMetadata = (target: LessonAsset, field: "name" | "caption") => {
    setConfirm(null);
    const key = assetKey(target);
    setSelected(key);
    setEdit({ key, field, value: target[field] ?? "" });
  };

  const saveMetadata = async (target: LessonAsset) => {
    if (!edit || busy) return;
    const { field } = edit;
    let value = edit.value.trim();
    if (field === "name" && !value) return;
    setSaving(true);
    setError("");
    try {
      if (field === "name") {
        await api.renameAsset(lessonId, target.hash, value, target.page);
      } else {
        const saved = await api.captionAsset(lessonId, target.hash, value, target.page);
        value = saved.caption;
      }
      setAssets((items) => items?.map((item) => assetKey(item) === assetKey(target) ? { ...item, [field]: value } : item));
      setMetadataVersion((version) => version + 1);
      setEdit(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (target: LessonAsset) => {
    setDeleting(true);
    setError("");
    try {
      await api.deleteAsset(lessonId, target.hash, target.confirmation, target.page);
      setAssets((items) => items?.filter((item) => assetKey(item) !== assetKey(target)));
      setConfirm(null);
    } catch (err) {
      if (err instanceof HttpError && err.code === "asset_referenced") {
        try {
          const next = (await api.lessonAssets(lessonId)).assets;
          setAssets(next);
          setConfirm(next.find((item) => assetKey(item) === assetKey(target)) ?? null);
        } catch (refreshError) {
          setError(errorText(refreshError));
        }
      } else setError(errorText(err));
    } finally {
      setDeleting(false);
    }
  };

  return <dialog className="attachment-dialog assets-dialog" ref={dialog} aria-labelledby="assets-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) confirm ? setConfirm(null) : onClose(); }}>
    <header>
      <div><h2 id="assets-title">Lesson assets</h2><p className="meta">{title}</p></div>
      <button type="button" className="btn btn--secondary btn--small" aria-label="Close assets" disabled={busy} onClick={onClose}>×</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {!assets && !error && <p role="status">Loading assets…</p>}
    {assets?.length === 0 && <p className="assets-dialog__empty">Pictures and PDF pages you add to this lesson will appear here.</p>}
    {asset && assets && <div className="assets-dialog__body">
      <ul className="asset-list" aria-label="Files">
        {assets.map((item) => <li key={assetKey(item)}>
          <button type="button" className="asset-row" aria-pressed={assetKey(asset) === assetKey(item)}
            disabled={busy} onClick={() => { setConfirm(null); setEdit(null); setSelected(assetKey(item)); }}>
            <img src={assetUrl(item.hash, true)} alt="" loading="lazy" />
            <span><strong>{attachmentTitle(item)}</strong><small>{sourceName[item.source]} · {size(item.size)}</small>
              <span className="asset-chips">
                {item.references.some((ref) => ref.kind === "message") && <span>Chat</span>}
                {item.references.some((ref) => ref.kind === "canvas") && <span>Canvas</span>}
                <span>{item.references.length} reference{item.references.length === 1 ? "" : "s"}</span>
              </span>
            </span>
          </button>
        </li>)}
      </ul>
      <section className="asset-inspector" aria-label="Selected asset">
        <h3>{attachmentTitle(asset)}</h3>
        <p className="meta">{sourceName[asset.source]} · {new Date(asset.addedAt).toLocaleDateString()} · {size(asset.size)} · {asset.width} × {asset.height}</p>
        <div className="asset-inspector__actions">
          <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => onPlace(asset.hash, asset.page)}>Place on canvas</button>
          <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => editMetadata(asset, "name")}>Rename</button>
          <a className="btn btn--secondary btn--small" href={assetUrl(asset.hash)} download={asset.page ? `page-${asset.page}.png` : asset.name}>Download</a>
        </div>
        {edit?.field !== "caption" && <div className="asset-caption">
          {asset.caption && <p>{asset.caption}</p>}
          <button className="link-btn" type="button" disabled={busy} onClick={() => editMetadata(asset, "caption")}>
            {asset.caption ? "Edit caption" : "Add caption"}
          </button>
        </div>}
        {edit && <form className="asset-metadata-form" onSubmit={(event) => { event.preventDefault(); void saveMetadata(asset); }}>
          <label>
            {edit.field === "name" ? "Asset name" : "Caption"}
            <input value={edit.value} onChange={(event) => setEdit({ ...edit, value: event.target.value })}
              maxLength={edit.field === "name" ? 240 : MAX_ASSET_CAPTION} required={edit.field === "name"} disabled={busy} />
          </label>
          <div className="asset-inspector__actions">
            <button className="btn btn--secondary btn--small" type="button" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn btn--primary btn--small" type="submit" disabled={busy}>
              {saving ? "Saving…" : `Save ${edit.field}`}
            </button>
          </div>
        </form>}
        <h4>Referenced by ({asset.references.length})</h4>
        {asset.references.length > 0 ? <ul className="asset-references">
          {asset.references.map((ref) => <li key={ref.kind + ref.id}>
            <button className="link-btn" type="button" disabled={busy} onClick={() => onReference(ref)}><MathText text={ref.label} /> <span aria-hidden="true">↗</span></button>
          </li>)}
        </ul> : <p className="meta">No references in this lesson.</p>}
        {confirm && assetKey(confirm) === assetKey(asset) ? <div className="asset-warning" role="alert">
          <strong>Delete this referenced asset?</strong>
          <ul>
            {confirm.references.map((reference) => <li key={reference.kind + reference.id}><MathText text={reference.label} /></li>)}
          </ul>
          <p>The file will leave this lesson’s Assets list. Existing references keep their copy.</p>
          <div className="asset-inspector__actions">
            <button className="btn btn--secondary btn--small" type="button" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
            <button className="btn btn--secondary btn--small asset-delete" type="button" disabled={busy} onClick={() => void remove(confirm)}>
              {deleting ? "Deleting…" : "Delete anyway"}
            </button>
          </div>
        </div> : <button type="button" className="btn btn--secondary btn--small asset-delete" disabled={busy}
          onClick={() => asset.references.length ? setConfirm(asset) : void remove(asset)}>Delete</button>}
      </section>
    </div>}
  </dialog>;
}
