import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import {
  initialSharedStudyTiming, Intents, sharedStudyPrompts, STUDY_DAYS, STUDY_SHARE_MAX_BYTES, studyPrerequisiteSummary, studyReviewLabel, studySourceDates,
  type FocusBundleOptions, type StudyActivity, type StudyGoalSummary, type StudyPlan, type StudyReview, type StudyShare,
} from "@learnt/protocol";
import type { TerminalConnection } from "./terminalLaunch.ts";
import { terminalText, textBlock } from "./terminalView.ts";

export const STUDY_HELP = `  :study                        List study plans
  :study-reviews <plan>         List a plan’s due and overdue reviews
  :study-review <number>        Start or resume a listed review, with a fresh problem when needed
  :study-export <number>        Show a plan’s shareable lessons and prompts
  :study-select <flexible|fixed> <lessons> <milestones> <prompts> [guidance]
                                Preview selections by number (e.g. all 2,4 1,3)
  :study-save <file>            Write the previewed bundle to a new JSON file
  :study-preview <file>         Preview a bundle or older study plan
  :study-import [date [minutes]] Import the previewed file. Minutes are Sun–Sat, comma-separated`;

function selectedIds(value: string, options: { id: string }[], allowNone: boolean): string[] {
  if (value === "all") return options.map(({ id }) => id);
  if (value === "none" && allowNone) return [];
  const ids = value.split(",").map((entry) => /^[1-9]\d*$/.test(entry) ? options[Number(entry) - 1]?.id : undefined);
  if (ids.some((id) => id === undefined)) throw new Error("Choose from the listed numbers.");
  return ids as string[];
}

function describeShare(share: StudyShare, original?: readonly StudyActivity[]): string {
  const fixed = share.timeline.kind === "fixed" ? share.timeline.dates : null;
  const active = share.version === 2 ? share.activePrompt : 0;
  const milestones = share.version === 2 ? share.milestoneIds : [];
  return [
    textBlock(terminalText(share.target.title), share.target.description),
    fixed ? `Fixed calendar · Target ${share.target.deadline} · ${share.target.timezone}`
      : "Flexible schedule · Activities are placed before the recipient’s deadline.",
    ...share.proposal.activities.map((item, index) => textBlock(
      `${index + 1}. ${terminalText(item.title)} · ${item.minutes} min${fixed ? ` · ${fixed[item.id] ?? "Unscheduled"}` : ""}${milestones.includes(item.id) ? " · Milestone" : ""}`,
      [
        ...studyPrerequisiteSummary(item, share.proposal.activities, original), item.description,
        ...item.sourceIndexes.map((index) => {
          const source = share.proposal.sources[index]!;
          return [source.title, studySourceDates(source)].filter(Boolean).join(" · ");
        }),
      ].join("\n"),
    )),
    textBlock("Plan summary", share.proposal.summary),
    ...share.proposal.sources.map((source) => textBlock("Source", [source.title, studySourceDates(source), source.url].filter(Boolean).join(" · "))),
    ...sharedStudyPrompts(share).map(({ title, text }, index) =>
      textBlock(`${index === active ? "Active prompt" : "Library prompt"} · ${terminalText(title)}`, text)),
    ...(share.guidance ? [textBlock("Focus guidance", share.guidance)] : []),
    "The recipient starts with their own learning history.",
  ].join("\n");
}

async function readShare(file: string): Promise<unknown> {
  if (!file) throw new Error("Use :study-preview <file>.");
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > STUDY_SHARE_MAX_BYTES) {
      throw new Error("Choose a bundle or plan file under 512 KB.");
    }
    const buffer = Buffer.alloc(STUDY_SHARE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > STUDY_SHARE_MAX_BYTES) throw new Error("Choose a bundle or plan file under 512 KB.");
    return JSON.parse(buffer.toString("utf8", 0, bytesRead));
  } finally {
    await handle.close();
  }
}

export function terminalStudy(
  connect: () => Promise<TerminalConnection>,
  write: (text: string) => void,
  openLesson: (lessonId: string, connection: TerminalConnection) => Promise<void>,
) {
  let goals: StudyGoalSummary[] = [];
  let due: { goalId: string; reviews: StudyReview[] } | undefined;
  let author: { plan: StudyPlan; options: FocusBundleOptions } | undefined;
  let exported: StudyShare | undefined;
  let incoming: StudyShare | undefined;
  const imports = new Intents();
  const reviewIntents = new Intents();

  return async (verb: string | undefined, arg: string): Promise<boolean> => {
    switch (verb) {
      case ":study":
        due = undefined;
        ({ goals } = await (await connect()).api.studyLibrary());
        write(goals.length ? goals.map(({ title }, index) => `${index + 1}. ${terminalText(title)}`).join("\n") : "No study plans yet.");
        return true;
      case ":study-reviews": {
        due = undefined;
        const goal = /^[1-9]\d*$/.test(arg) ? goals[Number(arg) - 1] : undefined;
        if (!goal) throw new Error("Use :study to list plans, then :study-reviews with a plan number.");
        const plan = await (await connect()).api.studyPlan(goal.id);
        const reviews = plan.reviews.filter(({ status }) => status === "due" || status === "overdue");
        due = { goalId: plan.id, reviews };
        write([
          `Due reviews · ${terminalText(plan.title)}`,
          ...reviews.map((review, index) => {
            const action = review.needsFresh ? "Fresh problem" : review.lessonId ? "Resume review" : "Start review";
            return `${index + 1}. ${terminalText(review.title)} · ${studyReviewLabel(review)} · ${review.due} · ${action}`;
          }),
          reviews.length ? "Use :study-review <number> to open a review." : "No reviews are due.",
        ].join("\n"));
        return true;
      }
      case ":study-review": {
        const review = /^[1-9]\d*$/.test(arg) ? due?.reviews[Number(arg) - 1] : undefined;
        if (!due || !review) throw new Error("Use :study-reviews <plan>, then :study-review with a review number.");
        // Let the host decide whether fresh evidence is needed at the time of the command.
        const data = { goalId: due.goalId, activityId: review.activityId, step: review.step, fresh: true };
        const connection = await connect();
        await reviewIntents.once(JSON.stringify(data), async (commandId) => {
          const { result } = await connection.api.studyCommand({ kind: "study.review", commandId, ...data });
          if (!result.sessionLessonId) throw new Error("The host did not return a review lesson.");
          await openLesson(result.sessionLessonId, connection);
        });
        return true;
      }
      case ":study-export": {
        author = exported = undefined;
        const goal = /^[1-9]\d*$/.test(arg) ? goals[Number(arg) - 1] : undefined;
        if (!goal) throw new Error("Use :study to list plans, then :study-export with a plan number.");
        const { api } = await connect();
        const [plan, options] = await Promise.all([api.studyPlan(goal.id), api.focusBundleOptions(goal.id)]);
        if (!plan.proposal) throw new Error("Finish building the plan before sharing it.");
        author = { plan, options };
        write([
          `Lessons in plan order · ${terminalText(plan.title)}`,
          ...plan.items.map(({ title, id }, index) => `${index + 1}. ${terminalText(title)}${plan.milestoneIds?.includes(id) ? " · Milestone" : ""}`),
          "Reusable prompts",
          ...options.prompts.map(({ title, id }, index) => `${index + 1}. ${terminalText(title)}${id === options.activePromptId ? " · Active" : ""}`),
          ...(options.hasGuidance ? ["Add guidance as the last argument to include focus guidance."] : []),
          "Use :study-select flexible all none none to preview all lessons.",
          "Supply comma-separated numbers, all, or none for milestones and prompts.",
        ].join("\n"));
        return true;
      }
      case ":study-select": {
        exported = undefined;
        const [schedule, lessons, milestones, prompts, guidance, extra] = arg.split(/\s+/);
        if (!author || (schedule !== "fixed" && schedule !== "flexible") || !lessons || !milestones || !prompts
          || (guidance !== undefined && guidance !== "guidance") || extra) {
          throw new Error("Use :study-export <number>, then :study-select <flexible|fixed> <lessons> <milestones> <prompts> [guidance].");
        }
        const { plan, options } = author;
        exported = await (await connect()).api.exportFocusBundle(plan.id, {
          schedule, activityIds: selectedIds(lessons, plan.items, false), milestoneIds: selectedIds(milestones, plan.items, true),
          promptIds: selectedIds(prompts, options.prompts, true), guidance: guidance === "guidance",
        });
        write(describeShare(exported, plan.items) + "\nUse :study-save <file> to save this bundle.");
        return true;
      }
      case ":study-save":
        if (!exported || !arg) throw new Error("Preview your selection, then use :study-save <file>.");
        await writeFile(arg, JSON.stringify(exported), { mode: 0o600, flag: "wx" });
        write("Bundle saved.");
        return true;
      case ":study-preview": {
        incoming = undefined;
        const content = await readShare(arg);
        incoming = await (await connect()).api.previewStudy(content);
        write(describeShare(incoming));
        write(incoming.timeline.kind === "fixed" ? "Use :study-import to keep the shared dates."
          : "Use :study-import <YYYY-MM-DD> [Sun,Mon,Tue,Wed,Thu,Fri,Sat minutes] to choose your deadline and availability.");
        return true;
      }
      case ":study-import": {
        if (!incoming) throw new Error("Use :study-preview <file> before importing.");
        const share = incoming;
        const { api } = await connect();
        let timing;
        if (share.timeline.kind === "flexible") {
          const [deadline, minutes, extra] = arg.split(/\s+/);
          if (!deadline || extra || (minutes && !/^\d{1,4}(,\d{1,4}){6}$/.test(minutes))) {
            throw new Error("Enter a target date and optionally seven comma-separated minutes, starting Sunday.");
          }
          const settings = await api.settings();
          const initial = initialSharedStudyTiming(share, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", settings);
          timing = { ...initial, deadline, availability: minutes ? minutes.split(",").map(Number) : initial.availability };
        } else if (arg) {
          throw new Error("Use :study-import without timing to keep the shared dates.");
        }
        const data = { share, timing };
        await imports.once(JSON.stringify(data), async (commandId) => {
          await api.studyCommand({ kind: "study.import", commandId, ...data });
        });
        incoming = undefined;
        write(`Imported ${terminalText(share.target.title)}.`);
        if (timing) write(`Target ${timing.deadline} · ${timing.timezone} · ${STUDY_DAYS.map((day, i) => `${day} ${timing.availability[i]} min`).join(", ")}`);
        return true;
      }
      default: return false;
    }
  };
}
