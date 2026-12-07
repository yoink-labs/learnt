import { describe, expect, it } from "vitest";
import { studyDate } from "@learnt/protocol";
import { fitStudy, reserveStudyReviews, studyCapacity } from "../src/scheduleStudy.ts";

describe("study capacity", () => {
  it("fills available days by priority, using spare minutes for shorter work", () => {
    const availability = Object.freeze([0, 45, 20, 0, 0, 0, 0]);
    const activities = Object.freeze([
      { id: "first", minutes: 30 }, { id: "long", minutes: 46 },
      { id: "second", minutes: 20 }, { id: "short", minutes: 15 },
      { id: "overflow", minutes: 1 },
    ]);
    const args = [activities, "2026-03-08", "2026-03-10", availability] as const;
    const expected = { first: "2026-03-09", long: null, second: "2026-03-10", short: "2026-03-09", overflow: null };
    expect(fitStudy(...args)).toEqual(expected);
    expect(fitStudy(...args)).toEqual(expected);
    expect(studyCapacity(args[1], args[2], availability)).toBe(65);
  });

  it("does not split an activity across days that each have too little time", () => {
    const availability = [20, 20, 20, 20, 20, 20, 20];
    expect(studyCapacity("2026-10-29", "2026-11-04", availability)).toBe(140);
    expect(fitStudy([{ id: "one", minutes: 30 }], "2026-10-29", "2026-11-04", availability)).toEqual({ one: null });
  });

  it("subtracts bookings only from the capacity of their own day", () => {
    const availability = [0, 30, 30, 0, 0, 0, 0];
    const bookings = [{ date: "2026-03-09", minutes: 45 }, { date: "2026-03-10", minutes: 10 }];
    expect(studyCapacity("2026-03-09", "2026-03-10", availability, bookings)).toBe(20);
    expect(fitStudy([{ id: "practice", minutes: 20 }], "2026-03-09", "2026-03-10", availability, bookings))
      .toEqual({ practice: "2026-03-10" });
  });

  it("handles a same-day deadline, days off, and an elapsed deadline", () => {
    const availability = [0, 65, 30, 0, 0, 0, 0];
    const activities = [{ id: "one", minutes: 65 }];
    expect(fitStudy(activities, "2026-03-09", "2026-03-09", availability)).toEqual({ one: "2026-03-09" });
    expect(fitStudy(activities, "2026-03-09", "2026-03-09", Array(7).fill(0))).toEqual({ one: null });
    expect(fitStudy(activities, "2026-03-10", "2026-03-09", availability)).toEqual({ one: null });
    expect(studyCapacity("2026-03-10", "2026-03-09", availability)).toBe(0);
  });

  it("counts whole weeks and the trailing days across a leap day", () => {
    const availability = [0, 30, 0, 0, 60, 0, 0];
    expect(studyCapacity("2028-02-21", "2028-03-02", availability)).toBe(180);
    expect(fitStudy([{ id: "review", minutes: 40 }], "2028-02-29", "2028-03-02", availability))
      .toEqual({ review: "2028-03-02" });
  });

  it("uses the learner's local calendar date at the same instant", () => {
    const instant = new Date("2026-03-08T01:00:00Z");
    expect(studyDate("America/New_York", instant)).toBe("2026-03-07");
    expect(studyDate("Asia/Tokyo", instant)).toBe("2026-03-08");
  });

  it("keeps the due date while a review waits for an available day after fixed and completed work", () => {
    const today = "2026-01-05";
    const deadline = "2026-01-08";
    const calendar = { today, deadline, timezone: "UTC", ordered: false, availability: [0, 0, 10, 10, 10, 0, 0] };
    const due = { activityId: "a", title: "Review A", step: 0, due: today, lessonId: null,
      needsFresh: false, attemptId: null, status: "due" as const };
    const next = { ...due, activityId: "b", title: "Review B" };
    const overdue = { ...due, due: "2026-01-02", status: "overdue" as const };
    const reviews = [overdue, next];
    const projected = reserveStudyReviews([
      { ...calendar, id: "owner", fixed: false, reviews, practices: [
        { id: "completed", date: "2026-01-07", minutes: 10, completed: true },
      ] },
      { ...calendar, id: "fixed", fixed: true, reviews: [], practices: [
        { id: "booked", date: "2026-01-06", minutes: 10, completed: false },
      ] },
    ]);
    expect(projected.dates.get("fixed")?.get("booked")).toBe("2026-01-06");
    expect(projected.dates.get("owner")?.get("completed")).toBe("2026-01-07");
    expect(reviews).toMatchObject([
      { due: "2026-01-02", status: "overdue", reservation: { date: deadline, minutes: 10 } },
      { due: today, reservation: { date: null, minutes: 10 } },
    ]);
  });
});
