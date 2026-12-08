import type { StudyReview, StudyTiming } from "@learnt/protocol";

const DAY_MS = 86_400_000;
const REVIEW_MINUTES = 10;

function calendarDay(date: string): number {
  return Date.parse(date + "T00:00:00Z") / DAY_MS;
}

function weekday(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

export function nextStudyDay(date: string): string {
  return new Date((calendarDay(date) + 1) * DAY_MS).toISOString().slice(0, 10);
}

export type StudyBooking = { date: string | null; minutes: number };
type Activity = { id: string; minutes: number; prerequisiteIds?: readonly string[] };

type CalendarGoal = StudyTiming & {
  id: string;
  today: string;
  fixed: boolean;
  ordered: boolean;
  practices: (Activity & { date: string | null; completed: boolean })[];
  reviews: StudyReview[];
};

/** Visit prerequisites before their dependents while following tutor priority. */
export function studyActivityOrder<T extends Activity>(activities: readonly T[]): T[] {
  const byId = new Map(activities.map((item) => [item.id, item]));
  const visited = new Set<string>();
  const ordered: T[] = [];
  function visit(item: T) {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    for (const id of item.prerequisiteIds ?? []) {
      const prerequisite = byId.get(id);
      if (prerequisite) visit(prerequisite);
    }
    ordered.push(item);
  }
  activities.forEach(visit);
  return ordered;
}

/** Dates have day precision, so pending prerequisites must use an earlier day. */
export function prerequisiteStart(
  activity: Activity, first: string, dates: ReadonlyMap<string, string | null>, completed?: ReadonlySet<string>,
): string | null {
  let start = first;
  for (const id of activity.prerequisiteIds ?? []) {
    if (completed?.has(id)) continue;
    const date = dates.get(id);
    if (!date || date === "9999-12-31") return null;
    if (date >= start) start = nextStudyDay(date);
  }
  return start;
}

/** A fixed share carries dates but starts with fresh learner history. */
export function fixedStudyDates(activities: readonly Activity[], dates: Readonly<Record<string, string | null>>) {
  const valid = new Map<string, string | null>();
  for (const item of studyActivityOrder(activities)) {
    const date = dates[item.id] ?? null;
    valid.set(item.id, date && prerequisiteStart(item, date, valid) === date ? date : null);
  }
  return Object.fromEntries(valid);
}

/** Project reviews and displaced practice over stored bookings, keeping their owners intact. */
export function reserveStudyReviews(goals: readonly CalendarGoal[]) {
  const reservations: StudyBooking[] = [];
  const dates = new Map(goals.map((goal) => [goal.id, new Map<string, string | null>(
    goal.practices.map(({ id, date }) => [id, date]),
  )]));
  const movable = (goal: CalendarGoal, item: CalendarGoal["practices"][number]) =>
    !goal.fixed && !item.completed && item.date !== null && item.date >= goal.today;
  const commitments = goals.flatMap((goal) => goal.practices.filter((item) => !movable(goal, item)));
  const pending = goals.flatMap((goal) => goal.reviews.filter(({ status }) => status !== "completed").map((review) => ({ goal, review })))
    .sort((a, b) => a.review.due.localeCompare(b.review.due));
  const lastDeadline = goals.reduce((latest, { deadline }) => deadline > latest ? deadline : latest, "");
  const used = bookedMinutes(commitments);
  for (const { goal, review } of pending) {
    if (goal.fixed) continue;
    const start = review.due < goal.today ? goal.today : review.due;
    if (start > lastDeadline) continue;
    const date = Math.max(...goal.availability) < REVIEW_MINUTES ? null
      : findStudySlot(REVIEW_MINUTES, calendarDay(start), calendarDay(lastDeadline), goal.availability, used);
    review.reservation = { date, minutes: REVIEW_MINUTES };
    if (date) reservations.push({ date, minutes: REVIEW_MINUTES });
  }
  if (!reservations.length) return { dates, reservations };

  const affected = new Set(reservations.map(({ date }) => date));
  for (const goal of goals) {
    const goalDates = dates.get(goal.id)!;
    const completed = new Set(goal.practices.filter((item) => item.completed).map(({ id }) => id));
    let earliest = goal.today;
    for (const item of studyActivityOrder(goal.practices)) {
      if (!item.date || !movable(goal, item)) continue;
      const start = prerequisiteStart(item, goal.ordered && earliest > item.date ? earliest : item.date, goalDates, completed);
      if (!start) {
        goalDates.set(item.id, null);
        continue;
      }
      if (start === item.date && !affected.has(start)) {
        const day = calendarDay(start);
        used.set(day, (used.get(day) ?? 0) + item.minutes);
        earliest = start;
        continue;
      }
      const date = item.minutes > Math.max(...goal.availability) ? null
        : findStudySlot(item.minutes, calendarDay(start), calendarDay(goal.deadline), goal.availability, used);
      goalDates.set(item.id, date);
      if (date) {
        affected.add(date);
        earliest = date;
      }
    }
  }
  return { dates, reservations };
}

function bookedMinutes(bookings: readonly StudyBooking[]): Map<number, number> {
  const used = new Map<number, number>();
  for (const { date, minutes } of bookings) {
    if (!date) continue;
    const day = calendarDay(date);
    used.set(day, (used.get(day) ?? 0) + minutes);
  }
  return used;
}

/** A permanent move must fit both while reviews are reserved and after they are released. */
export function recoveryBookings(projected: readonly StudyBooking[], stored: readonly StudyBooking[]): StudyBooking[] {
  const used = bookedMinutes(projected);
  for (const [day, minutes] of bookedMinutes(stored)) {
    used.set(day, Math.max(minutes, used.get(day) ?? 0));
  }
  return Array.from(used, ([day, minutes]) => ({ date: new Date(day * DAY_MS).toISOString().slice(0, 10), minutes }));
}

/** Inclusive calendar-day capacity. Whole weeks need no per-day scan. */
export function studyCapacity(start: string, deadline: string, availability: readonly number[], bookings: readonly StudyBooking[] = []): number {
  const first = calendarDay(start);
  const days = Math.max(0, calendarDay(deadline) - first + 1);
  const weekly = availability.reduce((total, minutes) => total + minutes, 0);
  let total = Math.floor(days / 7) * weekly;
  for (let offset = 0; offset < days % 7; offset++) total += availability[weekday(first + offset)]!;
  for (const [day, minutes] of bookedMinutes(bookings)) {
    if (day >= first && day < first + days) total -= Math.min(minutes, availability[weekday(day)]!);
  }
  return total;
}

/**
 * Fit whole activities in tutor priority order. Each gets the earliest day
 * with room for it, so short activities can use capacity left by longer ones.
 * Date arithmetic uses UTC only as a calendar, so DST never adds or loses a day.
 */
export function fitStudy(
  activities: readonly Activity[],
  start: string,
  deadline: string,
  availability: readonly number[],
  bookings: readonly StudyBooking[] = [],
  completed?: ReadonlySet<string>,
): Record<string, string | null> {
  const last = calendarDay(deadline);
  const used = bookedMinutes(bookings);
  const largestDay = Math.max(...availability);
  const dates = new Map<string, string | null>();
  for (const activity of studyActivityOrder(activities)) {
    const first = prerequisiteStart(activity, start, dates, completed);
    dates.set(activity.id, first && activity.minutes <= largestDay
      ? findStudySlot(activity.minutes, calendarDay(first), last, availability, used) : null);
  }
  return Object.fromEntries(dates);
}

function findStudySlot(minutes: number, first: number, last: number, availability: readonly number[], used: Map<number, number>): string | null {
  for (let day = first; day <= last; day++) {
    const committed = used.get(day) ?? 0;
    if (committed + minutes > availability[weekday(day)]!) continue;
    used.set(day, committed + minutes);
    return new Date(day * DAY_MS).toISOString().slice(0, 10);
  }
  return null;
}

/** Keep activity order while working back from the recipient's deadline. */
export function fitSharedStudy(
  activities: readonly Activity[],
  start: string,
  deadline: string,
  availability: readonly number[],
  bookings: readonly StudyBooking[] = [],
  completed?: ReadonlySet<string>,
): Record<string, string | null> {
  const first = calendarDay(start);
  const last = calendarDay(deadline);
  const used = bookedMinutes(bookings);
  const dates = new Map<string, string | null>();
  // First keep the highest priority activities that can fit in order.
  const available = new Map(used);
  const largestDay = Math.max(...availability);
  let earliest = start;
  const selected = studyActivityOrder(activities).filter((activity) => {
    const from = prerequisiteStart(activity, earliest, dates, completed);
    const date = from && activity.minutes <= largestDay
      ? findStudySlot(activity.minutes, calendarDay(from), last, availability, available) : null;
    dates.set(activity.id, date);
    if (date) earliest = date;
    return date !== null;
  });
  const latestPrerequisiteDay = new Map<string, number>();
  let latest = last;
  for (const { id, minutes, prerequisiteIds } of selected.reverse()) {
    for (let day = Math.min(latest, latestPrerequisiteDay.get(id) ?? last); day >= first; day--) {
      const booked = used.get(day) ?? 0;
      if (booked + minutes > availability[weekday(day)]!) continue;
      used.set(day, booked + minutes);
      dates.set(id, new Date(day * DAY_MS).toISOString().slice(0, 10));
      for (const prerequisite of prerequisiteIds ?? []) {
        latestPrerequisiteDay.set(prerequisite, Math.min(day - 1, latestPrerequisiteDay.get(prerequisite) ?? last));
      }
      latest = day;
      break;
    }
  }
  return Object.fromEntries(dates);
}

/** Add calendar days/weeks, or clamp to the last day of the destination month. */
export function nextReviewDate(date: string, interval: import("@learnt/protocol").ReviewInterval): string {
  const result = new Date(date + "T00:00:00Z");
  if (interval.unit === "months") {
    const day = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + interval.amount);
    const last = new Date(result);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    result.setUTCDate(Math.min(day, last.getUTCDate()));
  } else {
    result.setUTCDate(result.getUTCDate() + interval.amount * (interval.unit === "weeks" ? 7 : 1));
  }
  return result.toISOString().slice(0, 10);
}
