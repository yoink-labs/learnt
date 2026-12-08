import { Prose } from "../markdown/Prose.tsx";
import { useState } from "react";
import {
  formatReviewIntervals, parseReviewIntervals, REVIEW_INTERVAL_HELP, studyReviewLabel,
  type ReviewInterval, type StudyPlan, type StudyReview,
} from "@learnt/protocol";

export function StudyReviews({ plan, busy, open, save }: {
  plan: StudyPlan;
  busy: boolean;
  open: (review: StudyReview, fresh?: boolean) => void;
  save: (intervals: ReviewInterval[], revision: number) => Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ value: string; revision: number } | null>(null);
  const intervals = edit ? parseReviewIntervals(edit.value) : null;
  const readOnly = !!plan.archivedAt;
  const reviews = readOnly ? plan.reviews.filter(({ lessonId }) => lessonId) : plan.reviews;

  return <section className="study-panel study-reviews">
    <div className="study-row study-reviews__heading">
      <div>
        <h2>Spaced reviews</h2>
        <div className="meta">Review intervals · {formatReviewIntervals(plan.reviewIntervals)}</div>
      </div>
      {!readOnly && !edit && <button className="btn btn--secondary btn--small"
        onClick={() => setEdit({ value: formatReviewIntervals(plan.reviewIntervals), revision: plan.revision })}>Edit intervals</button>}
    </div>
    {edit && !readOnly && <form className="study-pad study-form" onSubmit={(event) => {
      event.preventDefault();
      if (intervals) void save(intervals, edit.revision).then((saved) => { if (saved) setEdit(null); });
    }}>
      <label>Review intervals
        <input value={edit.value} aria-describedby="review-interval-help"
          onChange={(event) => setEdit({ ...edit, value: event.target.value })} />
      </label>
      <p className="meta" id="review-interval-help">{REVIEW_INTERVAL_HELP}</p>
      {edit.revision !== plan.revision && <p role="alert">The plan changed. Reopen the editor for its current intervals.</p>}
      <div className="study-actions">
        <button className="btn btn--primary btn--small" disabled={busy || !intervals || edit.revision !== plan.revision}>Save intervals</button>
        <button type="button" className="link-btn" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
      </div>
    </form>}
    {!reviews.length && <p className="study-pad meta">A graded practice, diagnostic, or assessment answer schedules your first review.</p>}
    {reviews.map((review) => <div className="study-row" key={`${review.activityId}:${review.step}`}>
      <div>
        <div className="meta">{studyReviewLabel(review)} · <time dateTime={review.due}>{review.due}</time></div>
        <strong><Prose compact text={review.title} /></strong>
        {review.reservation && <div className="meta">{review.reservation.date
          ? <>{review.reservation.minutes} min reserved on <time dateTime={review.reservation.date}>{review.reservation.date}</time></>
          : "No review time reserved"}</div>}
        {review.needsFresh && <div className="meta">Try a fresh problem for independent evidence.</div>}
      </div>
      <div className="study-actions">
        {review.lessonId && <a className="study-link"
          href={`#/lessons/${encodeURIComponent(review.lessonId)}${review.attemptId ? `?attempt=${encodeURIComponent(review.attemptId)}` : ""}`}>
          {review.attemptId ? "View review attempt" : "Open review"}
        </a>}
        {!readOnly && ((!review.lessonId && (review.status === "due" || review.status === "overdue")) || review.needsFresh) &&
          <button className="btn btn--secondary btn--small" disabled={busy} onClick={() => open(review, review.needsFresh)}>
            {review.needsFresh ? "Try a fresh problem" : "Start review"}
          </button>}
      </div>
    </div>)}
  </section>;
}
