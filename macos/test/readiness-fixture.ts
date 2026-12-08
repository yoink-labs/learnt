import { createHostApi, type AssessmentRun, type StudyItem, type StudyPlan } from '@learnt/protocol';
import type { HostConnection } from '../src/host';

const skill = { id: 'retries', label: 'Safe retries' };
const untested = { id: 'pagination', label: 'Cursor pagination' };
const assessment = { runId: 'reliability-round', index: 1 };
const timestamp = '2026-12-07T17:00:00.000Z';
const hint = { kind: 'hint', text: 'Think about duplicate side effects.' } as const;
const classroom = { lessonId: 'Retry lab / examples', attemptId: 'classroom attempt/2',
  answer: 'I used the saved result when the request was repeated.' };
const run: AssessmentRun = {
  id: assessment.runId, assessmentId: 'reliability', version: 1, title: 'API reliability round', state: 'finished',
  index: 0, revision: 4, completed: 1, skipped: 1, remaining: 0, readiness: null,
  skills: [{ skill, index: 1, status: 'independent', attemptId: 'independent' }],
  questionnaire: {
    id: 'reliability', version: 1, title: 'API reliability round', objective: 'Practice reliable API calls.',
    format: 'independent', goalId: 'api-reliability',
    items: [
      { kind: 'text', prompt: 'How do cursors resume a result list?', skill: untested, hintCount: 0, canReveal: false },
      { kind: 'text', prompt: 'How do you safely retry a timed-out request?', skill, hintCount: 1, canReveal: false },
    ],
  },
  responses: [
    { draft: null, state: 'skipped', support: [], notes: [], attempts: [] },
    { draft: null, state: 'completed', support: [hint], notes: [], attempts: [
      { id: 'independent', answer: 'Reuse the original idempotency key.', submittedAt: timestamp, revisionOf: null, support: [] },
      { id: 'later-assessment', answer: 'Check the previous result before retrying with the same key.',
        submittedAt: '2026-12-07T17:30:00.000Z', revisionOf: 'independent', support: [hint] },
    ] },
  ],
};

const retries: StudyItem = {
  id: skill.id, skillId: skill.id, title: skill.label, description: 'Choose a retry policy.', minutes: 25,
  sourceIndexes: [], date: '2026-12-07', lessonId: classroom.lessonId, completed: true,
  evidence: { status: 'independent', lessonId: null, assessment, attemptId: 'independent' },
  subsequentHelp: [
    { lessonId: classroom.lessonId, attemptId: classroom.attemptId, assistance: ['feedback', 'reveal'] },
    { lessonId: null, assessment, attemptId: 'later-assessment', assistance: ['hint'] },
  ],
};
const pagination: StudyItem = {
  id: untested.id, skillId: untested.id, title: untested.label, description: 'Resume a paginated result set.', minutes: 20,
  sourceIndexes: [], date: '2026-12-08', lessonId: null, completed: false,
  evidence: { status: 'unknown', lessonId: null, attemptId: null },
};
const plan: StudyPlan = {
  id: 'api-reliability', title: 'API reliability', description: 'Prepare for a reliability interview.',
  archivedAt: null, today: '2026-12-07', deadline: '2026-12-10', timezone: 'America/New_York',
  availability: Array(7).fill(30), revision: 8, research: 'ready', researchError: null,
  proposal: { summary: 'Prepare for safe retries and cursor pagination.', sources: [], activities: [retries, pagination] },
  items: [retries, pagination], diagnosticLessonId: null, activeStudyMs: 0, availableMinutes: 90, reviewIntervals: [], reviews: [],
};

export function readinessFixture(hostUrl: string, requests: string[] = []) {
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url) => {
    requests.push(String(url));
    if (url === `${hostUrl}/api/v1/study/${plan.id}`) return Response.json(plan);
    if (url === `${hostUrl}/api/v1/assessments/runs/${run.id}`) return Response.json(run);
    return new Response(null, { status: 404 });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  return { conn, planId: plan.id, classroom };
}
