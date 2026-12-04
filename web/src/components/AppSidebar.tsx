/** The library sidebar shared by Home and the question bank (S13). */
import { useEffect, useState } from "react";
import type { Lesson } from "@learnt/protocol";
import { api } from "../api.ts";
import { BankIcon, ClassroomIcon, HomeIcon, SearchIcon } from "./icons.tsx";

export function AppSidebar({ active, demo, bankCount }: { active: "home" | "bank" | "library"; demo: boolean; bankCount?: number }) {
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  useEffect(() => {
    api.lessons().then((r) => setLessons(r.lessons), () => {});
  }, []);
  const latest = lessons?.[0];
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <span className="brand-dot">l</span>
        <span>learnt</span>
      </div>
      <nav className="sidebar__nav">
        <a className={`nav-item${active === "home" ? " nav-item--active" : ""}`} href="#/">
          <HomeIcon /> Home
        </a>
        <a className={`nav-item${latest ? "" : " nav-item--disabled"}`} href={latest ? `#/lessons/${latest.id}` : undefined}>
          <ClassroomIcon /> Classroom
        </a>
      </nav>
      <div className="sidebar__label">Library</div>
      <nav className="sidebar__nav">
        <a className={`nav-item${active === "library" ? " nav-item--active" : ""}`} href="#/library" data-testid="nav-search">
          <SearchIcon /> Search library
        </a>
        <a className={`nav-item${active === "bank" ? " nav-item--active" : ""}`} href="#/bank" data-testid="nav-bank">
          <BankIcon /> Question bank{bankCount !== undefined && <span className="nav-item__count">{bankCount}</span>}
        </a>
      </nav>
      <div className="sidebar__footer">
        <span className="status-dot" /> Mac host · local library{demo && <span className="pill pill--demo">Demo</span>}
      </div>
    </aside>
  );
}
