import { useEffect, useRef, useState } from "react";
import { errorText, type AssetReference, type LessonAsset } from "@learnt/protocol";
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
  const [rename, setRename] = useState<string | null>(null);
  const [error, setError] = useState("");
  const asset = assets?.find((item) => assetKey(item) === selected) ?? assets?.[0];

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    void api.lessonAssets(lessonId).then(({ assets }) => {
      if (active) setAssets(assets);
    }, (err: unknown) => {
      if (active) setError(errorText(err));
    });
    return () => { active = false; };
  }, [lessonId, sequence]);

  const saveName = async (target: LessonAsset) => {
    const name = rename?.trim();
    if (!name) return;
    try {
      await api.renameAsset(lessonId, target.hash, name, target.page);
      setAssets((items) => items?.map((item) => assetKey(item) === assetKey(target) ? { ...item, name } : item));
      setRename(null);
      setError("");
    } catch (err) {
      setError(errorText(err));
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
    onCancel={(event) => { event.preventDefault(); if (!deleting) confirm ? setConfirm(null) : onClose(); }}>
    <header>
      <div><h2 id="assets-title">Lesson assets</h2><p className="meta">{title}</p></div>
      <button type="button" className="btn btn--secondary btn--small" aria-label="Close assets" onClick={onClose}>×</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {!assets && !error && <p role="status">Loading assets…</p>}
    {assets?.length === 0 && <p className="assets-dialog__empty">Pictures and PDF pages you add to this lesson will appear here.</p>}
    {asset && assets && <div className="assets-dialog__body">
      <ul className="asset-list" aria-label="Files">
        {assets.map((item) => <li key={assetKey(item)}>
          <button type="button" className="asset-row" aria-pressed={assetKey(asset) === assetKey(item)}
            disabled={deleting} onClick={() => { setConfirm(null); setRename(null); setSelected(assetKey(item)); }}>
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
          <button type="button" className="btn btn--secondary btn--small" onClick={() => onPlace(asset.hash, asset.page)}>Place on canvas</button>
          <button type="button" className="btn btn--secondary btn--small" onClick={() => setRename(asset.name)}>Rename</button>
          <a className="btn btn--secondary btn--small" href={assetUrl(asset.hash)} download={asset.page ? `page-${asset.page}.png` : asset.name}>Download</a>
        </div>
        {rename !== null && <form className="asset-inspector__actions" onSubmit={(event) => { event.preventDefault(); void saveName(asset); }}>
          <input aria-label="Asset name" value={rename} onChange={(event) => setRename(event.target.value)} maxLength={240} required />
          <button className="btn btn--secondary btn--small" type="button" onClick={() => setRename(null)}>Cancel</button>
          <button className="btn btn--primary btn--small" type="submit">Save name</button>
        </form>}
        <h4>Referenced by ({asset.references.length})</h4>
        {asset.references.length > 0 ? <ul className="asset-references">
          {asset.references.map((ref) => <li key={ref.kind + ref.id}>
            <button className="link-btn" type="button" onClick={() => onReference(ref)}><MathText text={ref.label} /> <span aria-hidden="true">↗</span></button>
          </li>)}
        </ul> : <p className="meta">No references in this lesson.</p>}
        {confirm && assetKey(confirm) === assetKey(asset) ? <div className="asset-warning" role="alert">
          <strong>Delete this referenced asset?</strong>
          <ul>
            {confirm.references.map((reference) => <li key={reference.kind + reference.id}><MathText text={reference.label} /></li>)}
          </ul>
          <p>The file will leave this lesson’s Assets list. Existing references keep their copy.</p>
          <div className="asset-inspector__actions">
            <button className="btn btn--secondary btn--small" type="button" disabled={deleting} onClick={() => setConfirm(null)}>Cancel</button>
            <button className="btn btn--secondary btn--small asset-delete" type="button" disabled={deleting} onClick={() => void remove(confirm)}>
              {deleting ? "Deleting…" : "Delete anyway"}
            </button>
          </div>
        </div> : <button type="button" className="btn btn--secondary btn--small asset-delete" disabled={deleting}
          onClick={() => asset.references.length ? setConfirm(asset) : void remove(asset)}>Delete</button>}
      </section>
    </div>}
  </dialog>;
}
