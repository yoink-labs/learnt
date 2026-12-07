import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RecentLesson } from "@learnt/protocol";
import { PackLesson } from "../catalog/PackMaterial.tsx";
import { Prose } from "../markdown/Prose.tsx";
import { MathText } from "../math/MathText.tsx";
import { DiagramArt } from "../notebook/Diagram.tsx";
import { anchorScrollTop } from "../resume.ts";
import type { LessonTarget } from "../router.ts";
import { onRecentLessonsChanged, recentLessons, WEB_LIBRARY } from "./storage.ts";
import "./offline.css";

export function OfflineLessons({ lessonId, target, retry }: { lessonId: string | null; target?: LessonTarget; retry: () => void }) {
  const [lessons, setLessons] = useState<RecentLesson[]>();
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void recentLessons.list(WEB_LIBRARY).then(
        (entries) => { if (current === generation) setLessons(entries); },
        () => { if (current === generation) setLessons([]); },
      );
    };
    const unsubscribe = onRecentLessonsChanged(refresh);
    refresh();
    return () => { generation++; unsubscribe(); };
  }, []);
  const lesson = lessons?.find((item) => item.snapshot.lesson.id === lessonId);
  return <main className="offline-lesson">
    <nav aria-label="Offline navigation">
      {lessonId && <a href="#/">Recent lessons</a>}
      <a href="#/practice">Offline practice</a>
      <a href="#/settings">Settings</a>
      <button type="button" className="btn btn--secondary btn--small" onClick={retry}>Retry connection</button>
    </nav>
    <p className="offline-lesson__status" role="status">
      {lesson ? "Offline · Saved lesson" : "Can't reach the learnt host"}
    </p>
    {lesson ? <LessonCopy key={lesson.snapshot.lesson.id} lesson={lesson} target={target} />
      : !lessons ? <p>Checking saved lessons…</p>
      : lessonId ? <><h1>Lesson unavailable offline</h1><p>Reconnect to the learnt host to open this lesson.</p></>
      : <><h1>Recent lessons</h1>{lessons.length ? <ul>{lessons.map(({ snapshot }) =>
        <li key={snapshot.lesson.id}><a href={`#/lessons/${encodeURIComponent(snapshot.lesson.id)}`}>{snapshot.lesson.title}</a></li>,
      )}</ul> : <p>Lessons you open online can be available here.</p>}</>}
  </main>;
}

function LessonCopy({ lesson, target }: { lesson: RecentLesson; target?: LessonTarget }) {
  const { snapshot, assets, reading } = lesson;
  const scroller = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let anchor = reading?.anchor ?? null;
    if (target?.kind === "message") anchor = { messageId: target.id, offset: 0, atEnd: false };
    const tops = Array.from(el.querySelectorAll<HTMLElement>("[data-offline-message]"), (node) => ({
      id: node.dataset.offlineMessage!, top: node.offsetTop,
    }));
    el.scrollTop = anchorScrollTop(anchor, el, tops);
    if (target?.kind === "canvas" || target?.kind === "notebook") {
      document.getElementById(target.kind === "canvas" ? "offline-canvas" : `offline-page-${target.id}`)?.scrollIntoView();
    }
  }, [reading, snapshot.lesson.id, target]);

  return <>
    <h1>{snapshot.lesson.title}</h1>
    <p>Reconnect to send a message or edit this lesson.</p>
    {snapshot.packMaterial && <PackLesson material={snapshot.packMaterial} imageSource={(hash) => assets[hash]} />}
    <section ref={scroller} className="offline-lesson__transcript" aria-label="Saved conversation">
      {snapshot.messages.length === 0 && <p>No messages yet.</p>}
      {snapshot.messages.map((message) => <article key={message.id} data-offline-message={message.id}>
        <strong>{message.author === "tutor" ? "Tutor" : "You"}</strong>
        {message.author === "tutor" ? <Prose text={message.text} /> : <p><MathText text={message.text} /></p>}
        {message.attachments?.map((attachment) => {
          const name = attachment.page ? `${attachment.name}, page ${attachment.page}` : attachment.name;
          return assets[attachment.hash] ? <img key={name} src={assets[attachment.hash]} alt={name} />
            : <p key={name}>{name} · Image unavailable offline</p>;
        })}
      </article>)}
    </section>
    {snapshot.objects.length > 0 && <section id="offline-canvas">
      <h2>Canvas</h2>
      <DiagramArt objects={snapshot.objects} imageSource={(hash) => assets[hash]} />
      {snapshot.objects.some((object) => object.assetHash && !assets[object.assetHash]) && <p>Some canvas images are unavailable offline.</p>}
    </section>}
    {!!snapshot.notebook?.length && <section aria-label="Notebook">
      <h2>Notebook</h2>
      {snapshot.notebook.map((page) => <article key={page.id} id={`offline-page-${page.id}`}>
        <h3>{page.title}</h3>
        {page.blocks.map((block) => block.kind === "passage" ? <Prose key={block.id} text={block.text} /> :
          <DiagramArt key={block.id} objects={snapshot.objects.filter((object) => block.objectIds.includes(object.id))}
            imageSource={(hash) => assets[hash]} />)}
      </article>)}
    </section>}
  </>;
}
