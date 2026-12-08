/**
 * “Why does the tutor think this?” (S12), without React so it is testable:
 * which tutor replies rest on which observations, and the plain-language lines
 * the evidence view shows.
 */
import type { LessonObservations, ObservationView } from "./observations.ts";
import { SKILL_STATUS_TEXT, type SkillStatus } from "./questions.ts";

/**
 * Tutor turn → the observations behind it: the turn recorded or corrected
 * them, or offered a fresh exercise aimed at their step. Those replies get a
 * “Why does the tutor think this?” link.
 */
export function whyByTurn(data: LessonObservations | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (turnId: string | null, id: string) => {
    if (!turnId) return;
    const list = out.get(turnId) ?? [];
    if (!list.includes(id)) list.push(id);
    out.set(turnId, list);
  };
  for (const v of data?.observations ?? []) {
    for (const o of [...v.history, v.current]) {
      if (o.lessonId === data?.lessonId) add(o.turnId, v.current.id);
    }
    for (const x of v.exercises) add(x.turnId, v.current.id);
  }
  return out;
}

/** The views to show for a set of observation IDs (current or replaced ones); all of them when `focus` is null. */
export function focused(data: LessonObservations | null, focus: string[] | null): ObservationView[] {
  const all = data?.observations ?? [];
  if (!focus) return all;
  return all.filter((v) => [v.current, ...v.history].some((o) => focus.includes(o.id)));
}

export const statusText = (s: SkillStatus) => SKILL_STATUS_TEXT[s];

/** The heading line for one view: the skill and where it comes from. */
export function originText(v: ObservationView): string {
  return v.local ? "This lesson" : `From your earlier lesson “${v.lessonTitle}”`;
}

/** What replaced what, in words, oldest first: "Tutor: …", "You corrected: “…” → …". */
export function revisionLines(v: ObservationView): Array<{ id: string; who: "tutor" | "learner"; text: string; replaced: boolean }> {
  return [...v.history, v.current].map((o, i, all) => ({
    id: o.id,
    who: o.kind === "correction" || (o.id === v.current.id && v.settingsEdited) ? "learner" : "tutor",
    text: o.kind === "correction" ? `corrected: “${o.said}” — now read as: ${o.interpretation}` : o.interpretation,
    replaced: i < all.length - 1,
  }));
}

export const STATUS_CHOICES: SkillStatus[] = ["independent", "with_help", "difficulty", "unknown"];
