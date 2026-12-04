import type { PackActivity, PackLessonMaterial, PackSourceCredit } from "@learnt/protocol";
import "./catalog.css";

export function ActivityContent({ activity }: { activity: PackActivity }) {
  return <>
    <p>{activity.prompt}</p>
    {activity.diagram && <pre role="img" aria-label={activity.diagram.description}>{activity.diagram.rows.join("\n")}</pre>}
    {activity.position && <p className="catalog-meta">Position · {activity.position.value}</p>}
    <details>
      <summary>Explanation</summary>
      <p>{activity.explanation}</p>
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

export function PackLesson({ material }: { material: PackLessonMaterial }) {
  return <details className="catalog-activity pack-lesson" open>
    <summary>{material.activity.title} · Pack activity</summary>
    <p className="catalog-meta">{material.packTitle} · By {material.packAuthor}</p>
    <ActivityContent activity={material.activity} />
    <SourceCredits sources={material.sources} />
  </details>;
}
