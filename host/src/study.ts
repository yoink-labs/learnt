import {
  strongest, studyDate, type SharedStudyPlan, type StudySchedule, type LessonEvent, type StudyChangedEvent, type StudyCommand, type StudyCommandResult,
  type RevisedSlot, type StudyGoalSummary, type StudyItem, type StudyLibrary, type StudyPlan, type StudyProposal, type StudyTarget,
  type StudyTiming, type StudyTurn,
} from "@learnt/protocol";
import { assessmentGoalEvidence } from "./assessment.ts";
import { utcnow, type Row } from "./db.ts";
import { parseStudyProposal } from "./protocol.ts";
import type { QuestionStore } from "./questions.ts";
import { CommandRejected, newId, payloadHash, type Outcome, type Store } from "./store.ts";
import type { LibrarySettings } from "./settings.ts";
import { fitSharedStudy, fitStudy, nextStudyDay, studyCapacity } from "./scheduleStudy.ts";

type PendingTurn = { lessonId: string; turnId: string; text: string };
type StudyOutcome = Outcome & { pending?: PendingTurn };
const DIAGNOSTIC = "diagnostic";

interface Goal extends StudyGoalSummary {
  target: StudyTarget;
  revision: number;
  messageId: string | null;
  sharedSchedule?: StudySchedule;
  proposal: StudyProposal | null;
  dates: Record<string, string | null>;
}

function goalFromRow(row: Row): Goal {
  const target = JSON.parse(String(row.target_json)) as StudyTarget;
  return {
    id: String(row.lesson_id), title: target.title, deadline: target.deadline, target,
    revision: Number(row.revision), archivedAt: row.archived_at ? String(row.archived_at) : null,
    messageId: row.research_message_id === null ? null : String(row.research_message_id),
    sharedSchedule: (row.shared_schedule ?? undefined) as StudySchedule | undefined,
    proposal: row.proposal_json ? JSON.parse(String(row.proposal_json)) as StudyProposal : null,
    dates: row.dates_json ? JSON.parse(String(row.dates_json)) as Goal["dates"] : {},
  };
}

function checkDeadline(timing: StudyTiming): void {
  if (timing.deadline < studyDate(timing.timezone)) {
    throw new CommandRejected("bad_request", "Choose a deadline today or later.", 400);
  }
}

export class StudyStore {
  constructor(readonly store: Store, readonly questions: QuestionStore, readonly settings: LibrarySettings) {}

  private get db() { return this.store.db; }

  private goal(id: string): Goal {
    const row = this.db.get("SELECT * FROM study_goals WHERE lesson_id = ?", id);
    if (!row) throw new CommandRejected("not_found", "Goal not found.", 404);
    return goalFromRow(row);
  }

  library(): StudyLibrary {
    return this.db.read(() => {
      const goals = this.db.all("SELECT * FROM study_goals ORDER BY rowid DESC").map(goalFromRow);
      const active = goals.find((goal) => !goal.archivedAt);
      return {
        goals: goals.map(({ id, title, deadline, archivedAt }) => ({ id, title, deadline, archivedAt })),
        active: active ? this.planIn(active) : null,
      };
    });
  }

  plan(id: string): StudyPlan {
    return this.db.read(() => this.planIn(this.goal(id)));
  }

  private planIn(goal: Goal): StudyPlan {
    const today = studyDate(goal.target.timezone);
    const turn = this.db.get(
      "SELECT status, error_json FROM turns WHERE learner_message_id = ? ORDER BY rowid DESC LIMIT 1", goal.messageId,
    );
    const researchError = turn?.error_json ? (JSON.parse(String(turn.error_json)) as { message: string }).message : null;
    const sessions = new Map(this.db.all(
      "SELECT activity_id, lesson_id FROM study_sessions WHERE goal_id = ?", goal.id,
    ).map((row) => [String(row.activity_id), String(row.lesson_id)]));
    const diagnosticLessonId = sessions.get(DIAGNOSTIC) ?? null;
    const diagnostic = diagnosticLessonId ? this.questions.listIn(diagnosticLessonId).questions : [];
    const assessment = assessmentGoalEvidence(this.db, goal.id);
    const items = (goal.proposal?.activities ?? []).map((activity): StudyItem => {
      const lessonId = sessions.get(activity.id) ?? null;
      const practice = lessonId ? this.questions.listIn(lessonId).questions : [];
      let evidence: StudyItem["evidence"] = { status: "unknown", lessonId: null, attemptId: null };
      for (const question of [...diagnostic, ...practice]) {
        if (question.question.skill.id !== activity.skillId || !question.status.attemptId) continue;
        const best = strongest({ ...evidence, correctionId: null }, question.status);
        if (best === question.status) {
          evidence = { status: best.status, lessonId: question.question.lessonId, attemptId: best.attemptId };
        }
      }
      const measured = assessment.get(activity.skillId);
      if (measured && strongest({ ...evidence, correctionId: null }, { ...measured, correctionId: null }).attemptId === measured.attemptId) {
        evidence = { status: measured.status, lessonId: null, attemptId: measured.attemptId,
          assessment: { runId: measured.runId, index: measured.index } };
      }
      return {
        ...activity, date: goal.dates[activity.id] ?? null, lessonId, evidence,
        completed: practice.some(({ question, attempts }) =>
          question.skill.id === activity.skillId &&
          attempts.some((attempt) => attempt.questionVersion === question.version && attempt.result.correct)),
      };
    });
    return {
      ...goal.target, id: goal.id, revision: goal.revision, archivedAt: goal.archivedAt, today,
      research: goal.proposal ? "ready" : turn?.status === "streaming" && !goal.archivedAt ? "working" : "retry",
      researchError, proposal: goal.proposal, items, diagnosticLessonId, sharedSchedule: goal.sharedSchedule,
      availableMinutes: studyCapacity(today, goal.deadline, goal.target.availability),
    };
  }

  /** Called inside the exploration read transaction for the original practice lesson. */
  pendingSlotIn(lessonId: string): RevisedSlot | null {
    const linked = this.db.get("SELECT goal_id, activity_id FROM study_sessions WHERE lesson_id = ?", lessonId);
    if (!linked || linked.activity_id === DIAGNOSTIC) return null;
    const plan = this.planIn(this.goal(String(linked.goal_id)));
    return this.revisedSlot(plan, String(linked.activity_id));
  }

  private revisedSlot(plan: StudyPlan, activityId: string): RevisedSlot | null {
    const index = plan.items.findIndex((entry) => entry.id === activityId);
    const item = plan.items[index];
    if (plan.archivedAt || !item || item.completed || !item.date || item.date > plan.today) return null;
    const otherItems = plan.items.filter((entry) => entry.id !== item.id);
    const successorDate = plan.sharedSchedule === "flexible"
      ? plan.items.slice(index + 1).find((entry) => entry.date)?.date
      : null;
    const deadline = successorDate && successorDate < plan.deadline ? successorDate : plan.deadline;
    const suggestedDate = plan.today < deadline
      ? fitStudy([item], nextStudyDay(plan.today), deadline, plan.availability, otherItems)[item.id] ?? null
      : null;
    return {
      goalId: plan.id, activityId, revision: plan.revision, title: item.title,
      date: item.date, minutes: item.minutes, suggestedDate,
    };
  }

  export(goalId: string, schedule: StudySchedule, includePrompt: boolean, includeGuidance: boolean): SharedStudyPlan {
    return this.db.read(() => {
      const goal = this.goal(goalId);
      if (!goal.proposal) throw new CommandRejected("study_not_ready", "Finish building the plan before sharing it.", 409);
      const { title, description, deadline, timezone } = goal.target;
      const { prompt, guidance } = this.settings.shareableGuidance(goalId);
      return {
        format: "learnt.study-plan", version: 1, target: { title, description, deadline, timezone },
        proposal: goal.proposal,
        timeline: schedule === "fixed"
          ? { kind: "fixed", dates: Object.fromEntries(goal.proposal.activities.map(({ id }) => [id, goal.dates[id] ?? null])) }
          : { kind: "flexible" },
        ...(includePrompt && prompt ? { prompt } : {}),
        ...(includeGuidance && guidance ? { guidance } : {}),
      };
    });
  }

  /** Only the host-designated learner message (and its retries) carries these instructions. */
  turnContext(lessonId: string, messageId: string): StudyTurn | undefined {
    const research = this.db.get("SELECT * FROM study_goals WHERE lesson_id = ? AND research_message_id = ?", lessonId, messageId);
    if (research) {
      const goal = goalFromRow(research);
      if (!goal.archivedAt && !goal.proposal) return { kind: "research", target: goal.target };
    }
    const session = this.db.get(
      "SELECT goal_id, activity_id FROM study_sessions WHERE lesson_id = ? AND first_message_id = ?", lessonId, messageId,
    );
    if (!session) return;
    const goal = this.goal(String(session.goal_id));
    if (session.activity_id === DIAGNOSTIC) return { kind: "diagnostic", target: goal.target, activities: goal.proposal!.activities };
    const activity = goal.proposal!.activities.find(({ id }) => id === session.activity_id)!;
    return { kind: "practice", target: goal.target, activity };
  }

  /** Called inside the classroom tool's write transaction and savepoint. */
  proposeIn(lessonId: string, messageId: string, args: unknown, commandId: string): { proposal: StudyProposal; event: LessonEvent } {
    const goal = this.goal(lessonId);
    this.requireOpen(goal);
    if (goal.messageId !== messageId || goal.proposal) {
      throw new CommandRejected("study_not_ready", "Use this tool on the goal's current research turn.", 409);
    }
    const proposal = parseStudyProposal(args);
    const dates = this.fit(goal.target, proposal.activities);
    this.db.run("UPDATE study_goals SET proposal_json = ?, dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
      JSON.stringify(proposal), JSON.stringify(dates), goal.id);
    return { proposal, event: this.changed(goal.id, commandId, goal.revision + 1, "proposed") };
  }

  apply(command: StudyCommand): StudyOutcome {
    const digest = payloadHash("study", command);
    return this.db.write(() => {
      const previous = this.store.existingReceipt(command.commandId, digest);
      if (previous) return { receipt: previous, events: [], fresh: false };

      let goal: Goal;
      let change: StudyChangedEvent["result"]["change"] | undefined;
      let pending: PendingTurn | undefined;
      let sessionLessonId: string | undefined;
      const events: LessonEvent[] = [];

      if (command.kind === "study.create") {
        const target = { ...command.target, title: command.target.title.trim(), description: command.target.description.trim() };
        checkDeadline(target);
        const lessonId = this.createLesson(`Plan · ${target.title}`, events);
        const turn = this.send(lessonId, "Research my goal and propose a study plan.", events);
        this.db.run("INSERT INTO study_goals (lesson_id, target_json, research_message_id) VALUES (?, ?, ?)",
          lessonId, JSON.stringify(target), turn.messageId);
        goal = this.goal(lessonId);
        pending = turn.pending;
        change = "created";
      } else if (command.kind === "study.import") {
        const { share, timing } = command;
        const target = { ...share.target, ...(timing ?? { availability: [0, 0, 0, 0, 0, 0, 0] }) };
        if (timing) checkDeadline(timing);
        const dates = share.timeline.kind === "fixed" ? share.timeline.dates : fitSharedStudy(
          share.proposal.activities, studyDate(target.timezone), target.deadline, target.availability,
        );
        const lessonId = this.createLesson(`Plan · ${target.title}`, events);
        this.db.run(
          "INSERT INTO study_goals (lesson_id, target_json, proposal_json, dates_json, shared_schedule) VALUES (?, ?, ?, ?, ?)",
          lessonId, JSON.stringify(target), JSON.stringify(share.proposal), JSON.stringify(dates), share.timeline.kind,
        );
        this.settings.importGuidanceIn(lessonId, share);
        goal = this.goal(lessonId);
        change = "created";
      } else {
        goal = this.goal(command.goalId);
        this.requireOpen(goal);
        if ("expectedRevision" in command && goal.revision !== command.expectedRevision) {
          throw new CommandRejected("stale_revision", "The plan changed. Refresh it before editing.", 409);
        }

        if (command.kind === "study.research") {
          if (!goal.proposal) {
            const turn = this.send(goal.id, "Try researching my goal and proposing a study plan again.", events);
            this.db.run("UPDATE study_goals SET research_message_id = ?, revision = revision + 1 WHERE lesson_id = ?",
              turn.messageId, goal.id);
            pending = turn.pending;
            change = "research";
          }
        } else if (command.kind === "study.archive") {
          this.db.run("UPDATE study_goals SET archived_at = ?, revision = revision + 1 WHERE lesson_id = ?", utcnow(), goal.id);
          change = "archived";
        } else if (command.kind === "study.edit") {
          if (goal.sharedSchedule === "fixed") {
            throw new CommandRejected("fixed_schedule", "This plan follows the dates in the shared calendar.", 409);
          }
          checkDeadline(command.timing);
          const fit = goal.sharedSchedule === "flexible" ? fitSharedStudy : fitStudy;
          const target = { ...goal.target, ...command.timing };
          const plan = this.planIn(goal);
          const dates = {
            ...goal.dates,
            ...fit(plan.items.filter((item) => !item.completed), studyDate(target.timezone), target.deadline,
              target.availability, plan.items.filter((item) => item.completed)),
          };
          this.db.run("UPDATE study_goals SET target_json = ?, dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
            JSON.stringify(target), JSON.stringify(dates), goal.id);
          change = "edited";
        } else if (command.kind === "study.reschedule") {
          const slot = this.revisedSlot(this.planIn(goal), command.activityId);
          if (!slot || slot.suggestedDate !== command.date) {
            throw new CommandRejected("study_slot_unavailable", "That slot is no longer available. Review the current plan.", 409);
          }
          const dates = { ...goal.dates, [slot.activityId]: command.date };
          this.db.run("UPDATE study_goals SET dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
            JSON.stringify(dates), goal.id);
          change = "rescheduled";
        } else {
          const id = command.activityId ?? DIAGNOSTIC;
          const activity = goal.proposal?.activities.find((item) => item.id === command.activityId);
          if (!goal.proposal || (command.activityId && !activity)) {
            throw new CommandRejected("study_not_ready", "This study activity is unavailable.", 409);
          }
          const session = this.db.get("SELECT lesson_id FROM study_sessions WHERE goal_id = ? AND activity_id = ?", goal.id, id);
          if (session) {
            sessionLessonId = String(session.lesson_id);
          } else {
            sessionLessonId = this.createLesson(activity?.title ?? `Diagnostic · ${goal.title}`, events);
            const turn = this.send(sessionLessonId, activity ? `Start practice on ${activity.title}.` : "Start my diagnostic.", events);
            this.db.run("INSERT INTO study_sessions (goal_id, activity_id, lesson_id, first_message_id) VALUES (?, ?, ?, ?)",
              goal.id, id, sessionLessonId, turn.messageId);
            this.db.run("UPDATE study_goals SET revision = revision + 1 WHERE lesson_id = ?", goal.id);
            pending = turn.pending;
            change = "started";
          }
        }
        if (change) goal.revision += 1;
      }

      if (change) events.push(this.changed(goal.id, command.commandId, goal.revision, change));
      const result: StudyCommandResult = { goalId: goal.id, revision: goal.revision, ...(sessionLessonId ? { sessionLessonId } : {}) };
      const receipt = {
        commandId: command.commandId, lessonId: goal.id,
        sequence: Number(this.store.lessonRow(goal.id).last_sequence), result: { ...result },
      };
      this.store.saveReceipt(command.commandId, goal.id, command.kind, digest, receipt);
      return { receipt, events, fresh: true, pending };
    });
  }

  private requireOpen(goal: Goal): void {
    if (goal.archivedAt) throw new CommandRejected("study_archived", "This goal has been archived.", 409);
  }

  private fit(timing: StudyTiming, items: readonly { id: string; minutes: number }[]) {
    return fitStudy(items, studyDate(timing.timezone), timing.deadline, timing.availability);
  }

  private changed(lessonId: string, commandId: string, revision: number, change: StudyChangedEvent["result"]["change"]) {
    return this.store.appendEvent(lessonId, "study.changed", commandId, { revision, change });
  }

  private createLesson(title: string, events: LessonEvent[]): string {
    const created = this.store.createLessonIn(newId("study_lesson"), title);
    events.push(...created.events);
    return created.receipt.lessonId;
  }

  private send(lessonId: string, text: string, events: LessonEvent[]) {
    const queued = this.store.sendMessageIn(lessonId, { kind: "message.send", commandId: newId("study_message"), text });
    events.push(...queued.events);
    return {
      messageId: String(queued.receipt.result.messageId),
      pending: { lessonId, turnId: String(queued.receipt.result.turnId), text },
    };
  }
}
