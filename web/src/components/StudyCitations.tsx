import { studySourceDates, type StudyActivity, type StudySource } from "@learnt/protocol";

export function StudyCitations({ item, sources }: { item: StudyActivity; sources: readonly StudySource[] }) {
  return <div className="study-item-sources">
    {item.sourceIndexes.map((index) => {
      const source = sources[index]!;
      const dates = studySourceDates(source);
      return <span key={index}>
        <a className="study-link" href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
        {dates && <span className="meta"> · {dates}</span>}
      </span>;
    })}
  </div>;
}
