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

type StudyBooking = { date: string | null; minutes: number };

type CalendarGoal = StudyTiming & {
  id: string;
  today: string;
  fixed: boolean;
  ordered: boolean;
  practices: { id: string; date: string; minutes: number; completed: boolean }[];
  reviews: StudyReview[];
};

/** Project reviews and displaced practice over stored bookings, keeping their owners intact. */
export function reserveStudyReviews(goals: readonly CalendarGoal[], planningDeadline = "") {
  const reservations: StudyBooking[] = [];
  const dates = new Map(goals.map((goal) => [goal.id, new Map<string, string | null>(
    goal.practices.map(({ id, date }) => [id, date]),
  )]));
  const movable = (goal: CalendarGoal, item: CalendarGoal["practices"][number]) =>
    !goal.fixed && !item.completed && item.date >= goal.today;
  const commitments = goals.flatMap((goal) => goal.practices.filter((item) => !movable(goal, item)));
  const pending = goals.flatMap((goal) => goal.reviews.filter(({ status }) => status !== "completed").map((review) => ({ goal, review })))
    .sort((a, b) => a.review.due.localeCompare(b.review.due));
  const lastDeadline = goals.reduce((latest, { deadline }) => deadline > latest ? deadline : latest, planningDeadline);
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
    let earliest = goal.today;
    for (const item of goal.practices) {
      if (!movable(goal, item)) continue;
      const start = goal.ordered && earliest > item.date ? earliest : item.date;
      if (start === item.date && !affected.has(start)) {
        const day = calendarDay(start);
        used.set(day, (used.get(day) ?? 0) + item.minutes);
        earliest = start;
        continue;
      }
      const date = item.minutes > Math.max(...goal.availability) ? null
        : findStudySlot(item.minutes, calendarDay(start), calendarDay(goal.deadline), goal.availability, used);
      dates.get(goal.id)!.set(item.id, date);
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
  activities: readonly { id: string; minutes: number }[],
  start: string,
  deadline: string,
  availability: readonly number[],
  bookings: readonly StudyBooking[] = [],
): Record<string, string | null> {
  const first = calendarDay(start);
  const last = calendarDay(deadline);
  const used = bookedMinutes(bookings);
  const largestDay = Math.max(...availability);
  return Object.fromEntries(activities.map(({ id, minutes }) => {
    if (minutes > largestDay) return [id, null];
    return [id, findStudySlot(minutes, first, last, availability, used)];
  }));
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
  activities: readonly { id: string; minutes: number }[],
  start: string,
  deadline: string,
  availability: readonly number[],
  bookings: readonly StudyBooking[] = [],
): Record<string, string | null> {
  const first = calendarDay(start);
  const last = calendarDay(deadline);
  const used = bookedMinutes(bookings);
  const dates: Record<string, string | null> = {};
  // First keep the highest priority activities that can fit in order.
  const available = new Map(used);
  const largestDay = Math.max(...availability);
  let earliest = first;
  const selected = activities.filter(({ id, minutes }) => {
    dates[id] = null;
    if (minutes > largestDay) return false;
    for (let day = earliest; day <= last; day++) {
      const booked = available.get(day) ?? 0;
      if (booked + minutes > availability[weekday(day)]!) continue;
      available.set(day, booked + minutes);
      earliest = day;
      return true;
    }
    return false;
  });
  let latest = last;
  for (const { id, minutes } of selected.reverse()) {
    for (let day = latest; day >= first; day--) {
      const booked = used.get(day) ?? 0;
      if (booked + minutes > availability[weekday(day)]!) continue;
      used.set(day, booked + minutes);
      dates[id] = new Date(day * DAY_MS).toISOString().slice(0, 10);
      latest = day;
      break;
    }
  }
  return dates;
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
