# S16 pilot recovery verification

The first verification used [#24 at `25af32a`](https://github.com/yoink-labs/learnt/pull/24), which includes #17 and #16. The live retry ran on [`f570ddf4d57af55fe595ff001fe75c82368164a2`](https://github.com/yoink-labs/learnt/commit/f570ddf4d57af55fe595ff001fe75c82368164a2), replayed onto `main` at `d8ddbb3`. The host ran on macOS with Node 26.13.1 and the authenticated DAEX adapter on runtime 1.2.139-beta.1. [PR #32](https://github.com/yoink-labs/learnt/pull/32) holds the demo and live proof.

## Recovery and checks

| Requirement | Observed result |
| --- | --- |
| Reconnect during submission | In the demo browser, a loopback proxy let the GPS answer commit, withheld its HTTP response and closed the event stream. The browser retried the original command ID. SQLite held exactly one attempt and one submission event. The host regression covers replay and idempotent retry. |
| Abrupt closure with unsent work | In demo, closing the tab and killing the host preserved the draft, selection and hint. In the live retry, both lesson tabs closed and the host restarted. Both drafts, attempts and hints returned. The GPS ring edit and selection also returned. |
| Backup restore | A CLI backup taken while the demo host ran passed SQLite `quick_check` and opened through a separate host and browser profile. The historical attempt showed the original diagram and both graded marks. The working diagram retained the later ring revision. |
| Library recall | In demo, searching for “Satellite C” previewed the diagram and opened the matching canvas object at revision 2. |
| Project checks | On the rebased head, `npm run check` passed 603 tests, workspace typechecks, the host build and launcher smoke check, and the production web build. `make mac-typecheck` passed. |

## Live teaching

- **GPS.** Sonnet drew the rings and opened the structured questions. The learner correctly answered the two-ring question on their own and requested one hint for the later third-ring step. After restart, Haiku used the earlier answer and continued with a fresh example about the third ring. That first fresh card lacked an evidence link. After the learner corrected the interpretation of the hint, the next live exercise cited the corrected observation and original attempt. Haiku wrote out the radius in words to address the correction. [GPS adaptation and evidence](https://github.com/user-attachments/assets/aebf96b7-82a3-42cf-8d09-6ae771f97e6c)
- **Fractions.** Sonnet created a worked example and a structured question. The learner entered 12 as the common denominator without help and requested a hint on the conversion step. After restart, Haiku used the independent answer and opened a new convert-and-add question linked to the stored observation. [Fractions adaptation and handoff](https://github.com/user-attachments/assets/1d70975f-687d-44dd-8543-025671f38300)
- **Provider transition.** For both resumed turns, the startup route rejected GPT-6.2 Sol and switched to Haiku with `model_unavailable`. A separate authenticated probe confirmed the classroom tool-isolation rejection. Haiku completed the live turns and remained the tutor on the following GPS turn. This verifies startup fallback from an ineligible route and lesson continuity across the two Claude models. The initial Claude quota error remains historical evidence.

## Handoff after a committed edit

With both isolated Claude models in the authenticated classroom route, Sonnet opened a pending equivalent-fractions question. The learner saved a draft. In the next turn Sonnet committed a canvas note. After observing the committed edit, the test paused only the Claude CLI processes launched by the disposable host. The host's built-in timeout fired and routed the same turn from Sonnet 5.5 to Haiku 5.5 with reason `timeout`. The test then resumed the paused processes. No isolation checks changed, and the test used a controlled stall instead of trying to reach a provider quota.

Haiku recognized the existing note and continued the same pending question with a recorded hint. The event sequence recorded the note at 9, the handoff at 10, the hint at 11, and completion at 12. The library contained one canvas object revision, one question at version 1, zero submitted attempts, and the original learner draft. The draft stayed in the learner's question state. The tutor context exposed the pending question and committed work, and Haiku reported that it could not see the unshared draft. The simulated routing regression covers the provider quota signal. [Live timeout handoff](https://github.com/yoink-labs/learnt/pull/32#issuecomment-7424365040)

## Web accessibility

Both live subjects accepted keyboard submission. In fractions, Tab visibly focused Check my answer before Enter submitted 12. The correct answer appeared in a status region, and invalid numeric input produced an alert with guidance. In GPS, Tab selected a ring, ArrowRight moved its center by 10 units, and the accessible label reported the geometry and edit attribution. The learner marked both intersections using the keyboard and submitted once. Both marks were correct and the attempt recorded no assistance. Reduced motion stayed enabled in the reopened classroom. [Fractions keyboard focus](https://github.com/user-attachments/assets/8200141a-7dec-4b01-8281-b80b43fb7e74), [Live GPS graded answer](https://github.com/yoink-labs/learnt/pull/32#issuecomment-7424173714)

The live GPS recording failed during capture. The graded-answer screenshot and stored attempt provide the outcome. Native keyboard behavior and actual screen-reader speech remain unverified. Pilot exit remains a coordinator decision.

## Narrow web classroom

At 390 × 844 CSS pixels in the DAEX browser, a five-exchange demo lesson retained a mid-transcript reading position and an unsent follow-up when switching between Chat and Canvas. After leaving on Canvas and restarting the host, Home showed the draft in Continue. The lesson reopened on Canvas, and switching back to Chat restored the same passage and editable draft. Continue in a fresh tab also opened Chat at the saved passage with the draft intact. The screenshot and video are attached to the verification PR.

The Playwright journey checks the offset within a specific message before and after a pane switch, when reopening on Canvas in the same tab, and after restarting the host and opening a fresh tab. The fresh tab has no cached scroll position, and the test clears the browser's draft mirror before closing the original tab so both values must come from the host. Run it with `npm run test:e2e -- --grep phone-width`.
