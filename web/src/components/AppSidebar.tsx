import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { ConceptIcon, BankIcon, CatalogIcon, ClassroomIcon, HomeIcon, SearchIcon, SettingsIcon, StudyIcon } from "./icons.tsx";

export function AppSidebar({ active, lessons: suppliedLessons, classroomId, demo, offline, offlineLabel = "Host unreachable", bankCount }: {
  active: "home" | "settings" | "bank" | "library" | "assessments" | "concepts" | "catalog";
  bankCount?: number;
  lessons?: { id: string; label: string }[];
  classroomId?: string;
  demo?: boolean;
  offline?: boolean;
  offlineLabel?: string;
}) {
  const [recent, setRecent] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    if (suppliedLessons) return;
    api.lessons().then((r) => setRecent(r.lessons.map(({ id, title }) => ({ id, label: title }))), () => {});
  }, [suppliedLessons]);
  const lessons = suppliedLessons ?? recent;
  const activeLesson = classroomId ?? lessons[0]?.id;
  return (
    <aside className="sidebar">
      <div className="sidebar__brand"><span className="brand-dot">l</span><span>learnt</span></div>
      <nav className="sidebar__nav" aria-label="Main">
        <a className={`nav-item${active === "home" ? " nav-item--active" : ""}`} href="#/" aria-current={active === "home" ? "page" : undefined}>
          <HomeIcon /> Home
        </a>
        <a className={`nav-item${activeLesson ? "" : " nav-item--disabled"}`} href={activeLesson ? `#/lessons/${activeLesson}` : undefined}>
          <ClassroomIcon /> Classroom
        </a>
        <a className="nav-item" href="#/study"><StudyIcon /> Study plan</a>
      </nav>
      <div className="sidebar__label">Library</div>
      <nav className="sidebar__nav">
        <a className={`nav-item${active === "library" ? " nav-item--active" : ""}`} href="#/library" data-testid="nav-search">
          <SearchIcon /> Search library
        </a>
        <a className={`nav-item${active === "concepts" ? " nav-item--active" : ""}`} href="#/concepts">
          <ConceptIcon /> Concept map
        </a>
        <a className={`nav-item${active === "bank" ? " nav-item--active" : ""}`} href="#/bank" data-testid="nav-bank">
          <BankIcon /> Question bank{bankCount !== undefined && <span className="nav-item__count">{bankCount}</span>}
        </a>
        <a className="nav-item" href="#/practice"><StudyIcon /> Offline practice</a>
        <a className={`nav-item${active === "assessments" ? " nav-item--active" : ""}`} href="#/assessments">
          <StudyIcon /> Assessments
        </a>
        <a className={`nav-item${active === "catalog" ? " nav-item--active" : ""}`} href="#/catalog" data-testid="nav-catalog">
          <CatalogIcon /> Catalog
        </a>
      </nav>
      {lessons.length > 0 && <>
        <div className="sidebar__label">Recent lessons</div>
        <nav className="sidebar__nav" aria-label="Recent lessons">
          {lessons.slice(0, 8).map((lesson) => (
            <a key={lesson.id} className="nav-item nav-item--plain" href={`#/lessons/${lesson.id}`} title={lesson.label}>{lesson.label}</a>
          ))}
        </nav>
      </>}
      <nav className="sidebar__nav sidebar__settings">
        <a className={`nav-item${active === "settings" ? " nav-item--active" : ""}`} href="#/settings" aria-current={active === "settings" ? "page" : undefined}>
          <SettingsIcon /> Settings
        </a>
      </nav>
      <div className="sidebar__footer">
        <span className={`status-dot${offline ? " status-dot--off" : ""}`} />
        {offline ? offlineLabel : "Mac host · local library"}
        {demo && <span className="pill pill--demo">Demo</span>}
      </div>
    </aside>
  );
}
