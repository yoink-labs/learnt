import { useState } from "react";
import { packActivityCaption, type PackActivity, type PackAsset, type PackLessonMaterial, type PackSourceCredit } from "@learnt/protocol";
import { assetUrl } from "../api.ts";
import "./catalog.css";

export function ActivityContent({ activity, showExplanation }: { activity: PackActivity; showExplanation?: boolean }) {
  return <>
    <p>{activity.prompt}</p>
    {activity.diagram && <pre role="img" aria-label={activity.diagram.description}>{activity.diagram.rows.join("\n")}</pre>}
    {activity.position && <p className="catalog-meta">Position · {activity.position.value}</p>}
    <details open={showExplanation || undefined}>
      <summary>Explanation</summary>
      <p className="catalog-prompt-text">{activity.explanation}</p>
    </details>
  </>;
}

export function SourceCredits({ sources }: { sources: PackSourceCredit[] }) {
  return <>
    <h3>Source credits</h3>
    <ul className="catalog-credits">
      {sources.map((credit) => (
        <li key={credit.id}>
          {credit.url ? <a href={credit.url} target="_blank" rel="noreferrer">{credit.title}</a> : credit.title}
          <span className="catalog-meta"> · {credit.author}{credit.license && ` · ${credit.license}`}</span>
        </li>
      ))}
    </ul>
  </>;
}

export function PackFiles({ files, sources, activity, display, imageSource }: {
  files: PackAsset[];
  sources: PackSourceCredit[];
  activity?: PackActivity;
  display?: "inline" | "library";
  imageSource?: (hash: string) => string | undefined;
}) {
  if (!files.length) return null;
  return <section aria-label="Referenced files">
    <h3>Referenced files</h3>
    <ul className="catalog-credits">
      {files.map((file) => {
        const src = imageSource ? imageSource(file.hash) : display === "library" ? assetUrl(file.hash)
          : display === "inline" && file.data ? `data:${file.mime};base64,${file.data}` : undefined;
        const caption = activity ? packActivityCaption(activity, file) : file.caption;
        return <li className="pack-file" key={file.id}>
          {file.title}
          <span className="catalog-meta"> · {file.sourceIds.map((id) => sources.find((source) => source.id === id)?.title).join(", ")}</span>
          {src ? <PackImage key={src} src={src} title={file.title} />
            : imageSource && <p className="catalog-meta">Image file unavailable offline</p>}
          {caption && <p className="catalog-prompt-text">{caption}</p>}
        </li>;
      })}
    </ul>
  </section>;
}

function PackImage({ src, title }: { src: string; title: string }) {
  const [unavailable, setUnavailable] = useState(false);
  return unavailable
    ? <p className="catalog-meta">Image file unavailable</p>
    : <img alt={title} src={src} loading="lazy" onError={() => setUnavailable(true)} />;
}

export function PackLesson({ material, imageSource }: {
  material: PackLessonMaterial; imageSource?: (hash: string) => string | undefined;
}) {
  return <details className="catalog-activity pack-lesson" open>
    <summary>{material.activity.title} · Pack activity</summary>
    <p className="catalog-meta">{material.packTitle} · By {material.packAuthor}</p>
    <ActivityContent activity={material.activity} />
    <PackFiles files={material.assets ?? []} sources={material.sources} display="library" imageSource={imageSource} />
    <SourceCredits sources={material.sources} />
  </details>;
}
