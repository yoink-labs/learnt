import {
  DEFAULT_REVIEW_INTERVALS, questionStatus, strongest, studyDate, type BridgeErrorBody, type FocusBundleOptions, type FocusBundleSelection, type OpenQuestionCommand, type ReviewInterval, type SharedFocusBundle, type SharedStudyPlan, type StudySchedule, type LessonEvent, type StudyChangedEvent, type StudyCommand, type StudyCommandResult,
  type QuestionState, type RevisedSlot, type StudyActivity, type StudyGoalSummary, type StudyItem, type StudyLibrary, type StudyPlan, type StudyProposal, type StudyTarget,
  type StudyTiming, type StudyTurn, type StudyChangeContext, type StudyChangeDecision, type StudyChangeProposal,
  type AssistanceSeen, type StudySubmissionHelp,
} from "@learnt/protocol";
import { LEARNER } from "./canvas.ts";
import { assessmentGoalEvidence } from "./assessment.ts";
import type { ConceptStore } from "./concepts.ts";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload, parseSharedStudy, parseStudyChangeSuggestion, parseStudyProposal } from "./protocol.ts";
import type { QuestionStore } from "./questions.ts";
import { CommandRejected, newId, payloadHash, type Outcome, type Store } from "./store.ts";
import type { LibrarySettings } from "./settings.ts";
import { fitSharedStudy, fitStudy, fixedStudyDates, nextStudyDay, prerequisiteStart, recoveryBookings, reserveStudyReviews, studyActivityOrder, studyCapacity, type StudyBooking } from "./scheduleStudy.ts";
import { reviewPrompts, reviewTimeline } from "./studyReviews.ts";

type PendingTurn = { lessonId: string; turnId: string; text: string };
type StudyOutcome = Outcome & { pending?: PendingTurn };
const DIAGNOSTIC = "diagnostic";

interface Goal extends StudyGoalSummary {
  target: StudyTarget;
  revision: number;
  messageId: string | null;
  sharedSchedule?: StudySchedule;
  proposal: StudyProposal | null;
  milestoneIds?: string[];
  dates: Record<string, string | null>;
  intervals: ReviewInterval[];
}

type GoalBooking = NonNullable<StudyItem["sharedWith"]> & { date: string; skillId: string; minutes: number; shareable: boolean };
type GoalSubmission = StudySubmissionHelp & { skillId: string; submittedAt: string };

function helpAfter(submissions: readonly GoalSubmission[], skillId: string, attemptId: string | null): StudySubmissionHelp[] {
  const citedIndex = submissions.findIndex((entry) => entry.attemptId === attemptId);
  const cited = submissions[citedIndex];
  if (!cited) return [];
  return submissions.filter((entry, index) => entry.skillId === skillId && entry.assistance.length > 0 && (
    entry.submittedAt > cited.submittedAt ||
    // Classroom rows have insertion order, and submissions within a round have response order.
    (entry.submittedAt === cited.submittedAt && index > citedIndex && entry.assessment?.runId === cited.assessment?.runId)
  )).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))
    .map(({ skillId: _skillId, submittedAt: _submittedAt, ...help }) => help);
}

function prerequisiteActivities(activities: readonly StudyActivity[]): Set<string> {
  return new Set(activities.flatMap(({ id, prerequisiteIds }) => prerequisiteIds?.length ? [id, ...prerequisiteIds] : []));
}

function practiceCompleted(skillId: string, questions: readonly QuestionState[]): boolean {
  return questions.some(({ question, attempts }) => question.skill.id === skillId &&
    attempts.some((attempt) => attempt.questionVersion === question.version && attempt.result.correct));
}

function sharedBooking(activity: StudyActivity, activities: readonly StudyActivity[], bookings: readonly GoalBooking[],
  deadline: string): GoalBooking | undefined {
  // Multiple activities for the same skill can be distinct exercises.
  if (activities.filter(({ skillId }) => skillId === activity.skillId).length !== 1) return;
  return bookings.find((booking) => booking.shareable && booking.skillId === activity.skillId && booking.date <= deadline);
}

function goalFromRow(row: Row): Goal {
  const target = JSON.parse(String(row.target_json)) as StudyTarget;
  const stored = row.proposal_json ? JSON.parse(String(row.proposal_json)) as StudyProposal & { milestoneIds?: string[] } : null;
  const { milestoneIds, ...proposal } = stored ?? {};
  return {
    id: String(row.lesson_id), title: target.title, deadline: target.deadline, target,
    revision: Number(row.revision), archivedAt: row.archived_at ? String(row.archived_at) : null,
    messageId: row.research_message_id === null ? null : String(row.research_message_id),
    sharedSchedule: (row.shared_schedule ?? undefined) as StudySchedule | undefined,
    proposal: stored ? proposal as StudyProposal : null, milestoneIds,
    dates: row.dates_json ? JSON.parse(String(row.dates_json)) as Goal["dates"] : {},
    intervals: row.review_intervals_json ? JSON.parse(String(row.review_intervals_json)) as ReviewInterval[] : [...DEFAULT_REVIEW_INTERVALS],
  };
}

function checkDeadline(timing: StudyTiming): void {
  if (timing.deadline < studyDate(timing.timezone)) {
    throw new CommandRejected("bad_request", "Choose a deadline today or later.", 400);
  }
}

function canEditDuration(item: StudyItem | undefined): item is StudyItem {
  return !!item && !item.completed && !item.lessonId && !item.sharedWith;
}

export class StudyStore {
  constructor(readonly store: Store, readonly questions: QuestionStore, readonly settings: LibrarySettings,
    private readonly concepts: ConceptStore) {}

  private get db() { return this.store.db; }

  private goal(id: string, includeDeleted = false): Goal {
    const row = this.db.get(
      "SELECT * FROM study_goals WHERE lesson_id = ? AND (deleted_at IS NULL OR ?)", id, Number(includeDeleted),
    );
    if (!row) throw new CommandRejected("not_found", "Goal not found.", 404);
    return goalFromRow(row);
  }

  private calendar(goalId: string) {
    const goals = this.db.all(`SELECT * FROM study_goals WHERE archived_at IS NULL
      AND deleted_at IS NULL AND proposal_json IS NOT NULL ORDER BY rowid`).map((row) => {
      const goal = goalFromRow(row);
      const today = studyDate(goal.target.timezone);
      const activities = goal.proposal!.activities;
      const assessment = assessmentGoalEvidence(this.db, goal.id);
      const reviews = reviewTimeline(this.db, {
        id: goal.id, today, timezone: goal.target.timezone, intervals: goal.intervals, activities,
      }, assessment.anchors);
      const sessions = new Map(this.db.all("SELECT activity_id, lesson_id FROM study_sessions WHERE goal_id = ?", goal.id)
        .map((row) => [String(row.activity_id), String(row.lesson_id)]));
      const practices = activities.map(({ id, skillId, minutes, prerequisiteIds }) => {
        const date = goal.dates[id];
        const lesson = sessions.get(id);
        return { id, date: date ?? null, minutes, prerequisiteIds,
          completed: !!lesson && practiceCompleted(skillId, this.questions.listIn(lesson).questions) };
      });
      return { ...goal.target, id: goal.id, today, fixed: goal.sharedSchedule === "fixed",
        ordered: goal.sharedSchedule === "flexible", practices, reviews, assessment };
    });
    return { ...reserveStudyReviews(goals), current: goals.find(({ id }) => id === goalId) };
  }

  private otherBookings(goalId: string, dates?: ReadonlyMap<string, ReadonlyMap<string, string | null>>): GoalBooking[] {
    return this.db.all(`SELECT * FROM study_goals WHERE lesson_id <> ? AND archived_at IS NULL
      AND deleted_at IS NULL AND dates_json IS NOT NULL ORDER BY rowid`, goalId).flatMap((row) => {
      const goal = goalFromRow(row);
      const activities = goal.proposal?.activities ?? [];
      const constrained = prerequisiteActivities(activities);
      return activities.flatMap(({ id, skillId, minutes }) => {
        const projected = dates?.get(goal.id);
        const date = projected?.has(id) ? projected.get(id) : goal.dates[id];
        return date ? [{ goalId: goal.id, goalTitle: goal.title, activityId: id, date, minutes, skillId,
          shareable: !constrained.has(id) && activities.filter((activity) => activity.skillId === skillId).length === 1 }] : [];
      });
    });
  }

  library(): StudyLibrary {
    return this.db.read(() => {
      const goals = this.db.all("SELECT * FROM study_goals WHERE deleted_at IS NULL ORDER BY rowid DESC").map(goalFromRow);
      const active = goals.find((goal) => !goal.archivedAt);
      return {
        goals: goals.map(({ id, title, deadline, archivedAt }) => ({ id, title, deadline, archivedAt })),
        active: active ? this.planIn(active, { includeMissedSlots: true }) : null,
      };
    });
  }

  plan(id: string, { includeDeleted = false } = {}): StudyPlan {
    return this.db.read(() => this.planIn(this.goal(id, includeDeleted), { includeMissedSlots: true }));
  }

  private classroomSubmissions(goalId: string): GoalSubmission[] {
    return this.db.all(`SELECT a.id, a.lesson_id, a.submitted_at, a.assistance_json, COALESCE(q.skill_id, q.id) AS skill_id
      FROM attempts a JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
      WHERE a.lesson_id IN (
        SELECT lesson_id FROM study_sessions WHERE goal_id = ?
        UNION SELECT lesson_id FROM study_reviews WHERE goal_id = ?
        UNION SELECT l.lesson_id FROM study_objective_links l JOIN study_goals g ON g.lesson_id = l.owner_id
          WHERE l.goal_id = ? AND g.deleted_at IS NULL
      ) ORDER BY a.rowid`, goalId, goalId, goalId).map((row) => ({
      attemptId: String(row.id), lessonId: String(row.lesson_id), submittedAt: String(row.submitted_at), skillId: String(row.skill_id),
      assistance: [...new Set((JSON.parse(String(row.assistance_json)) as AssistanceSeen[]).map(({ kind }) => kind))],
    }));
  }

  private planIn(goal: Goal, { calendar = this.calendar(goal.id), includeMissedSlots = false } = {}): StudyPlan {
    const today = studyDate(goal.target.timezone);
    const bookings = goal.archivedAt ? [] : this.otherBookings(goal.id, calendar.dates);
    const ownerBookings = calendar.reservations.length ? this.otherBookings(goal.id) : bookings;
    const reservations = goal.archivedAt ? [] : calendar.reservations;
    const turn = this.db.get(
      "SELECT id, status, stop_reason, error_json FROM turns WHERE learner_message_id = ? ORDER BY rowid DESC LIMIT 1", goal.messageId,
    );
    const researchTurnId = turn?.status === "streaming" && !goal.archivedAt && !goal.proposal ? String(turn.id) : undefined;
    const failure = turn?.error_json ? JSON.parse(String(turn.error_json)) as BridgeErrorBody : null;
    let researchError = failure?.message ?? null;
    if (turn?.status === "interrupted") {
      researchError = turn.stop_reason === "cancelled" ? "This research attempt was stopped."
        : "Research was interrupted before the tutor saved a plan.";
    }
    const sessions = new Map(this.db.all(
      "SELECT activity_id, lesson_id FROM study_sessions WHERE goal_id = ?", goal.id,
    ).map((row) => [String(row.activity_id), String(row.lesson_id)]));
    const diagnosticLessonId = sessions.get(DIAGNOSTIC) ?? null;
    const diagnosticFinishedAt = diagnosticLessonId ? this.store.diagnosticIn(diagnosticLessonId)?.finishedAt : null;
    const diagnostic = diagnosticLessonId ? this.questions.listIn(diagnosticLessonId).questions : [];
    const activities = goal.proposal?.activities ?? [];
    const { evidence: assessment, anchors, submissions: assessmentSubmissions } = calendar.current?.assessment ?? assessmentGoalEvidence(this.db, goal.id);
    let submissions: GoalSubmission[] | undefined;
    const reviews = calendar.current?.reviews ?? reviewTimeline(this.db, {
      id: goal.id, today, timezone: goal.target.timezone, intervals: goal.intervals, activities,
    }, anchors);
    const skillByActivity = new Map(activities.map(({ id, skillId }) => [id, skillId]));
    const reviewed = new Map(reviews.filter(({ attemptId }) => attemptId).map((review) => [skillByActivity.get(review.activityId), review]));
    const activeStudyMs = Number(this.db.get(
      `SELECT SUM(active_ms) AS total FROM study_time WHERE lesson_id = ?
       OR lesson_id IN (SELECT lesson_id FROM study_sessions WHERE goal_id = ?)
       OR lesson_id IN (SELECT lesson_id FROM study_reviews WHERE goal_id = ?)`, goal.id, goal.id, goal.id,
    )?.total ?? 0);
    const links = new Map(this.db.all(`SELECT l.activity_id, l.owner_id, l.owner_activity_id, l.lesson_id
      FROM study_objective_links l JOIN study_goals g ON g.lesson_id = l.owner_id AND g.deleted_at IS NULL
      WHERE l.goal_id = ?`, goal.id).map((row) => [String(row.activity_id), row]));
    const items = activities.map((activity): StudyItem => {
      const projected = calendar.dates.get(goal.id);
      const date = projected?.has(activity.id) ? projected.get(activity.id) ?? null : goal.dates[activity.id] ?? null;
      const localLesson = sessions.get(activity.id);
      const link = links.get(activity.id);
      const booking = !goal.dates[activity.id] && link && ownerBookings.find((entry) =>
        entry.goalId === link.owner_id && entry.activityId === link.owner_activity_id && entry.date <= goal.deadline);
      const sharedDate = booking && bookings.find(({ goalId, activityId }) => goalId === booking.goalId && activityId === booking.activityId)?.date;
      const sharedWith = booking && { goalId: booking.goalId, goalTitle: booking.goalTitle, activityId: booking.activityId,
        date: sharedDate && sharedDate <= goal.deadline ? sharedDate : null };
      const lessonId = localLesson ?? (link?.lesson_id ? String(link.lesson_id) : null);
      const practice = lessonId ? this.questions.listIn(lessonId).questions : [];
      let evidence: StudyItem["evidence"] = { status: "unknown", lessonId: null, attemptId: null };
      for (const question of [...diagnostic, ...practice]) {
        if (question.question.skill.id !== activity.skillId) continue;
        const firstGraded = question.attempts.find((attempt) => attempt.result.status !== "ungraded");
        for (const attempt of question.attempts) {
          if (attempt.questionVersion !== question.question.version) continue;
          const candidate = questionStatus([attempt], question.evidence);
          if (candidate.status === "independent" && attempt.result.status !== "ungraded") {
            if (!attempt.result.correct) candidate.status = "difficulty";
            else if (attempt.id !== firstGraded?.id || attempt.assistance.some(({ kind }) => kind !== "clarification")) candidate.status = "with_help";
          }
          if (strongest({ ...evidence, correctionId: null }, candidate) === candidate) {
            evidence = { status: candidate.status, lessonId: attempt.lessonId, attemptId: candidate.attemptId };
          }
        }
      }
      const measured = assessment.get(activity.skillId);
      if (measured && strongest({ ...evidence, correctionId: null }, { ...measured, correctionId: null }).attemptId === measured.attemptId) {
        evidence = { status: measured.status, lessonId: null, attemptId: measured.attemptId,
          assessment: { runId: measured.runId, index: measured.index } };
      }
      const review = reviewed.get(activity.skillId);
      if (review) evidence = { status: "independent", lessonId: review.lessonId, attemptId: review.attemptId };
      const subsequentHelp = evidence.status === "independent"
        ? helpAfter(submissions ??= [...this.classroomSubmissions(goal.id), ...assessmentSubmissions], activity.skillId, evidence.attemptId)
        : [];
      return {
        ...activity, date, ...(sharedWith ? { sharedWith } : {}), lessonId, evidence,
        ...(subsequentHelp.length ? { subsequentHelp } : {}),
        completed: practiceCompleted(activity.skillId, practice),
      };
    });
    const availableMinutes = studyCapacity(today, goal.deadline, goal.target.availability, [...bookings, ...reservations]);
    const reviewReservedMinutes = studyCapacity(today, goal.deadline, goal.target.availability, bookings) - availableMinutes;
    const plan: StudyPlan = {
      ...goal.target, id: goal.id, revision: goal.revision, archivedAt: goal.archivedAt, today,
      research: goal.proposal ? "ready" : researchTurnId ? "working" : "retry",
      ...(researchTurnId ? { researchTurnId } : {}),
      ...(failure?.recovery ? { researchRecovery: failure.recovery } : {}),
      researchError, proposal: goal.proposal, items, diagnosticLessonId, sharedSchedule: goal.sharedSchedule,
      ...(diagnosticFinishedAt && { diagnosticFinishedAt }),
      ...(goal.milestoneIds ? { milestoneIds: goal.milestoneIds } : {}),
      activeStudyMs, reviewIntervals: goal.intervals, reviews,
      availableMinutes, ...(reviewReservedMinutes ? { reviewReservedMinutes } : {}),
    };
    if (includeMissedSlots && !plan.archivedAt) {
      const busy = [...bookings, ...reservations];
      for (const item of items) {
        if (!item.completed && !item.sharedWith && item.date && item.date < today) {
          item.suggestedDate = this.recoveryDate(goal, plan, item, busy, reservations.length ? ownerBookings : undefined);
        }
      }
    }
    return plan;
  }

  /** Called inside the exploration read transaction for the original practice lesson. */
  pendingSlotIn(lessonId: string): RevisedSlot | null {
    const linked = this.db.get(
      `SELECT s.goal_id, s.activity_id FROM study_sessions s JOIN study_goals g ON g.lesson_id = s.goal_id
         WHERE s.lesson_id = ? AND g.deleted_at IS NULL AND g.archived_at IS NULL`, lessonId,
    );
    if (!linked || linked.activity_id === DIAGNOSTIC) return null;
    return this.revisedSlot(this.goal(String(linked.goal_id)), String(linked.activity_id));
  }

  private revisedSlot(goal: Goal, activityId: string): RevisedSlot | null {
    const calendar = this.calendar(goal.id);
    const plan = this.planIn(goal, { calendar });
    const item = plan.items.find((entry) => entry.id === activityId);
    if (plan.archivedAt || !item || item.completed || !item.date || item.date > plan.today) return null;
    const busy = [...this.otherBookings(plan.id, calendar.dates), ...calendar.reservations];
    return {
      goalId: plan.id, activityId, revision: plan.revision, title: item.title,
      date: item.date, minutes: item.minutes, suggestedDate: this.recoveryDate(goal, plan, item, busy,
        calendar.reservations.length ? this.otherBookings(plan.id) : undefined),
    };
  }

  private recoveryDate(goal: Goal, plan: StudyPlan, item: StudyItem, busy: readonly StudyBooking[],
    storedBookings?: readonly StudyBooking[]): string | null {
    if (plan.sharedSchedule === "fixed" || item.sharedWith) return null;
    const siblings = plan.items.filter((entry) => entry.id !== item.id);
    const projected = [...siblings, ...busy];
    const otherItems = storedBookings ? recoveryBookings(projected, [
      ...siblings.map(({ id, minutes }) => ({ date: goal.dates[id] ?? null, minutes })), ...storedBookings,
    ]) : projected;
    let successorDate: string | null | undefined;
    if (plan.sharedSchedule === "flexible") {
      const ordered = studyActivityOrder(plan.items);
      for (const entry of ordered.slice(ordered.indexOf(item) + 1)) {
        for (const date of [entry.date, goal.dates[entry.id]]) {
          if (date && (!successorDate || date < successorDate)) successorDate = date;
        }
      }
    }
    const deadline = successorDate && successorDate < plan.deadline ? successorDate : plan.deadline;
    const completed = new Set(plan.items.filter((entry) => entry.completed).map(({ id }) => id));
    const next = plan.today < deadline ? nextStudyDay(plan.today) : null;
    const start = next && prerequisiteStart(item, next, new Map(plan.items.map(({ id, date }) => [id, date])), completed);
    const date = start
      ? fitStudy([{ id: item.id, minutes: item.minutes }], start, deadline, plan.availability, otherItems)[item.id] ?? null
      : null;
    return date && !plan.items.some((entry) => !entry.completed && entry.prerequisiteIds?.includes(item.id)
      && ((entry.date && entry.date <= date) || (goal.dates[entry.id] && goal.dates[entry.id]! <= date))) ? date : null;
  }

  private exportTimeline(goal: Goal, schedule: StudySchedule, activities: StudyActivity[]): SharedStudyPlan["timeline"] {
    if (schedule === "flexible") return { kind: "flexible" };
    const dates = Object.fromEntries(this.planIn(goal).items.map(({ id, date, sharedWith }) => [id, date ?? sharedWith?.date ?? null]));
    return { kind: "fixed", dates: fixedStudyDates(activities, dates) };
  }

  export(goalId: string, schedule: StudySchedule, includePrompt: boolean, includeGuidance: boolean): SharedStudyPlan {
    return this.db.read(() => {
      const goal = this.goal(goalId);
      if (!goal.proposal) throw new CommandRejected("study_not_ready", "Finish building the plan before sharing it.", 409);
      const { title, description, deadline, timezone } = goal.target;
      const { activePromptId, prompts, guidance } = this.settings.focusSharing(goalId);
      const active = prompts.find(({ id }) => id === activePromptId);
      // The legacy export keeps its original activity shape.
      const activities = goal.proposal.activities.map(({ prerequisiteIds: _prerequisiteIds, conceptId: _conceptId, ...activity }) => activity);
      return {
        format: "learnt.study-plan", version: 1, target: { title, description, deadline, timezone },
        proposal: { ...goal.proposal, activities },
        timeline: this.exportTimeline(goal, schedule, activities),
        ...(includePrompt && active ? { prompt: { title: active.title, text: active.text } } : {}),
        ...(includeGuidance && guidance ? { guidance } : {}),
      };
    });
  }

  focusBundleOptions(goalId: string): FocusBundleOptions {
    return this.db.read(() => {
      this.goal(goalId);
      const { activePromptId, prompts, guidance } = this.settings.focusSharing(goalId);
      return { activePromptId, prompts: prompts.map(({ id, title }) => ({ id, title })), hasGuidance: !!guidance };
    });
  }

  exportFocusBundle(goalId: string, selection: FocusBundleSelection): SharedFocusBundle {
    return this.db.read(() => {
      const goal = this.goal(goalId);
      if (!goal.proposal) throw new CommandRejected("study_not_ready", "Finish building the plan before sharing it.", 409);
      const { title, description, deadline, timezone } = goal.target;
      const selectedIds = new Set(selection.activityIds);
      const selected = goal.proposal.activities.filter(({ id }) => selectedIds.has(id));
      const library = this.settings.focusSharing(goalId);
      const selectedPrompts = library.prompts.filter(({ id }) => selection.promptIds.includes(id));
      if (selected.length !== selection.activityIds.length || selectedPrompts.length !== selection.promptIds.length) {
        throw new CommandRejected("bad_request", "A selected lesson or prompt is unavailable. Reopen the export to refresh it.", 400);
      }
      const usedSources = new Set(selected.flatMap(({ sourceIndexes }) => sourceIndexes));
      const sourceIndexes = [...usedSources].sort((a, b) => a - b);
      const sources = sourceIndexes.map((index) => goal.proposal!.sources[index]!);
      const activities = selected.map(({ id, title, description, minutes, skillId, sourceIndexes: indexes, prerequisiteIds }) => {
        const retained = prerequisiteIds?.filter((id) => selectedIds.has(id)) ?? [];
        return { id, title, description, minutes, skillId, sourceIndexes: indexes.map((index) => sourceIndexes.indexOf(index)),
          ...(retained.length ? { prerequisiteIds: retained } : {}) };
      });
      const activePrompt = selectedPrompts.findIndex(({ id }) => id === library.activePromptId);
      const bundle: SharedFocusBundle = {
        format: "learnt.study-plan", version: 2, target: { title, description, deadline, timezone },
        proposal: { summary: goal.proposal.summary, sources, activities },
        timeline: this.exportTimeline(goal, selection.schedule, activities),
        prompts: selectedPrompts.map(({ title, text }) => ({ title, text })),
        ...(activePrompt === -1 ? {} : { activePrompt }),
        ...(selection.guidance && library.guidance ? { guidance: library.guidance } : {}),
        milestoneIds: activities.filter(({ id }) => selection.milestoneIds.includes(id)).map(({ id }) => id),
      };
      parseSharedStudy(bundle);
      return bundle;
    });
  }

  /** A retry of a designated practice or review message keeps its original instructions after goal deletion. */
  turnContext(lessonId: string, messageId: string): StudyTurn | undefined {
    const research = this.db.get("SELECT * FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL AND research_message_id = ?", lessonId, messageId);
    if (research) {
      const goal = goalFromRow(research);
      if (!goal.archivedAt && !goal.proposal) {
        return { kind: "research", target: goal.target, libraryConcepts: this.concepts.studyCandidates() };
      }
    }
    const review = this.db.get(
      `SELECT r.goal_id, r.skill_id, r.step, t.exercise FROM study_review_turns t
         JOIN study_reviews r USING (lesson_id) WHERE t.lesson_id = ? AND t.message_id = ?`, lessonId, messageId,
    );
    if (review) {
      const goal = this.goal(String(review.goal_id), true);
      const activity = goal.proposal!.activities.find(({ skillId }) => skillId === review.skill_id)!;
      const exercise = Number(review.exercise);
      return { kind: "review", target: goal.target, activity, step: Number(review.step), exercise,
        priorPrompts: reviewPrompts(this.db, goal.id, activity.skillId, lessonId, exercise, 12).map((prompt) => prompt.slice(0, 1600)) };
    }
    const session = this.db.get(
      "SELECT goal_id, activity_id FROM study_sessions WHERE lesson_id = ? AND first_message_id = ?", lessonId, messageId,
    );
    if (!session) return;
    const goal = this.goal(String(session.goal_id), true);
    if (session.activity_id === DIAGNOSTIC) return { kind: "diagnostic", target: goal.target, activities: goal.proposal!.activities };
    const activity = goal.proposal!.activities.find(({ id }) => id === session.activity_id)!;
    return { kind: "practice", target: goal.target, activity };
  }

  validateReviewQuestion(lessonId: string, messageId: string, question: OpenQuestionCommand): void {
    const review = this.db.get(
      `SELECT r.skill_id, t.exercise, r.goal_id FROM study_review_turns t
       JOIN study_reviews r USING (lesson_id) WHERE t.lesson_id = ? AND t.message_id = ?`, lessonId, messageId,
    );
    if (!review) return;
    if (question.skill?.id !== review.skill_id) {
      throw new CommandRejected("review_question", "Use the review's exact skill ID.", 400);
    }
    const previous = this.db.get(
      `SELECT q.id FROM questions q JOIN turns t ON t.id = q.turn_id WHERE t.learner_message_id = ? LIMIT 1`, messageId,
    );
    const existing = this.db.get("SELECT 1 FROM questions WHERE id = ?", question.questionId);
    if ((previous && previous.id !== question.questionId) || (existing && !previous)) {
      throw new CommandRejected("review_question", "Use one new question ID for this review exercise.", 400);
    }
    const normalize = (prompt: string) => prompt.trim().replace(/\s+/g, " ").toLowerCase();
    const prompts = reviewPrompts(this.db, String(review.goal_id), String(review.skill_id), lessonId, Number(review.exercise));
    if (prompts.some((prompt) => normalize(prompt) === normalize(question.prompt))) {
      throw new CommandRejected("review_question", "Write a fresh problem on this skill.", 400);
    }
  }

  /** Called inside the classroom tool's write transaction and savepoint. */
  proposeIn(lessonId: string, messageId: string, args: unknown, commandId: string): { proposal: StudyProposal; event: LessonEvent } {
    const goal = this.goal(lessonId);
    this.requireOpen(goal);
    if (goal.messageId !== messageId || goal.proposal) {
      throw new CommandRejected("study_not_ready", "Use this tool on the goal's current research turn.", 409);
    }
    const proposal = parseStudyProposal(args);
    const citedConcepts = proposal.activities.flatMap(({ conceptId }) => conceptId === undefined ? [] : [conceptId]);
    if (citedConcepts.length) {
      const knownConcepts = new Set(this.concepts.studyCandidates().map(({ id }) => id));
      if (citedConcepts.some((id) => !knownConcepts.has(id))) {
        throw new InvalidPayload("Use an existing library concept ID or omit conceptId for a gap.");
      }
    }
    const dates = this.fit(goal.id, goal.target, proposal.activities, false);
    this.db.run("UPDATE study_goals SET proposal_json = ?, dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
      JSON.stringify(proposal), JSON.stringify(dates), goal.id);
    return { proposal, event: this.changed(goal.id, commandId, goal.revision + 1, "proposed") };
  }

  private changeGoal(lessonId: string): Goal | undefined {
    const row = this.db.get(
      `SELECT * FROM study_goals WHERE deleted_at IS NULL AND archived_at IS NULL
       AND proposal_json IS NOT NULL AND COALESCE(shared_schedule, '') <> 'fixed'
       AND lesson_id = COALESCE((SELECT goal_id FROM study_sessions WHERE lesson_id = ?),
         (SELECT goal_id FROM study_reviews WHERE lesson_id = ?), ?)`, lessonId, lessonId, lessonId,
    );
    return row && goalFromRow(row);
  }

  changeContext(lessonId: string): StudyChangeContext | undefined {
    const goal = this.changeGoal(lessonId);
    if (!goal) return;
    const activities = this.planIn(goal).items.filter(canEditDuration).map(({ id, title, minutes, date }) => ({ id, title, minutes, date }));
    if (activities.length) return { goalTitle: goal.title, revision: goal.revision, activities };
  }

  /** Called within the classroom tool transaction. Only the preview event is committed. */
  suggestChangeIn(lessonId: string, messageId: string, args: unknown, commandId: string) {
    const { id, minutes, revision } = parseStudyChangeSuggestion(args);
    const goal = this.changeGoal(lessonId);
    if (!goal || this.turnContext(lessonId, messageId)) {
      throw new CommandRejected("study_not_ready", "Suggest a change during a conversation connected to an active study plan.", 409);
    }
    if (goal.revision !== revision) {
      throw new CommandRejected("stale_revision", "The plan changed. Ask the learner to review the current plan.", 409);
    }
    const existing = this.db.get(
      `SELECT 1 FROM events WHERE lesson_id = ? AND type = 'study.change_proposal'
       AND json_extract(result_json, '$.messageId') = ?`, lessonId, messageId,
    );
    if (existing) throw new CommandRejected("study_change_exists", "This exchange already has a plan change proposal.", 409);
    const plan = this.planIn(goal);
    const item = plan.items.find((entry) => entry.id === id);
    if (!canEditDuration(item)) {
      throw new CommandRejected("study_activity_unavailable", "Only unstarted activities on this plan can change duration.", 409);
    }
    if (item.minutes === minutes) {
      throw new CommandRejected("bad_request", "Suggest a different duration.", 400);
    }
    const { schedule } = this.projectDuration(goal, plan, { id, minutes });
    const proposal: StudyChangeProposal = {
      id: commandId, messageId, goalId: goal.id, goalTitle: goal.title, revision, activityId: id,
      fromMinutes: item.minutes, toMinutes: minutes, schedule, status: "pending",
    };
    return { proposal, event: this.store.appendEvent(lessonId, "study.change_proposal", commandId, { ...proposal }) };
  }

  decideChange(lessonId: string, command: StudyChangeDecision): Outcome {
    const digest = payloadHash(lessonId, { ...command });
    return this.db.write(() => {
      const previous = this.store.existingReceipt(command.commandId, digest);
      if (previous) return { receipt: previous, events: [], fresh: false };
      const row = this.db.get(
        `SELECT result_json FROM events WHERE lesson_id = ? AND type = 'study.change_proposal'
         AND json_extract(result_json, '$.id') = ? ORDER BY sequence DESC LIMIT 1`, lessonId, command.proposalId,
      );
      if (!row) throw new CommandRejected("not_found", "Plan change proposal not found in this lesson.", 404);
      const proposal: StudyChangeProposal = JSON.parse(String(row.result_json));
      const events: LessonEvent[] = [];
      if (proposal.status === "pending") {
        if (!this.db.get("SELECT 1 FROM turns WHERE learner_message_id = ? AND status = 'completed'", proposal.messageId)) {
          throw new CommandRejected("study_not_ready", "Wait for the tutor reply to finish.", 409);
        }
        proposal.status = command.decision === "dismiss" ? "dismissed" : "stale";
        if (command.decision === "accept") {
          const goal = this.changeGoal(lessonId);
          if (goal?.id === proposal.goalId && goal.revision === proposal.revision) {
            const plan = this.planIn(goal);
            const item = plan.items.find(({ id }) => id === proposal.activityId);
            if (canEditDuration(item)) {
              const { applied } = this.projectDuration(goal, plan, { id: item.id, minutes: proposal.toMinutes }, proposal.schedule);
              if (applied) {
                proposal.status = "applied";
                events.push(this.changed(goal.id, command.commandId, goal.revision + 1, "edited"));
              }
            }
          }
        }
        events.push(this.store.appendEvent(lessonId, "study.change_proposal", command.commandId, { ...proposal }));
      }
      const receipt = {
        commandId: command.commandId, lessonId, sequence: Number(this.store.lessonRow(lessonId).last_sequence),
        result: { status: proposal.status },
      };
      this.store.saveReceipt(command.commandId, lessonId, command.kind, digest, receipt);
      return { receipt, events, fresh: true };
    });
  }

  private projectDuration(goal: Goal, plan: StudyPlan, activity: { id: string; minutes: number }, expected?: StudyChangeProposal["schedule"]) {
    // The scheduler can write shared objective links. Roll back the preview and any stale acceptance.
    this.db.conn.exec("SAVEPOINT study_duration_preview");
    let applied = false;
    try {
      this.editDurationIn(goal, plan, activity);
      const projected = this.planIn(this.goal(goal.id));
      const dates = new Map(projected.items.map((item) => [item.id, (item.sharedWith ?? item).date]));
      const schedule = plan.items.flatMap((item) => {
        const from = (item.sharedWith ?? item).date;
        const to = dates.get(item.id) ?? null;
        return item.id === activity.id || from !== to ? [{ activityId: item.id, title: item.title, from, to }] : [];
      });
      applied = !!expected && JSON.stringify(schedule) === JSON.stringify(expected);
      return { schedule, applied };
    } finally {
      if (!applied) this.db.conn.exec("ROLLBACK TO study_duration_preview");
      this.db.conn.exec("RELEASE study_duration_preview");
    }
  }

  private editDurationIn(goal: Goal, plan: StudyPlan, { id, minutes }: { id: string; minutes: number }): void {
    const item = plan.items.find((entry) => entry.id === id);
    if (!goal.proposal || !canEditDuration(item)) {
      throw new CommandRejected("study_activity_unavailable", "Only unstarted activities on this plan can change duration.", 409);
    }
    const proposal = { ...goal.proposal, activities: goal.proposal.activities.map((activity) => activity.id === id ? { ...activity, minutes } : activity) };
    const dates = {
      ...goal.dates,
      ...this.fit(goal.id, goal.target, proposal.activities, goal.sharedSchedule === "flexible", plan.items, !goal.milestoneIds, true),
    };
    this.db.run("UPDATE study_goals SET proposal_json = ?, dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
      JSON.stringify({ ...proposal, milestoneIds: goal.milestoneIds }), JSON.stringify(dates), goal.id);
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
      let diagnosticFinishedAt: string | undefined;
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
        const lessonId = this.createLesson(`Plan · ${target.title}`, events);
        const bundle = share.version === 2;
        // A focus bundle starts fresh even if it is imported into its author’s library.
        const dates = share.timeline.kind === "fixed" ? share.timeline.dates : this.fit(lessonId, target, share.proposal.activities, true, [], !bundle);
        const proposal = bundle ? { ...share.proposal, milestoneIds: share.milestoneIds } : share.proposal;
        this.db.run(
          "INSERT INTO study_goals (lesson_id, target_json, proposal_json, dates_json, shared_schedule) VALUES (?, ?, ?, ?, ?)",
          lessonId, JSON.stringify(target), JSON.stringify(proposal), JSON.stringify(dates), share.timeline.kind,
        );
        this.settings.importGuidanceIn(lessonId, share);
        goal = this.goal(lessonId);
        change = "created";
      } else {
        goal = this.goal(command.goalId);
        this.requireOpen(goal);
        if ("expectedRevision" in command && command.expectedRevision !== undefined && goal.revision !== command.expectedRevision) {
          throw new CommandRejected("stale_revision", "The plan changed. Refresh it before trying again.", 409);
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
          const plan = this.planIn(goal);
          if ("activity" in command) {
            this.editDurationIn(goal, plan, command.activity);
          } else {
            checkDeadline(command.timing);
            const target = { ...goal.target, ...command.timing };
            const dates = {
              ...goal.dates,
              ...this.fit(goal.id, target, goal.proposal?.activities ?? [], goal.sharedSchedule === "flexible", plan.items, !goal.milestoneIds),
            };
            this.db.run("UPDATE study_goals SET target_json = ?, dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
              JSON.stringify(target), JSON.stringify(dates), goal.id);
          }
          change = "edited";
        } else if (command.kind === "study.reschedule") {
          const slot = this.revisedSlot(goal, command.activityId);
          if (!slot || slot.suggestedDate !== command.date) {
            throw new CommandRejected("study_slot_unavailable", "That slot is no longer available. Review the current plan.", 409);
          }
          const dates = { ...goal.dates, [slot.activityId]: command.date };
          this.db.run("UPDATE study_goals SET dates_json = ?, revision = revision + 1 WHERE lesson_id = ?",
            JSON.stringify(dates), goal.id);
          change = "rescheduled";
        } else if (command.kind === "study.review_intervals") {
          this.db.run("UPDATE study_goals SET review_intervals_json = ?, revision = revision + 1 WHERE lesson_id = ?",
            JSON.stringify(command.intervals), goal.id);
          change = "edited";
        } else if (command.kind === "study.review") {
          const review = this.planIn(goal).reviews.find(({ activityId, step }) => activityId === command.activityId && step === command.step);
          if (!review || review.status === "upcoming" || review.status === "completed") {
            throw new CommandRejected("review_unavailable", "This review is no longer due. Refresh the study plan.", 409);
          }
          sessionLessonId = review.lessonId ?? this.createLesson(`Review · ${review.title}`, events);
          if (!review.lessonId) {
            const activity = goal.proposal!.activities.find(({ id }) => id === review.activityId)!;
            this.db.run("INSERT INTO study_reviews (goal_id, skill_id, step, lesson_id, due_date) VALUES (?, ?, ?, ?, ?)",
              goal.id, activity.skillId, review.step, sessionLessonId, review.due);
          }
          if (!review.lessonId || (command.fresh && review.needsFresh)) {
            if (review.lessonId) {
              // The learner chose a fresh problem. Keep unfinished work in
              // history and leave the new exercise as the active question.
              for (const { question, attempts, evidence } of this.questions.listIn(sessionLessonId).questions) {
                const settled = attempts.some((a) => a.questionVersion === question.version && a.result.correct) ||
                  evidence.some((e) => e.questionVersion === question.version && e.kind === "skip");
                if (!settled) {
                  const skipped = this.questions.recordIn(sessionLessonId, question.id,
                    { kind: "skip", reason: "Learner chose a fresh review problem." }, LEARNER, command.commandId, question.version);
                  events.push(skipped.event);
                }
              }
            }
            const exercise = Number(this.db.get("SELECT COUNT(*) AS count FROM study_review_turns WHERE lesson_id = ?", sessionLessonId)!.count);
            const turn = this.send(sessionLessonId, `Give me a fresh independent review problem on ${review.title}.`, events);
            this.db.run("INSERT INTO study_review_turns (lesson_id, message_id, exercise) VALUES (?, ?, ?)",
              sessionLessonId, turn.messageId, exercise);
            this.db.run("UPDATE study_goals SET revision = revision + 1 WHERE lesson_id = ?", goal.id);
            pending = turn.pending;
            change = "started";
          }
        } else if (command.kind === "study.finish_diagnostic") {
          const diagnostic = this.store.diagnosticIn(command.lessonId);
          if (diagnostic?.goalId !== goal.id) {
            throw new CommandRejected("not_found", "Diagnostic not found for this goal.", 404);
          }
          diagnosticFinishedAt = diagnostic.finishedAt ?? utcnow();
          if (!diagnostic.finishedAt) {
            events.push(this.store.appendEvent(command.lessonId, "study.diagnostic_finished", command.commandId,
              { goalId: goal.id, finishedAt: diagnosticFinishedAt }, diagnosticFinishedAt));
            this.db.run("UPDATE study_goals SET revision = revision + 1 WHERE lesson_id = ?", goal.id);
            change = "diagnostic_finished";
          }
        } else {
          let id = command.activityId ?? DIAGNOSTIC;
          let activity = goal.proposal?.activities.find((item) => item.id === command.activityId);
          if (!goal.proposal || (command.activityId && !activity)) {
            throw new CommandRejected("study_not_ready", "This study activity is unavailable.", 409);
          }
          const item = activity && this.planIn(goal).items.find((entry) => entry.id === id);
          const sharedWith = item?.sharedWith;
          const owner = sharedWith ? this.goal(sharedWith.goalId) : goal;
          if (sharedWith) {
            id = sharedWith.activityId;
            activity = owner.proposal!.activities.find((item) => item.id === id)!;
          }
          const session = this.db.get("SELECT lesson_id FROM study_sessions WHERE goal_id = ? AND activity_id = ?", owner.id, id);
          if (item?.lessonId || session) {
            sessionLessonId = item?.lessonId ?? String(session!.lesson_id);
          } else {
            sessionLessonId = this.createLesson(activity?.title ?? `Diagnostic · ${goal.title}`, events);
            const turn = this.send(sessionLessonId, activity ? `Start practice on ${activity.title}.` : "Start my diagnostic.", events);
            this.db.run("INSERT INTO study_sessions (goal_id, activity_id, lesson_id, first_message_id) VALUES (?, ?, ?, ?)",
              owner.id, id, sessionLessonId, turn.messageId);
            this.db.run("DELETE FROM study_objective_links WHERE goal_id = ? AND activity_id = ?", owner.id, id);
            this.db.run("UPDATE study_objective_links SET lesson_id = ? WHERE owner_id = ? AND owner_activity_id = ?",
              sessionLessonId, owner.id, id);
            this.db.run("UPDATE study_goals SET revision = revision + 1 WHERE lesson_id = ?", owner.id);
            pending = turn.pending;
            if (owner === goal) change = "started";
            else events.push(this.changed(owner.id, command.commandId, owner.revision + 1, "started"));
          }
        }
        if (change) goal.revision += 1;
      }

      if (change) events.push(this.changed(goal.id, command.commandId, goal.revision, change));
      const result: StudyCommandResult = { goalId: goal.id, revision: goal.revision,
        ...(sessionLessonId && { sessionLessonId }), ...(diagnosticFinishedAt && { diagnosticFinishedAt }) };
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

  private fit(goalId: string, timing: StudyTiming, activities: readonly StudyActivity[], flexible: boolean,
    existing: readonly StudyItem[] = [], reuseObjectives = true, keepMissed = false) {
    const today = studyDate(timing.timezone);
    // Persist the underlying practice calendar so completing a review releases its slot.
    const bookings = this.otherBookings(goalId);
    const previous = new Map(existing.map((item) => [item.id, item]));
    // A duration edit refits future capacity. Moving a missed session still needs acceptance.
    const retained = existing.filter((item) => item.completed || (keepMissed && item.date && item.date < today));
    const retainedIds = new Set(retained.map(({ id }) => id));
    // Keep linked sequences local so another goal's refit cannot break their order.
    const constrained = prerequisiteActivities(activities);
    const dates: Goal["dates"] = {};
    const pending = activities.filter((activity) => {
      const item = previous.get(activity.id);
      if (retainedIds.has(activity.id)) return false;
      if (!reuseObjectives || constrained.has(activity.id)) return true;
      if (item?.lessonId) {
        const shared = item.sharedWith;
        const owner = shared && bookings.find(({ goalId, activityId }) =>
          goalId === shared.goalId && activityId === shared.activityId);
        if (!owner || owner.date > timing.deadline) return true;
      } else {
        const booking = sharedBooking(activity, activities, bookings, timing.deadline);
        this.db.run("DELETE FROM study_objective_links WHERE goal_id = ? AND activity_id = ?", goalId, activity.id);
        if (!booking) return true;
        this.db.run(`INSERT INTO study_objective_links (goal_id, activity_id, owner_id, owner_activity_id, lesson_id)
          VALUES (?, ?, ?, ?, COALESCE(
            (SELECT lesson_id FROM study_sessions WHERE goal_id = ? AND activity_id = ?),
            (SELECT lesson_id FROM study_objective_links WHERE goal_id = ? AND activity_id = ?)
          ))`, goalId, activity.id, booking.goalId, booking.activityId,
          booking.goalId, booking.activityId, booking.goalId, booking.activityId);
      }
      dates[activity.id] = null;
      return false;
    });
    const fit = flexible ? fitSharedStudy : fitStudy;
    return { ...dates, ...fit(pending, today, timing.deadline, timing.availability, [...bookings, ...retained], retainedIds) };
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
