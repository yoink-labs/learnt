import type { UninstallCapabilityCommand } from "@learnt/protocol";
import { useEffect, useRef, useState } from "react";
import {
  API_PREFIX,
  MAX_PACK_FILE_BYTES,
  type CapabilityManifest,
  type CatalogManifest,
  type LessonPackManifest,
  type PackageManifest,
  type PackagePermission,
  type PackagePreview,
  type PackageSource,
  type PackageSummary,
  type PromptCollectionManifest,
} from "@learnt/protocol";
import { api, HttpError, newCommandId } from "../api.ts";
import { CatalogIcon, HomeIcon, NotebookIcon } from "../components/icons.tsx";
import { downloadJson } from "../downloadJson.ts";
import { navigate } from "../router.ts";
import { PackExport } from "./PackExport.tsx";
import { ActivityContent, PackFiles, SourceCredits } from "./PackMaterial.tsx";
import "./catalog.css";

const permissionNames: Record<PackagePermission, string> = {
  read_activity: "Read the activity’s position and content",
  run_engine: "Run its declared engine on the host",
};

const packageKey = (pkg: PackageSummary) => `${pkg.kind}/${pkg.id}/${pkg.version}`;
const packageTypes: Record<PackageSummary["kind"], string> = {
  "lesson-pack": "Lesson pack",
  capability: "Executable capability",
  "prompt-collection": "Prompt collection",
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "The host could not complete the request.";

function ToolPermissions({ tool }: { tool: CapabilityManifest }) {
  return (
    <>
      <p className="catalog-meta">Executable capability · {tool.author} · v{tool.version}</p>
      {tool.permissions.length > 0
        ? <ul className="catalog-permissions">{tool.permissions.map((permission) => <li key={permission}>{permissionNames[permission]}</li>)}</ul>
        : <p className="catalog-meta">No permissions requested</p>}
      {tool.engine && <p className="catalog-meta">Host {tool.engine.kind === "npm-wasm" ? "WASM engine" : "npm engine"} · {tool.engine.package}@{tool.engine.version}</p>}
    </>
  );
}

function PackMaterials({ pack, openActivity, busy, verified }: {
  pack: LessonPackManifest;
  openActivity?: (id: string) => void;
  busy: boolean;
  verified: boolean;
}) {
  return (
    <section className="catalog-section" aria-label="Pack materials">
      <h3>Activities</h3>
      {pack.activities.map((activity) => (
        <div className="catalog-activity__row" key={activity.id}><details className="catalog-activity">
          <summary>{activity.title}</summary>
          <ActivityContent activity={activity} />
          <p className="catalog-meta">Sources · {activity.sourceIds.map((id) => pack.sources.find((credit) => credit.id === id)?.title).join(", ")}</p>
          <PackFiles files={(pack.assets ?? []).filter(({ id }) => activity.assetIds?.includes(id))}
            sources={pack.sources} activity={activity} display={openActivity ? "library" : verified ? "inline" : undefined} />
        </details>
        {openActivity && <button className="btn btn--secondary btn--small" type="button" disabled={busy}
          aria-label={`Open lesson: ${activity.title}`} onClick={() => openActivity(activity.id)}>Open lesson</button>}
        </div>
      ))}
      <SourceCredits sources={pack.sources} />
    </section>
  );
}

function CollectionPreview({ collection, issues, busy }: { collection: PromptCollectionManifest; issues: string[]; busy: boolean }) {
  return (
    <>
      <section className="catalog-section">
        <h3>Teaching prompts</h3>
        {collection.prompts.map(({ title, text }, index) => (
          <details className="catalog-activity" key={index}>
            <summary>{title}</summary>
            <p className="catalog-prompt-text">{text}</p>
          </details>
        ))}
      </section>
      {Boolean(collection.suggestedActivities?.length) && <section className="catalog-section">
        <h3>Suggested activities</h3>
        <ul className="catalog-credits">{collection.suggestedActivities?.map((activity, index) => <li key={index}>{activity}</li>)}</ul>
      </section>}
      {Boolean(collection.requiresPacks?.length) && <section className="catalog-section">
        <h3>Lesson packs used by the suggested activities</h3>
        <ul className="catalog-credits">{collection.requiresPacks?.map((pack) => (
          <li key={pack.id}>{pack.title} · v{pack.minimumVersion} or later</li>
        ))}</ul>
      </section>}
      <footer className="catalog-actions">
        {issues.length > 0 ? <div className="catalog-notice catalog-notice--warning" role="alert">
          <strong>Download is blocked</strong>
          {issues.map((issue) => <p key={issue}>{issue}</p>)}
        </div> : <>
          <p className="catalog-meta">Download the JSON file, then choose Import in the prompt library.</p>
          <div className="catalog-actions__row">
            <a className="catalog-download" href="#/settings/prompts">Open prompt library</a>
            <button className="btn btn--primary" type="button" disabled={busy}
              onClick={() => downloadJson(`${collection.id}-${collection.version}.json`, { prompts: collection.prompts }, 0)}>
              Download prompts
            </button>
          </div>
        </>}
      </footer>
    </>
  );
}

export function PackagePreviewCard({ manifest, preview, busy, failure, install, download, openActivity }: {
  manifest: CatalogManifest;
  preview?: PackagePreview;
  busy: boolean;
  failure: { message: string; uncertain: boolean } | null;
  install?: () => void;
  download?: string;
  openActivity?: (id: string) => void;
}) {
  const toolsToInstall = preview?.dependencies.some((dependency) => dependency.status === "available");
  const installed = preview?.installedVersion === manifest.version && !preview.issues.length && !toolsToInstall;
  const blocked = Boolean(preview?.issues.length);
  return (
    <article className="catalog-card" aria-label={`${manifest.title} preview`}>
      <header className="catalog-card__header">
        <p className="catalog-meta">{packageTypes[manifest.kind]} · v{manifest.version}</p>
        <h2>{manifest.title}</h2>
        <p className="catalog-meta">By {manifest.author}</p>
        <p>{manifest.description}</p>
      </header>
      <section className="catalog-section">
        <h3>Permissions</h3>
        {manifest.kind === "capability" ? <ToolPermissions tool={manifest} />
          : <p>{manifest.kind === "prompt-collection"
            ? "Content only. Imported prompts use the host’s existing permissions."
            : "Content only. This pack requests no permissions."}</p>}
      </section>
      {manifest.kind === "prompt-collection" && preview && <CollectionPreview collection={manifest} issues={preview.issues} busy={busy} />}

      {preview && manifest.kind === "lesson-pack" && (
        <section className="catalog-section">
          <h3>Required capabilities</h3>
          {preview.dependencies.length === 0 && <p>No tools required.</p>}
          {preview.dependencies.map((dependency) => (
            <div className="catalog-dependency" key={dependency.requirement.id}>
              <div className="catalog-dependency__head">
                <strong>{dependency.capability?.title ?? dependency.requirement.id}</strong>
                <span className={`catalog-status catalog-status--${dependency.status}`}>
                  {dependency.status === "available" ? "Ready to install" : dependency.status === "installed" ? "Installed" : "Unavailable"}
                </span>
              </div>
              <p className="catalog-meta">Requires v{dependency.requirement.minimumVersion} or a compatible release</p>
              {dependency.capability && <ToolPermissions tool={dependency.capability} />}
              {dependency.activities.length > 0 && <p className="catalog-meta">Used by {dependency.activities.join(", ")}</p>}
              {dependency.issue && <p className="catalog-meta">{dependency.issue}</p>}
            </div>
          ))}
        </section>
      )}
      {manifest.kind === "capability" && !manifest.engine && <section className="catalog-section"><h3>Engine dependency</h3><p>No external engine required.</p></section>}

      {install && manifest.kind !== "prompt-collection" && (
        <footer className="catalog-actions">
          {failure ? (
            <div className="catalog-notice catalog-notice--error" role="alert">
              <strong>{failure.uncertain ? "Installation status unknown" : "Installation failed"}</strong>
              <p>{failure.message}</p>
              {failure.uncertain ? <p>Retry to recover the installation receipt.</p>
                : preview?.installedVersion && <p>Installed version {preview.installedVersion} is still in your library.</p>}
            </div>
          ) : blocked ? (
            <div className="catalog-notice catalog-notice--warning">
              <strong>Installation is blocked</strong>
              {preview?.issues.map((issue, i) => <p key={i}>{issue}</p>)}
            </div>
          ) : null}
          <div className="catalog-actions__row">
            {download && <a className="catalog-download" href={download} download>Download pack</a>}
            <span role="status" className="catalog-meta">
              {installed ? "Installed in your library" : preview?.installedVersion ? `In your library · v${preview.installedVersion}` : ""}
            </span>
            <button className="btn btn--primary" type="button" disabled={busy || installed || blocked} onClick={install}>
              {busy ? "Installing…" : installed ? "Installed" : manifest.kind === "capability" ? "Install capability"
                : toolsToInstall ? "Install pack and required tools" : "Install pack"}
            </button>
            {installed && manifest.kind === "lesson-pack" && <a className="btn btn--secondary" href="#/catalog/installed">Open installed library</a>}
          </div>
        </footer>
      )}
      {manifest.kind === "lesson-pack" && <PackMaterials pack={manifest} busy={busy} openActivity={openActivity}
        verified={preview?.issues.length === 0} />}
      {manifest.kind === "lesson-pack" && openActivity && <PackExport key={packageKey(manifest)} pack={manifest} />}
    </article>
  );
}

export function Catalog({ installed }: { installed: boolean }) {
  const [items, setItems] = useState<Array<{ summary: PackageSummary; manifest?: PackageManifest }> | null>(null);
  const [opened, setOpened] = useState<PackageManifest | null>(null);
  const [selection, setSelection] = useState<{ source: PackageSource; preview: PackagePreview; commandId: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ message: string; uncertain: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removal, setRemoval] = useState<UninstallCapabilityCommand | null>(null);
  const [notice, setNotice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const installedSequence = useRef(0);

  useEffect(() => {
    let active = true;
    const list = installed ? api.installedPackages().then((data) => {
      installedSequence.current = data.latestSequence;
      return data.packages.map(({ manifest }) => ({ summary: manifest, manifest }));
    })
      : api.catalog().then((data) => data.packages.map((summary) => ({ summary })));
    void list.then((packages) => {
      if (active) setItems(packages);
    }, (error) => {
      if (active) setLoadError(errorText(error));
    });
    return () => { active = false; };
  }, [installed]);

  async function openPreview(getSource: () => PackageSource | Promise<PackageSource>) {
    setPending(true);
    setPreviewError(null);
    setFailure(null);
    try {
      const source = await getSource();
      const preview = await api.previewPackage(source);
      setSelection({ source, preview, commandId: newCommandId() });
    } catch (error) {
      setPreviewError(errorText(error));
    } finally {
      setPending(false);
    }
  }

  async function previewFile(file: File) {
    await openPreview(async () => {
      if (file.size > MAX_PACK_FILE_BYTES) throw new Error("Lesson pack files must be 512 KB or smaller.");
      let manifest: LessonPackManifest;
      try {
        manifest = JSON.parse(await file.text()) as LessonPackManifest;
      } catch {
        throw new Error("This file could not be read as a JSON lesson pack.");
      }
      return { type: "file", manifest };
    });
  }

  async function install() {
    if (!selection || busy || pending) return;
    const { commandId, source, preview } = selection;
    if (source.type === "catalog" && source.kind === "prompt-collection") return;
    setBusy(true);
    setFailure(null);
    try {
      await api.installPackage({ kind: "package.install", commandId, source, previewToken: preview.token });
      setSelection({ ...selection, preview: {
        ...preview,
        installedVersion: preview.manifest.version,
        dependencies: preview.dependencies.map((dependency) => dependency.status === "available"
          ? { ...dependency, status: "installed" }
          : dependency),
      } });
    } catch (error) {
      setFailure({ message: errorText(error), uncertain: error instanceof HttpError && error.status === 0 });
      if (error instanceof HttpError && error.code === "package_preview_changed") {
        try {
          const fresh = await api.previewPackage(source);
          setSelection({ source, preview: fresh, commandId: newCommandId() });
        } catch {
          // Keep the last preview visible when the host cannot refresh it.
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function openActivity(activityId: string) {
    if (!opened || busy) return;
    setBusy(true);
    setPreviewError(null);
    try {
      const { lessonId } = await api.openPackActivity({ id: opened.id, version: opened.version, activityId });
      navigate(`/lessons/${encodeURIComponent(lessonId)}`);
    } catch (error) {
      setPreviewError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function uninstall() {
    if (!removal || !opened || busy) return;
    setBusy(true);
    setPreviewError(null);
    try {
      await api.uninstallCapability(removal);
      setItems((current) => current?.filter(({ summary }) => packageKey(summary) !== packageKey(opened)) ?? null);
      setNotice(`${opened.title} was uninstalled. Your saved work is still in your library.`);
      setRemoval(null);
      setOpened(null);
    } catch (error) {
      setPreviewError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const manifest = installed ? opened : selection?.preview.manifest;
  const download = manifest?.kind === "lesson-pack" && selection?.source.type === "catalog"
    ? `${API_PREFIX}/catalog/packs/${encodeURIComponent(manifest.id)}/${encodeURIComponent(manifest.version)}/download`
    : undefined;
  const title = installed ? "Installed packages" : "Catalog";
  return (
    <div className="app-shell catalog-shell">
      <aside className="sidebar">
        <a className="sidebar__brand" href="#/"><span className="brand-dot">l</span><span>learnt</span></a>
        <nav className="sidebar__nav" aria-label="Library">
          <a className="nav-item" href="#/"><HomeIcon /> Home</a>
          <a className={`nav-item${installed ? "" : " nav-item--active"}`} aria-current={!installed ? "page" : undefined} href="#/catalog">
            <CatalogIcon /> Catalog
          </a>
          <a className={`nav-item${installed ? " nav-item--active" : ""}`} aria-current={installed ? "page" : undefined} href="#/catalog/installed">
            <NotebookIcon /> Installed packages
          </a>
        </nav>
        <div className="sidebar__footer"><span className="status-dot" /> Mac host · local library</div>
      </aside>
      <main className="catalog">
        <header className="topbar">
          <div className="crumbs"><a className="crumb" href="#/">Home</a><span className="crumb-sep">/</span><span className="crumb crumb--current">{title}</span></div>
          <a className="btn btn--secondary btn--small" href={installed ? "#/catalog" : "#/catalog/installed"}>{installed ? "Browse catalog" : "Installed packages"}</a>
        </header>
        <div className="catalog-scroll">
          <div className="catalog-page">
            <div className="catalog-page__header">
              <div>
                <h1>{title}</h1>
                <p>{installed ? "Shared lesson packs and tools saved to this library." : "Discover lesson packs, tools, and teaching prompts."}</p>
              </div>
              {!installed && (
                <>
                  <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label="Private lesson pack file" onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void previewFile(file);
                  }} />
                  <button className="btn btn--secondary" type="button" disabled={busy || pending} onClick={() => fileInput.current?.click()}>Import pack file</button>
                </>
              )}
            </div>
            <div className="catalog-grid">
              <div className="catalog-list">
                {loadError && <p role="alert">{loadError}</p>}
                {!items && !loadError && <p role="status">Loading packages…</p>}
                {items?.length === 0 && <p>No packages installed yet.</p>}
                {items?.map(({ summary: item, manifest: saved }) => (
                  <button key={packageKey(item)} className="catalog-list__item" type="button"
                    aria-pressed={Boolean(manifest && packageKey(manifest) === packageKey(item))}
                    disabled={busy || pending} onClick={() => {
                      if (saved) {
                        setOpened(saved);
                        setRemoval(null);
                        setNotice("");
                        setSelection(null);
                        setPreviewError(null);
                        if (saved.kind === "lesson-pack") void openPreview(() => ({ type: "file", manifest: saved }));
                      }
                      else void openPreview(() => ({ type: "catalog", kind: item.kind, id: item.id, version: item.version }));
                    }}>
                    <span className="catalog-meta">{packageTypes[item.kind]}</span>
                    <strong>{item.title}</strong>
                    <span className="catalog-meta">{item.author} · v{item.version}</span>
                  </button>
                ))}
              </div>
              <div className="catalog-detail" aria-busy={pending}>
                {notice && <p className="catalog-notice" role="status">{notice}</p>}
                {previewError && <div className="catalog-notice catalog-notice--error" role="alert"><p>{previewError}</p></div>}
                {manifest ? (
                  <PackagePreviewCard manifest={manifest} preview={selection && packageKey(selection.preview.manifest) === packageKey(manifest) ? selection.preview : undefined}
                    busy={busy || pending} failure={failure} download={download}
                    openActivity={installed ? (id) => { void openActivity(id); } : undefined}
                    install={installed || pending ? undefined : () => { void install(); }} />
                ) : (
                  <p className="catalog-empty">{pending ? "Loading preview…" : installed ? "Select an installed package to view its contents." : "Select a package to preview."}</p>
                )}
                {installed && opened?.kind === "capability" && (
                  <section className="catalog-card catalog-section" aria-label="Manage installed tool">
                    {removal ? <>
                      <h3>Uninstall {opened.title}?</h3>
                      <p>Saved positions, attempts, and previews stay in your library. Reinstall a compatible release to use the tool again.</p>
                      <div className="catalog-uninstall-actions">
                        <button className="btn btn--secondary" type="button" disabled={busy} onClick={() => {
                          setRemoval(null);
                          setPreviewError(null);
                        }}>Cancel</button>
                        <button className="btn btn--primary" type="button" disabled={busy} onClick={() => void uninstall()}>
                          {busy ? "Uninstalling…" : "Confirm uninstall"}
                        </button>
                      </div>
                    </> : <button className="btn btn--secondary" type="button" onClick={() => setRemoval({
                      kind: "capability.uninstall", commandId: newCommandId(), id: opened.id, version: opened.version, after: installedSequence.current,
                    })}>Uninstall tool</button>}
                  </section>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
