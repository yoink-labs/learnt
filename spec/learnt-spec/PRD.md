# learnt — Product and engineering specification

learnt is a personal classroom with a persistent canvas and a tutor that builds on demonstrated understanding. A Mac hosts the learner’s library and model sessions. The first release opens in a browser on that Mac.

**Navigation** · [Screen and workflow contracts](#screen-and-workflow-contracts) · [Design reference mockups](#design-reference-mockups) · [Pilot scope](#pilot-scope) · [Canvas](#canvas-concepts-and-recall) · [Teaching](#tutoring-and-working-alongside-the-learner) · [Sharing](#lesson-sharing-and-add-ons) · [Architecture](#runtime-architecture) · [API](#command-and-event-contract) · [Story index and implementation tasks](#delivery-checklist)

## Purpose and core experience

Serve a curious, self-directed learner who might open learnt with a question today and an interview deadline tomorrow. A learner can enter any topic and continue studying indefinitely. Learners can set goals, target companies and deadlines. Within a lesson, the primary focus describes its purpose. The tutor uses the lesson type and the learner’s goal to decide which secondary focuses, if any, support it. Completing a task or assessment leaves the topic open for future exploration.

The conversation continues beside a persistent canvas. Equations, datasets, diagrams, code, writing and other working material stay available through follow-up questions. The tutor decides when a canvas update would help. Both tutor and learner can edit and navigate the workspace. On return, restore the exact working context, including the conversation position, canvas position and zoom, selected object or passage, active task, draft and cursor position. On a smaller screen, preserve the place in the material.

First minute for a curiosity-led topic: begin teaching with a short, concrete explanation. Follow what the learner wonders about next. Ask what sparked their curiosity only when it helps answer what they are asking. The learner can follow up immediately.

### Tutor prose

Render model-authored prose as Markdown in chat, canvas notes, notebook passages, questions and feedback, assessments, summaries, plans, and practice cards. Apply the same rules to streaming and restored text. Support headings, paragraphs, emphasis, nested lists, web links, quotes, inline and fenced code, and tables. The terminal presents the same structure with printable text and displays LaTeX source. Keep equations typeset alongside prose on graphical clients and preserve the literal contents of code. Display incomplete stream fragments without treating them as errors.

Store the original source. Editing, passage references, and synchronization continue to use that source, so saved lessons need no migration. Structured values such as IDs, exact quotes, short labels, and dedicated code fields retain their original contract. Treat raw HTML as text, allow only explicit HTTP or HTTPS prose links, and display image descriptions without loading remote media.

### Starting from a question

Start teaching from the learner’s question alone. If a video sparks “Why does flipping a spinning wheel turn the chair?”, explain the phenomenon directly. The learner can optionally share a webpage, clip or screenshot when they want to discuss a particular claim, passage or frame. Ask for the smallest missing detail only when the question depends on it. Supported imports and link-only behavior can be decided later.

## Pilot scope

| Ship in the pilot | First expansion | Later delivery |
|---|---|---|
| Mac service and browser UI, DAEX-backed tutoring, deterministic demo, durable lessons and resume | Goals, planning, diagnostics, assessments, detours and readiness | Native Mac packaging, paired iOS, remote web and simplified TUI |
| Conversational teaching, text and equations, editable canvas, GPS distance rings, labeled tutor edits, undo and revision history | Richer questionnaires, writing and coding Watch along, lesson-scoped guidance and prompt library | Subject add-ons, downloadable lesson packs and catalog |
| Evidence-linked adaptation, plain-language corrections, select a card, Revisit and Practice, basic library search | Concept map, backlinks across lessons, richer retrieval and scheduled practice | Offline practice downloads and sync, relay, sharing and imports |

The GPS lesson is a repeatable acceptance fixture. A learner must also be able to open an unrelated topic and get a real response and a useful text or equation canvas. If a specialized visual is unavailable, teach with the supported objects. The core should be usable with a single configured provider.

**Pilot acceptance.** In session one, the learner solves part of a problem independently and uses a hint on a later step. After restarting the browser and Mac service, Continue restores the exact work. The tutor uses what the learner already demonstrated and offers a fresh example targeting the unresolved step. Inspect the underlying evidence and repeat the walkthrough in another subject.

## Personal learning library

On a fresh app launch, show “What are you curious about?”, a Continue preview for the most recent lesson if one exists, and any work due for the current goal. Continue restores the saved lesson. Returning to an already-open app preserves its current view.

Provide a Search library entry point on the home screen for browsing lessons, diagrams and cards. Accept remembered descriptions and show matching items with a preview and lesson context. Selecting a result opens its location.

The learner owns one library across goals. Multiple plans can reference the same lesson and draw on its recorded attempts. A goal can add a fresh exercise with its own canvas and attempts. Archiving the goal preserves the original lesson, the new exercise and their concept links.

When a new question overlaps a previous lesson, answer immediately at a depth informed by the learner’s earlier attempts. Offer a link to the relevant material and an explicit Resume lesson action. Keep the current conversation and canvas in place until the learner chooses to navigate.

## Canvas, concepts and recall

Learners can type directly on blank canvas space, attach text labels to objects, and draw freehand annotations over a diagram. Attached labels follow their objects when moved; free-standing notes stay where the learner placed them. Initial tools are Select, Text, Pen and Arrow, with Undo available throughout.

Provide a scrubbable visual history of canvas changes, including learner markup. Each meaningful edit records its author. Give tutor edits a distinct visual treatment and an accessible author indicator so color is optional for recognition. Scrubbing previews an earlier state while preserving the live canvas. Group a gesture or a completed text edit into one history step.

The web classroom has a resizable chat and canvas split. When the tutor creates a visual, it can adjust the split to make the visual readable. The learner can resize either pane immediately. Keep their adjustment while they work with that visual and restore the latest split when they resume the lesson.

For the first web release, support lightweight annotations on tutor-made diagrams and one directly manipulable diagram type. Use the GPS distance-rings lesson as the first test. The learner can move a center, observe how the intersections change, and mark candidate positions. Draft manipulations remain experiments. **Check my answer** records the selected positions and the diagram revision together. Watch along may use exploration to ask a question. Undo and resume preserve the working diagram. Additional interactive diagram types can follow once this lesson works end to end.

- Put information on the canvas when it will help the learner interpret the material on a return visit. If the learner asks what a ring's radius means, label the ring with the distance it represents. The follow-up question can stay in chat while the label stays with the diagram.
- Let the learner select any reply and say **Keep this on the canvas**. Preserve the original exchange so they can return to the context in which it came up.
- Support an infinite canvas the learner can pan and the tutor can navigate. Offer an editable notebook alongside the canvas.
- Give explored ideas links and backlinks to specific passages, equations, diagrams and canvases. Keep those references useful as the canvas changes.
- Offer a lesson-level view and a global map that can show concepts alone. Frequently referenced ideas appear larger. One clock-drift node can lead to the GPS derivation and a distributed-systems diagram. Selecting an idea reveals the lessons and artifacts where the learner encountered it.
- Let the tutor surface a past idea during a discussion when it genuinely helps. A cheaper background model may identify connections grounded in the learner’s actual material. Either path can leave ideas unconnected.
- Opening a reference takes the learner to the referenced material. Resuming a lesson takes them to their last working position.

### Reading and writing math

Math is a first-class content type in chat, on the canvas, in the notebook and in question cards. Store every expression as LaTeX source with a display flag (inline or block). One stored format lets the tutor read exactly what the learner wrote, lets search index it, and renders the same on every client.

**Rendering.** Typeset inline and block math wherever text appears, including while the tutor's reply is still streaming. An expression that fails to parse shows its source in monospace with an error marker and never breaks the surrounding message. Provide a text alternative for screen readers and a **Copy LaTeX** action. Block equations that are wider than the pane scroll horizontally.

**Entering math, serviceable first release.** Three ways in, all producing the same stored LaTeX:

1. *Type it inline.* In the composer, a canvas text object or a notebook passage, text between `$…$` becomes inline math and `$$…$$` becomes a block, with a live preview as the learner types. Plain-text habits such as `x^2`, `a/b`, `sqrt(x)` and `<=` are accepted in an answer field and normalized.
2. *Use the equation editor.* An **Equation** button and a keyboard shortcut open a structured editor where fractions, exponents, roots, sums, integrals, matrices and Greek letters are built visually, with a symbol palette for anything the learner cannot type. The learner never has to know LaTeX. Clicking an existing equation reopens it in the same editor.
3. *Photograph it.* Handwritten work goes through **Transcribe** as described below.

Multi-line work is a first-class case: a derivation is an ordered list of lines, each addressable, so the tutor can point to line 3 and the learner can insert or fix a single step. Aligning on the equals sign is automatic.

**On a phone and other remote clients.** The equation editor shows an on-screen math keyboard with the common structures and symbols, because a phone keyboard cannot type them comfortably. The `$…$` shorthand and the camera work too. A remote client renders and edits math locally and sends LaTeX to the host, so entry does not depend on connection speed. The terminal client shows and accepts LaTeX source.

**Answers.** A question that expects a mathematical answer offers the equation editor in the answer field. Keep exactly what the learner submitted. Judging whether two expressions are equivalent is the tutor's job in the first release; it must not mark an answer wrong for a difference in form such as `1/2` versus `0.5` unless the question asks for a specific form.

See the [equation editor mockup](mockups/equation-editor.html) for the editor, derivation lines, composer preview and phone math keyboard.

**Implementation default.** Use KaTeX for rendering and MathLive for the equation editor and on-screen math keyboard on web, in the embedded canvas on the Mac, and in a web view on iOS. Confirm both work in the React Native macOS web view and on a phone browser before building further on them. Symbolic checking with a computer algebra system, handwriting recognition from pen strokes, and chemistry or other notations are later additions.

### Images and handwritten work

Attaching a picture works the way it does in any chat app. The composer on every client has one attach button that offers Take photo, Photo library and Choose file; paste and drag-and-drop also work where the platform supports them. On a phone the button opens the system camera or photo picker. On the Mac, Take photo uses the built-in camera or an iPhone through Continuity Camera. The same button on the canvas toolbar drops the picture straight onto the canvas. Accept PNG, JPEG, HEIC and PDF; for a PDF with several pages, show page thumbnails and let the learner pick which pages to add.

A phone is a client of the lesson like any other, so a photo attached there is a normal message in that lesson's chat. There is no separate send-to-Mac step: the upload goes to the host, and the Mac and any other open client show it as soon as it is saved. If the host is unreachable, the photo waits in the composer with the draft and sends on reconnect, once.

**The tutor decides what to do with it.** An attached picture arrives in chat with whatever the learner typed. The tutor looks at it and chooses the useful next step: answer in chat, place it on the canvas, transcribe handwritten work, label a diagram, or ask what the learner wants. The learner can direct it in words ("put this on the canvas", "just read it, don't transcribe") and can move a picture between chat and canvas themselves with **Keep on canvas**.

An image placed on the canvas is an object with a stable ID like any other, so it can be labeled, annotated, placed in the notebook, selected with **Ask about this** and saved into a card. The original file is kept unmodified.

**Transcribing handwritten math.** When a photo shows written work, the tutor can transcribe it on its own judgment, and the learner can ask for it or use **Transcribe** on the image. The tutor converts the handwriting into typeset equations and text, placed beside the photo as editable objects linked to it. Show the photo and the transcription together so the learner can check them, and mark any symbol or line the model was unsure of. The learner corrects the transcription directly; the tutor reasons from the corrected version and can still look at the photo. Transcription keeps the learner's steps as written, including mistakes, because the work is evidence of what they did. The tutor can then point to a specific line, and a submitted photo counts as an attempt tied to the question it answers.

**Lesson assets.** Every lesson has an **Assets** list showing each file that belongs to it: photos, imported pages, tutor-generated images and attached sources. Each entry shows a thumbnail, when and from which device it was added, its size, whether it is in chat or on the canvas, and everything that references it (messages, canvas objects, notebook pages, cards and attempts). From the list the learner can open the asset where it is used, rename or caption it, place it on the canvas, download the original or delete it. Deleting an asset that an attempt or card depends on warns first and names what would be affected. The library-wide view in Settings lists assets across lessons by size and flags any that nothing references. An asset record stores its content hash, type, dimensions, source device, lesson and reference count; one file used in two lessons is stored once.

See the mockups of [a photographed page beside its transcription](mockups/classroom-image.html), [the attach menu and PDF page picker](mockups/attach-menu.html), [the lesson Assets list](mockups/lesson-assets.html) and [the Mac capture sheet](mockups/image-import.html).

**Finding it later.** Index the transcription, any labels and the caption so library search finds a photographed page by its content. A reference to the image from another lesson opens the photo with its transcription, and the image appears among the concept's appearances when it is linked to one.

**Storage.** Store images on the Mac in the library's asset folder, named by content hash, with the database holding the record, dimensions, source and capture time. Strip location metadata on import. Generate a smaller preview for lists and remote clients and send the full image on request. Include images in backups. Removing an image from a canvas keeps the file while any attempt, card or notebook page still references it. Show storage used in Settings. Cloud storage for images is a later addition; keep the asset reference independent of where the bytes live so the store can move without changing links.

### Editable lesson notebook

The tutor may compose and update pages on its own as a lesson develops. Group useful diagrams with their explanations. Background edits preserve the learner’s current view, selection and draft. Attribute these edits to the tutor and let the learner revise, rearrange or undo them.

The learner and tutor can create, title and reorder pages, write explanations and place equations or diagrams among the text. Each page has a stable ID and an ordered list of placements. Placing a canvas diagram on a page keeps its object ID. Editing its label updates both views. Moving the diagram on the canvas leaves its place on the page intact. Removing a placement keeps the diagram available in the library.

Keep the chat and active question when switching between Canvas and Notebook. Restore the last page and reading position in Notebook, and the last viewport in Canvas. Record tutor edits with the same attribution and undo behavior in both views. A live backlink follows the object after a page reorder; Revisit opens the revision captured with the attempt.

#### Finding a page and checking what the tutor wrote

Give each lesson a page outline ordered by the learner or tutor. Show page titles, offer keyboard navigation, and include page text and diagram captions in library search. A search result previews the matching passage; opening it focuses that passage in the notebook. Back restores the search and its position. Renaming or moving a page preserves links to it.

When the tutor records a derivation or conclusion, attach a **From this exchange** link to the turn and object revision it used. A learner reading “the two ranges intersect twice” can open the original drawing even after the live rings have moved. If the learner corrects the explanation, let them change the passage and retain the tutor’s wording in revision history. Editing an explanation updates the notebook. A change to the tutor’s judgment about the learner follows the evidence-correction workflow.

Treat one background composition as one edit in history. Offer **Review edit** with a preview of inserted passages and placements. Retrying the same composition after a disconnect must yield one edit. When the learner is writing in the same passage, preserve their draft and offer the tutor’s suggestion for review. An edit to another passage can appear immediately. If the learner undoes an automatic page, suppress recreation from the same exchange unless requested. Keep automatic composition quiet while the learner is reading or typing.

## Tutoring and working alongside the learner

- Support Socratic discovery, assessment, and task-based practice. Learner and tutor can change strategy. The tutor can ask occasional questions during discovery and update topic-specific pacing, guidance and questioning as it learns from responses.
- Learn pace by topic. Move forward when the learner demonstrates understanding. When a mistake recurs, revisit the relevant reasoning step. General preferences may guide a new topic until there is enough local evidence.
- A plain-language correction in chat is enough to update the tutor’s interpretation and subsequent teaching. For a practice recommendation or readiness judgment, offer an optional view of the specific observations behind it, linked to the original answers, revisions and hints. Preserve the original attempt when updating the interpretation.
- Expose editable tutor prompts. When the learner explicitly changes an instruction, the tutor can revise it directly. Keep inferred teaching notes available alongside those preferences.
- During collaborative editing, judge a correction against the current learning objective. If fixing it offers useful practice, point to the issue and leave the learner the opportunity to make the edit. For an incidental slip with an unambiguous fix, the tutor may correct it directly, briefly indicate what changed, and offer Undo without interrupting the learner.
- In Watch along, observe work in progress, navigate the interface, refer to a specific line or passage, and edit alongside the learner during coding or writing. Usually wait for a natural pause. A consequential error can warrant earlier intervention. The learner can keep going after a nudge. If subsequent work continues down the same mistaken path, the tutor can hard-pause input for a response. Preserve the draft throughout.
- Provide native cards and questionnaires, including diagram-based questions. Give the learner a dedicated section to browse questionnaires, prompts, diagrams and responses. Maintain a selective question bank. The tutor can save a card automatically when an exchange is worth revisiting. Routine questions remain in the lesson history. A saved card keeps the prompt, the diagram as it appeared when asked, the first answer and any subsequent correction together, with a link back to the exchange.
- **Revisit** opens the original exchange with its diagram, first answer and correction. **Practice** gives the learner a fresh example testing the same idea. Link each practice attempt to the card and preserve the original for comparison.

### Lesson states, questions and learner evidence

The learner may think aloud, ask for clarification, request a hint, submit an answer, revise it, skip the question, pause or continue. Preserve which action they took. Selecting a choice or marking a diagram updates a draft. Only an explicit submission creates an assessed attempt. Keep revisions alongside the original answer and the help available at each submission. An “I don’t know” response can lead to a smaller example. A skipped question stays unmeasured.

Support true/false, single choice, multiple choice, open text, multiline code and diagram selections. A questionnaire groups versioned questions, prompts, visual assets and responses under a shared objective. Keep answer keys and private tutor notes out of the online learner snapshot. In a mock or assessment, apply its stated help and reveal rules. A learner can deliberately reveal a solution or ask for help without losing the original attempt. Let learners save a useful exchange themselves as well as accept tutor-created cards.

A diagnostic samples skills and can finish early or resume later. Report untested, observed difficulty, demonstrated with help and independently demonstrated skills. Separate coverage of a lesson from evidence of understanding. Use spaced independent attempts to substantiate durable mastery. Track relevant evidence in recall, reasoning, implementation, verification, explanation or transfer. A repeated correct answer immediately after a reveal is assisted practice. When the learner chooses freeform practice, preserve the structured question and draft. Record useful observations and vocabulary from freeform work; return to the same question on exit.

**Adaptive teaching acceptance.** In a SQL lesson, the learner independently explains why a join duplicates rows and asks what “cardinality” means. Define the term and move on to a new application. Keep the correct explanation as evidence. If the learner later confuses which side of the join can multiply rows, revisit that distinction. In an unrelated chess lesson, infer pace from chess work. A general preference for concise explanations can still apply. If the learner says “I understand joins; it is counting after the join that trips me up,” show the revised interpretation at the next recommendation.

**Writing and coding acceptance.** During writing practice, attach a comment to the actual sentence and preserve its revision. A spelling correction can carry a brief Tutor marker and Undo. If the objective is strengthening an argument, highlight an unsupported claim and let the learner supply evidence. During coding practice, preserve cursor and draft when the tutor asks about a loop. After **Keep going**, a later hard pause requires fresh evidence that the issue persists. A reply explaining an intended guard clause releases the pause and informs subsequent coaching.

## Subject-specific tools and grounded feedback

In coding practice the learner writes the solution. The tutor may leave visible, attributed comments anchored to the relevant lines and revision, including questions, observations about an edge case and test ideas. Render tutor comments as annotations outside the executable source. Keep the learner in control of implementation and test edits. Running code and tests inside a lesson is a desired capability. Show the actual run result beside the code revision that produced it. Deliver this capability with subject tools in milestone 6.

Keep a playable board on the canvas and validate each move against the position. Let the learner try variations and return to the starting position. Run Stockfish on the Mac to compare candidate moves, including the learner’s choice, and make the continuation replayable. Attribute the engine recommendation to that search. Check concrete tactical claims against the board or a demonstrated line. Explain a positional principle as a teaching interpretation, with a cited book passage or annotated game when available. If the tutor cannot substantiate its explanation, acknowledge the uncertainty. Optionally start from a learner-supplied chess book, game or Lichess study. Verify the imported position before using it to assess an attempt. Deliver chess as a subject add-on.

## Lesson sharing and add-ons

Support downloadable lessons and optional subject tools distributed through an online catalog. A lesson pack supplies positions, diagrams, prompts, explanations and source credits. A capability add-on supplies reusable behavior, such as a chessboard and Stockfish analysis. A pack declares the capabilities it needs. A learner can also use an installed capability in a spontaneous discussion without installing a course. Shared materials enter the local library; attempts, tutor observations and annotations belong to the learner.

For catalog launch, validate one separately installable add-on and one independently downloadable lesson pack through a curated repository. Show the author, version and dependencies before installation, and distinguish installing executable capabilities from importing content. Launch with a curated catalog. Private content packs can also be imported from a file. Public third-party executable submissions and commercial listings are optional extensions.

### Prompt library for focuses

Let learners browse, create and edit reusable teaching prompts and attach them to a focus. For example, a Coding interviews focus could use “Act as a pair-programming interviewer,” then switch to “Debrief my attempt” for review. A prompt can also apply across focuses. Show which guidance is active and let the learner change it in chat. When a learner changes a teaching preference during a lesson with an active focus, apply it immediately and automatically carry it into future lessons for that focus. Honor an explicitly narrower request such as “just for this exercise.” Other focuses inherit an edit to the shared library prompt only when the learner asks to update it everywhere.

Support downloadable prompt collections as lightweight catalog content. A prompt can guide how the tutor uses an installed capability such as Chess. It cannot supply the board or engine itself. A bundle may list suggested activities and pack dependencies in its preview.

Learners can export reusable prompts independently, and create and export lesson plans with their timelines. Export a focus as a bundle containing selected prompts, lesson order, milestones and scheduling guidance. On import, preview the contents. Shared timelines default to flexible scheduling: work backward from the recipient’s target date using their availability. Authors can also share a fixed-date timeline for learners who want to follow the same calendar together. Personal attempts and tutor observations stay in the originating library.

## Planning, detours and readiness

- For a coding interview lesson, explaining a solution aloud or testing edge cases can be relevant secondary focuses. Chess generally belongs to a separate lesson in the same library. Let the model judge relevance in context. A shared place on the weekly calendar does not establish a teaching relationship.

- For a dated goal such as a Stripe coding interview, use the timeline and research the company’s interview practices online to draft a plan. Link evidence behind recommendations and identify what is known about the learner’s particular round.
- Offer a short diagnostic or immediate practice. Either route lets the tutor adapt the plan and keep topic-specific notes about demonstrated skills and useful help.
- Let brief asides stay inside a lesson. When curiosity develops into a new line of study, the tutor can create a linked lesson and tell the learner without breaking the conversation.
- When a tangent displaces scheduled work, gently remind the learner about the goal. Offer **Keep exploring**, **Save tangent & return**, and a way back later. Preserve both places. The displaced item stays open and pending. Learnt can suggest another slot. Accepting the suggestion moves the item. Dismissing it keeps the item pending.
- Match mock-interview behavior to the format. Pair programming allows questions, guidance and collaboration. Independent rounds can defer feedback to the debrief. A learner may request help. Capture what they demonstrated independently, when they clarified requirements appropriately, and which conclusions needed a hint.
- Show **both an overall on-track judgment and the skills still untested** for the target. Ground the judgment in observed work and available time. For example, “On track for debugging. You isolated two unfamiliar bugs independently. Timed debugging is still untested.” An untested skill represents missing evidence.

### Selecting and revisiting work

From a target description or recruiter brief, extract the required skills, match them to concepts in the library and propose new lessons for gaps. Distinguish official guidance, candidate reports and tutor inference. Show which details apply to the learner’s confirmed role or interview round. Let the learner revise the draft plan. Schedule shared objectives once across goals, respect fixed milestones and available study time, and offer a revised schedule when work will not fit. Show the practical consequence of a missed session and wait for acceptance before moving it.

On the timeline, show due reviews, upcoming lessons, milestones and unfinished work in the learner’s timezone. Use configurable review intervals with day, week and calendar-month scheduling. A review returns to an unresolved distinction or offers a fresh transfer problem. Study duration measures active time. Support manual pause, idle and focus-loss pause, and a correction to elapsed minutes. Typing or returning focus resumes an automatic pause; a manual pause requires explicit resume. Time spent supplies planning context. Readiness comes from learner evidence.

When the learner critiques the teaching, allow a focus-specific instruction or a proposed plan change. Show the scope and effect of the change. Keep a glossary of terms actually explained, with a short definition, an example and a link to the exchange. During an assessment, surface glossary entries according to the assessment’s reveal rules.

## Platforms, storage and model access

Build web and native macOS clients incrementally. Treat the iOS companion as an optional follow-on release. A simplified terminal interface is desirable for SSH use. Store learning data on-device. For the initial design, assume an always-on Mac owns the classroom and runs the provider sessions used by connected clients.

Use the ADE/DAEX SDK as the provider integration layer. Support the learner’s existing model subscriptions, model choice, configurable fallback order and automatic escalation. The picker should reflect what the host can run. Show which model handled a turn and why a switch occurred. A handoff must preserve the working canvas, active prompt or card, prior answers, relevant instructions and applied edits. The learner should be able to continue the same exchange across models. Offer direct provider sign-in when the SDK makes it straightforward.

Use the DAEX iOS app as a reference for model selection, configuration and responding to cards. Retain direct LAN and Tailscale access and design for a DAEX-style Cloudflare relay so the phone can reach the Mac from elsewhere.

## Interface and product language

Use a quiet, resizable workspace with compact navigation, readable conversation and room to manipulate the canvas. Preserve the spatial organization of the learner’s board. On selection, open a side panel containing the concept, a short preview and links to its appearances. Closing the panel restores focus to the selected object. On phones use a sheet. Support dark and light appearance, system text sizing and keyboard navigation. Use Heptabase for spatial organization, SiYuan for document focus, and Plane for compact navigation and side previews.

Use sentence case and action labels such as **Continue**, **Keep on canvas**, **Check my answer**, **Revisit** and **Practice**. The tutor asks one concrete question at a time, explains unfamiliar terms, acknowledges the sound part of an answer and targets the specific misconception. Treat clarifying questions as questions. A blank or untested skill carries an unknown status. Readiness claims link to dated, relevant evidence. Label simulated lessons **Demo**.

### Visual direction for review

Start with a white reading surface, a pale gray sidebar and near-black text. In dark appearance use charcoal surfaces with soft white text. Use system sans for conversation and controls, monospace for code, and a math face for typeset equations. Keep everyday actions neutral. Try ink blue for tutor annotations, paired with a small Tutor label and a dashed margin mark. Preserve the learner’s chosen diagram colors when either person edits an object. Evaluate the palette on a worked diagram with learner marks and a tutor correction in both appearances.

### Design reference mockups

The static mockups in [docs/mockups](mockups/index.html) are the design reference for layout, density, typography, color and component styling. Open `mockups/index.html` in a browser to move between them; [base.css](mockups/base.css) holds the color, spacing and type tokens to carry into the client. Each screenshot below shows the top of its page at desktop width.

Match the mockups for how a screen looks and is arranged. The written requirements in this document govern behavior, states and scope, and take precedence where the two differ. Lesson content, dates, model names and goal details in the mockups are sample data. The mockups show one populated state per screen; design empty, loading, interrupted and error states from the [screen and workflow contracts](#screen-and-workflow-contracts) in the same visual language.

Two layout decisions come from the mockups. Classroom and Notebook collapse the sidebar to an icon rail so the working surface gets the width; the other destinations keep the full sidebar. In dark appearance, learner diagram colors keep their hue and are lightened for legibility.

| Screen | Mockup | What it establishes | Stories |
|---|---|---|---|
| Home | [home.html](mockups/home.html) | Curiosity prompt first, then a Continue card with a live canvas thumbnail, due work for the active goal and Search library. | S05, S14, S17 |
| Classroom | [classroom.html](mockups/classroom.html) | Navigation collapses to an icon rail. Chat holds the pending question card and the Ask about this selection above the composer. Canvas carries the title chip, floating tools, Follow tutor and the history scrubber. | S04–S12 |
| Classroom, dark | [classroom-dark.html](mockups/classroom-dark.html) | Same layout on charcoal. Diagram hues keep their family and are lifted in luminance so thin strokes stay legible. | S07–S10 |
| Classroom, phone width | [classroom-mobile.html](mockups/classroom-mobile.html) | Chat and Canvas are full-width views behind a switch. The pending card is answerable in Chat; the tutor note docks under the diagram in Canvas. | S26 |
| Notebook | [notebook.html](mockups/notebook.html) | Page outline, document column with the placed diagram, a tutor edit block with Undo, Review edit and From this exchange, and a compact chat rail holding the pending question. | S34–S36 |
| Concept map | [concept-map.html](mockups/concept-map.html) | Concept-only graph with nodes sized by distinct references and labeled relations. Selecting a concept opens a side panel of appearances with Explore from here. | S21 |
| Study plan | [study-plan.html](mockups/study-plan.html) | Tangent card with Keep exploring and Save tangent & return, the on-track judgment beside remaining capacity, per-skill evidence states and upcoming sessions. | S17, S19, S20, S23 |
| Question bank | [question-bank.html](mockups/question-bank.html) | Card list with Revisit and Practice. The open card shows the frozen diagram revision, the preserved first answer and the tutor correction. | S13, S19 |
| Settings, Models | [settings-models.html](mockups/settings-models.html) | Settings keeps the full sidebar and adds a searchable section list. Each row carries a scope pill and who set it. Provider status cards, a model table with effort, role and consult toggles, a reorderable fallback list with triggers, and a recent-routes log. | S38 |
| Settings, Learning | [settings-learning.html](mockups/settings-learning.html) | Per-topic pace and tutor observations, each with its evidence link and Edit, Revert and Reset topic. Tutor-set values carry the Tutor badge and blue edge. Coaching toggles, general preferences, and goals with Open, Archive and Delete. | S39 |
| Settings, Devices and connection | [settings-devices.html](mockups/settings-devices.html) | Host Mac identity and account cards, a paired-device table with current route, latency and Revoke, and one toggle per route with status and Test connection. | S40, S41 |
| Settings, Study time and Profile | [settings-study-time.html](mockups/settings-study-time.html) | Tracking, thresholds, targets and review intervals beside totals by goal and day with a minutes correction. Profile fields and a weekly availability strip. | S39 |
| Classroom with a photographed page | [classroom-image.html](mockups/classroom-image.html) | The original photo and its editable transcription sit side by side as linked canvas objects. Lines are numbered, an uncertain symbol is flagged with Confirm and Edit, and the tutor note is pinned to one line. The composer offers Camera, File and Paste. | S42, S43 |
| Image import | [image-import.html](mockups/image-import.html) | The Mac import sheet reached from Take photo: capture source, the captured preview with Retake, Rotate and Crop, and a Transcribe option. | S42 |
| Settings, Library and data | [settings-library.html](mockups/settings-library.html) | Storage bar by category, backup status with Open backup and Back up library, the library-wide asset table with an unreferenced filter, per-device downloads, pending uploads and export. | S41 |
| Settings, Prompts | [settings-prompts.html](mockups/settings-prompts.html) | Prompt list, an editor with version history and Revert, and the effective instructions for a focus with each part labeled library prompt, focus override or tutor note. | S38 |
| Settings, Appearance and accessibility | [settings-appearance.html](mockups/settings-appearance.html) | Per-device theme, text size and reduced motion, tutor annotation color with a live preview, default split, math keyboard toggle and a shortcut table with Rebind. | S38 |
| Pairing dialog | [settings-pairing.html](mockups/settings-pairing.html) | QR code, text code, host fingerprint and expiry countdown on the Mac, beside the new device asking the learner to confirm the fingerprint. | S25, S41 |
| Host unreachable and missing dependency | [settings-unreachable.html](mockups/settings-unreachable.html) | A banner with last-seen time and Retry, lock marks on host-owned sections with controls disabled, and a second frame with one explanation and one action when no provider is signed in. | S38 |
| Lesson assets | [lesson-assets.html](mockups/lesson-assets.html) | Assets sits beside Canvas and Notebook. Each row shows source, size, placement and reference chips; the side panel lists references and warns before deleting an asset that evidence depends on. | S44 |
| Attach menu | [attach-menu.html](mockups/attach-menu.html) | One attach button in the composer opening Take photo, Photo library and Choose file, the same on phone. The photo is an ordinary chat attachment and the tutor reply states what it did with it. A third frame shows the PDF page picker. | S44 |
| Equation editor | [equation-editor.html](mockups/equation-editor.html) | A structured editor with a symbol palette, a derivation of numbered lines with one in edit, the `$…$` live preview in the composer, and the phone math keyboard under an answer field. | S43 |

**Home**

![Home mockup](mockups/screenshots/home.png)

**Classroom**

![Classroom mockup](mockups/screenshots/classroom.png)

**Classroom, dark**

![Classroom, dark mockup](mockups/screenshots/classroom-dark.png)

**Classroom, phone width**

![Classroom, phone width mockup](mockups/screenshots/classroom-mobile.png)

**Notebook**

![Notebook mockup](mockups/screenshots/notebook.png)

**Concept map**

![Concept map mockup](mockups/screenshots/concept-map.png)

**Study plan**

![Study plan mockup](mockups/screenshots/study-plan.png)

**Question bank**

![Question bank mockup](mockups/screenshots/question-bank.png)

**Settings, Models**

![Settings, Models mockup](mockups/screenshots/settings-models.png)

**Settings, Learning**

![Settings, Learning mockup](mockups/screenshots/settings-learning.png)

**Settings, Devices and connection**

![Settings, Devices and connection mockup](mockups/screenshots/settings-devices.png)

**Settings, Study time and Profile**

![Settings, Study time and Profile mockup](mockups/screenshots/settings-study-time.png)

**Classroom with a photographed page**

![Classroom with a photographed page mockup](mockups/screenshots/classroom-image.png)

**Image import**

![Image import mockup](mockups/screenshots/image-import.png)

**Settings, Library and data**

![Settings, Library and data mockup](mockups/screenshots/settings-library.png)

**Settings, Prompts**

![Settings, Prompts mockup](mockups/screenshots/settings-prompts.png)

**Settings, Appearance and accessibility**

![Settings, Appearance and accessibility mockup](mockups/screenshots/settings-appearance.png)

**Pairing dialog**

![Pairing dialog mockup](mockups/screenshots/settings-pairing.png)

**Host unreachable and missing dependency**

![Host unreachable and missing dependency mockup](mockups/screenshots/settings-unreachable.png)

**Lesson assets**

![Lesson assets mockup](mockups/screenshots/lesson-assets.png)

**Attach menu**

![Attach menu mockup](mockups/screenshots/attach-menu.png)

**Equation editor**

![Equation editor mockup](mockups/screenshots/equation-editor.png)

### Product references and interaction checks

| Surface | Behavior to implement and verify |
|---|---|
| Heptabase-style canvas and Plane-style side panel | Keep chat available while the learner opens a concept, inspects a backlink and closes it. Restore the exact zoom, selection and reading position. |
| SiYuan-style block references and Trilium-style relations | Give a diagram, equation or passage a stable address. Store a directional relation such as “builds on,” derive the backlink from the same record, and show its surrounding passage. Moving a diagram preserves the link. |
| OpenTutor-style adaptation | A wrong response can change the next exercise. The learner can inspect the observation, see the original attempt and correct the inference in ordinary language. |
| DAEX-style mobile controls | Show a searchable host model catalog with provider, favorites, recents and supported reasoning effort. Keep cascade configuration in settings. Answer a pending card from the phone and show the same result on the Mac. |

In the global concept map, select **Clock drift** to reveal the GPS equation and distributed-systems diagram where it arose. A link to the concept opens current material; **Revisit** on an attempt opens its historical revision. Require a concrete explanation grounded in both passages before adding an inferred relationship. Count distinct references for visual prominence. Each link remains inspectable even when the tutor used a cheaper background model to find it.

For scroll and navigation, preserve the learner’s reading position when a tutor reply arrives. Offer **Return to latest**. Manual pan takes control from tutor-led navigation; **Follow tutor** rejoins the current example. On a different device, restore the same active question, draft and selected object using that screen’s layout. On a device with its own saved viewport, preserve local zoom and pane preferences.

## Screen and workflow contracts

The table describes the full product. Story IDs identify the work that makes each screen usable. Home, Classroom and Search form the pilot navigation. In the expanded app, keep study tools within Library and availability or configuration controls within Settings. A link to a passage carries a return location, so a learner can inspect evidence and get back to the exact exercise.

| Destination | What the learner sees and does | Empty, interrupted or completed state | Stories |
|---|---|---|---|
| Home | Enter a question, continue the last lesson, search the library or start due work. Continue shows the lesson title and a preview of the last activity. | On first launch the question field is ready immediately. An unavailable provider offers setup or Demo. Opening a cached lesson still works. | S01–S06, S14, S17 |
| Classroom | Conversation, canvas, composer, current model and mode. Select an object to supply context. A pending question stays identifiable while the learner asks for clarification. | Stop keeps the learner’s message. Retry refers to that submission. When reading an older turn, new activity offers Return to latest. | S04–S12, S15 |
| Notebook | Navigate the page outline, compose or rearrange pages, review tutor edits and follow a passage back to its source. | An empty notebook offers a blank page. A simultaneous edit to the active passage keeps the learner’s draft visible. | S34–S36 |
| Library and concept map | Search words or a visual description, filter to lessons, diagrams or cards, and preview results in place. Select a concept to see related concepts and actual occurrences. | On no match, retain the query and offer to ask it as a new question. Archived goals still lead to their lessons through search. | S09, S14, S21 |
| Question bank | Find a card by topic, lesson or goal; inspect the prompt and attempts; choose Revisit or Practice. Group selected questions into a questionnaire with a purpose and an order. | A new questionnaire can start empty. A paused one shows completed, skipped and remaining items and opens at the pending item. | S11–S13, S19 |
| Goals and study plan | Enter a goal, deadline and availability. Review sources, proposed lessons, due reviews, coverage and untested skills. Open the evidence behind a readiness judgment. | If the work exceeds capacity, show which items do not fit and offer edits. Archiving the goal removes it from active planning and preserves its material. | S17, S19–S23 |
| Prompts and catalog | Search prompts, inspect the effective guidance for a focus, preview export contents, or install a pack and its required tools. | On an unavailable dependency, identify the affected activity and keep the saved pack preview available. | S22, S30–S33 |
| Settings | One destination with sections for Profile, Models, Learning, Study time, Devices and connection, Library and data, Prompts and Appearance. Every value the app or tutor uses is visible and editable here. | A section whose dependency is missing (no provider signed in, relay not set up, no paired device) explains what is missing and offers the setup action. | S38–S41 |
| Models, devices and downloads | Choose an available provider and effort, edit cascade order, manage paired devices, prepare an offline set and inspect pending uploads. | Show which connection or credential needs attention. Retain unsynced responses through failed reconnects. | S15, S24–S29 |

### Settings

Settings is a top-level destination on every client, reachable from the sidebar and by keyboard shortcut. It gives the learner complete control: anything the tutor inferred, the app scheduled or a device connected can be inspected, changed and reset from here. Each setting shows its scope (account, library, focus or lesson) and whether the learner or the tutor last set it. Changes save on edit, validate inline and apply to the next turn. Settings is searchable.

| Section | What the learner controls |
|---|---|
| Profile | Display name, timezone, weekly availability and study days, and the short description of themselves the tutor may use. Sign in or out of the learnt account and see which devices use it. |
| Models | Provider sign-in status on the host, enabled models, reasoning effort, the default tutor, Auto routing on or off, which models may be consulted, fallback order and its triggers, and the cheaper model used for background connections. Show recent routes with the reason for each switch. |
| Learning | Everything being studied: active and archived goals, focuses and lessons, with archive, restore and delete. Per-topic pace and the tutor's teaching notes and observations, each linked to its evidence and editable or removable. General preferences such as explanation length and how early to try an example. Default strategy, Watch along on or off, whether hard pauses are allowed, and how readily the tutor edits the learner's work. A reset per topic returns its pace and notes to unknown without deleting attempts. |
| Study time | Time tracking on or off, idle and focus-loss thresholds, manual corrections to recorded minutes, review intervals, daily or weekly targets, and reminders. View totals by goal, topic and day. |
| Devices and connection | The host Mac's identity and status. Every paired device with name, last seen, current route and revoke. Pair a new device. Enable or disable LAN, Tailscale and relay routes individually, see relay status and latency, and test a connection. Direct API continuation and its device-held credential. |
| Library and data | Library location and size, image storage used, backup and restore, per-device downloads and cache limits, pending uploads, export, and permanent deletion with a preview of what it affects. What context is sent to providers. |
| Prompts | The prompt library, the effective instructions for each focus, their history, and import or export. |
| Appearance and accessibility | Theme, text size, reduced motion, tutor annotation color, default chat and canvas split, and keyboard shortcuts. |

Settings that belong to the host (models, library, devices) are edited from any paired client and applied on the Mac; a client that cannot reach the host shows them read-only with the last known values. Appearance and download settings are per device. When the tutor changes a setting during a lesson, such as pace for a topic, the change appears here attributed to the tutor with the exchange that prompted it, and the learner can revert it.

The [design reference mockups](#design-reference-mockups) draw every section: [Models](mockups/settings-models.html), [Learning](mockups/settings-learning.html), [Devices and connection](mockups/settings-devices.html), [Study time with Profile](mockups/settings-study-time.html), [Library and data](mockups/settings-library.html), [Prompts](mockups/settings-prompts.html) and [Appearance and accessibility](mockups/settings-appearance.html), plus the [pairing dialog](mockups/settings-pairing.html) and the [host-unreachable and missing-dependency states](mockups/settings-unreachable.html). Only one of the five missing-dependency states is drawn; the others follow its pattern. The requirements for these sections and states:

| Section or state | What to build | Done when |
|---|---|---|
| Library and data | Rows for library location and total size; a storage breakdown (database, images, other assets, backups); the library-wide asset list sorted by size with an unreferenced filter; **Back up library** and **Open backup** with last backup time; per-device downloads with size and Remove; cache limit; pending uploads; export; a plain statement of what context is sent to providers; and a Delete area set apart at the bottom. | A learner can see what is using space, back up, restore into a separate library, remove a download and delete a lesson after reading what the deletion affects. |
| Prompts | A list of library prompts with search; selecting one opens its text in an editor with version history and Revert. A second view picks a focus and shows the effective instructions the tutor receives, with each part labeled by where it came from (library prompt, focus override, tutor note). Import and Export. | Editing a prompt changes the next turn in that focus; the effective view matches what was sent; a reverted version is restored exactly. |
| Appearance and accessibility | Theme (light, dark, system), text size, reduced motion, tutor annotation color with a live preview on a sample diagram, default chat and canvas split, math keyboard on or off, and a keyboard shortcut table with rebind and reset. Per device. | Each control changes the open app immediately, persists across restart on that device and does not change another device. |
| Pairing dialog | **Pair a new device** opens a dialog on the Mac with a QR code, the same code as text, the host fingerprint and a countdown to expiry. The new device shows the fingerprint and asks the learner to confirm it matches before finishing. On success the dialog shows the device name and closes; the device appears in the list. | An expired or reused code is refused with a way to generate a new one; a mismatched fingerprint stops pairing; five failed attempts pause pairing for a minute. |
| Host unreachable | A banner at the top of Settings names the last time the host was seen and offers Retry. Host-owned sections (Models, Learning, Study time, Library and data, Prompts, Devices) show last known values with controls disabled and a lock mark; device-owned sections stay editable. | Disconnecting the host disables exactly the host-owned controls, no edit is lost or silently queued, and controls re-enable on reconnect without a reload. |
| Missing dependency | A section whose dependency is absent replaces its controls with one explanation and one action: no provider signed in (Sign in on the Mac), relay not deployed (Set up relay), no paired devices (Pair a new device), no backups yet (Back up library), time tracking off (Turn on). | Each of the five states appears when its condition holds, its action leads to the fix, and the section fills in once the condition clears. |
| PDF page picker | After choosing a PDF, a grid of page thumbnails with select all, a page range field and a count of selected pages. Each selected page becomes its own asset. | A twelve-page PDF can be added in full or as pages 3 to 5, and each added page is listed under lesson assets. |

### Everyday and exceptional paths

**Starting and switching lessons.** A topic entered from Home opens a new conversation. If library search finds relevant work, the first reply can link to it. Choosing Resume explicitly switches contexts. Save the current draft before leaving. Multiple client windows may display different lessons. If both open the same lesson, share committed teaching state while retaining each window’s selection and scroll position. For a client’s first visit, restore the learner’s last active object and question, then adapt the layout to its screen.

**Asking about material.** Text questions work on their own. For a URL, document or screenshot, keep a source record containing the supplied title or URL, accessible content and the location used in the answer. Present page or passage references when available. If the app can read a video caption but the question depends on what happened visually, state what was available and invite the learner to describe the action. If a file fails to import, keep the typed question and let the discussion continue. Rich source import is an expansion feature.

**Authoring and taking a questionnaire.** Allow a learner or tutor to assemble cards from the bank or draft a new prompt. Preview the objective, format, diagram revision, expected answer or evaluation criteria and reveal policy before starting. Freeze those versions for the run. Save selection and text as drafts until submission. For single or multiple choice with a key, compute correctness on the host. For open reasoning, attach feedback and evidence to the exact submitted answer. A retry or fresh variant gets its own attempt. A partially completed run can be resumed on another connected client; submitting a card in one client closes that pending submission in the other.

**Handling competing edits.** If the learner is typing on a label while the tutor edits that same object, preserve both the draft and the host’s accepted revision. Offer to inspect the tutor edit and reapply the learner’s text. When the tutor edits a different object, render it without moving the learner’s cursor. A historical preview shows the selected author and revision. Returning to live restores the working viewport. For a history item with overlapping later changes, preview what Undo would affect before writing the reversal.

**Handling missing evidence.** Give each readiness judgment an explanation per target skill. Display the most relevant independent attempt, what help was used on subsequent work, and any required skill still untested. Use “Too little evidence” when there is no meaningful basis for a judgment. “On track” also requires that the remaining planned work fits the learner’s availability. If a plan fits but a skill has yet to be tested, show both facts. Opening a recommendation should take one action to reach the evidence. A correction in ordinary language applies immediately in the current focus and keeps an attributable record of the update.

**Offline attempt conflicts.** Include the downloaded question revision, answer and reveal order in each upload. If the live card has since been edited or archived, retain the attempt against the downloaded revision. An acknowledgment clears only its matching outbox entry. If a device is revoked with work pending, show that the work is still on that device and require fresh pairing before reconciling it. Prevent eviction of unsynced work. Test losing connectivity immediately after server commit and immediately before acknowledgment.

### Learner control and stewardship

Treat the personal library, provider context and exported pack as separate scopes. Library backup includes the SQLite snapshot and every asset reachable from it. A shareable pack starts with selected teaching material, relevant assets, prompts and source credits. Preview what the recipient receives, flag missing source assets and allow removal of individual items. Provider context is limited to material needed for the active exchange, with selected evidence from other lessons when relevant. Imported text, lesson packs and web sources are content; host permissions govern every tool action they request.

**Implementation defaults for product review.** Archive is the normal way to remove a lesson or goal from active study. Before permanent deletion, show which cards, evidence and concept references would be affected, and require explicit confirmation. Preserve shared material referenced by other lessons. Removing a device download frees its cached copy after pending attempts sync. Uninstalling a subject tool should keep the learner’s saved position, attempt and static preview readable. Reinstalling a compatible tool should restore interactivity. Test these behaviors on a disposable library before distribution.

### Back up and recover a personal library

In Mac Settings, offer **Back up library** and **Open backup**. Show the destination, completion status and whether the saved library includes the current committed edit. If a local draft is unsaved, let the learner save it before taking the snapshot. A backup contains private learning history, notebook revisions, canvas assets, attempts and scoped preferences. Mark it as personal when selecting a destination. Keep provider credentials, pairing tokens and device-specific caches in their respective credential stores or clients.

Opening a backup first validates its format, schema and asset checksums, then restores into a separate library. Show the library title, backup date and lesson count before offering to switch. A missing diagram asset or incompatible schema produces a diagnostic identifying the affected item. A failed restore leaves the active library usable. After a successful switch, reopen a historical card and verify its original diagram, then open the notebook and verify its current version. A shareable lesson pack follows its own export preview.

## Runtime architecture

| Component | Implementation responsibility |
|---|---|
| Web | TypeScript, React and Vite. Serve the built UI and versioned API from the same origin. Render SVG diagram objects in world coordinates and accessible HTML for text and math. Compute ring intersections from their parameters and support keyboard equivalents for dragging. |
| Mac host | TypeScript on Node 26 (the current LTS), a small HTTP/WebSocket server and SQLite. Keep dependencies to the minimum needed; prefer Node built-ins. A local launcher binds loopback, issues a short-lived bootstrap credential, exchanges it for an HTTP-only session cookie and opens the browser. The native Mac client gets its own single-use launch token from the launcher (in its environment, or in a 0600 file in a private 0700 per-user launch folder whose path is passed as an argument and which the app deletes before use), trades it once at `POST /api/v1/auth/native` for a bearer token that both sides hold only in memory, and sends it as `Authorization`; a request carrying that header is authenticated by it alone, never by a cookie, so only a cookie-authenticated write or WebSocket must carry the loopback Origin. The launch handoff trusts the Mac user account: another process running as the same user could read the launch file or environment and redeem the token first, which the pilot accepts because such a process can already read the library and the app's memory; the token stays single use and expires after 120 seconds. Validate Host and Origin on HTTP and WebSocket connections. A phone pairs with a single-use 8-character code (five-minute TTL, rate-limited) that it exchanges at `POST /api/v1/auth/pair` for its own revocable bearer token, stored hashed on the host and in the phone's Keychain; the phone pins the host fingerprint. The host listens on the LAN only with `--lan`, and there it accepts only device bearers without Origin; browsers stay loopback-only. Plain HTTP on the LAN is acceptable for the pilot on a trusted network or Tailscale; TLS and end-to-end identity arrive with the relay in S27/S40. The host owns validation, persistence and event sequencing. |
| Model adapter | The host embeds the DAEX SDK in-process behind a model adapter interface. There is no separate bridge process. Support catalog, readiness, thread open/send, streaming deltas, cancel, tool use and model switching. Pin a tested SDK/Node combination. A deterministic demo adapter exercises the same contract. |
| Clients | Use React Native for macOS for the desktop client. Share TypeScript protocol types, event reconciliation, selectors and diagram geometry with React web. Embed the same locally bundled web canvas in the React Native macOS window. Use native navigation, menus and window controls. Route canvas commands through the authenticated host API. Build the iOS companion in React Native as an iOS target of the same React Native app as the macOS client (`macos/` today), rather than as a separate package both apps import: react-native-macos is an out-of-tree platform meant to be added to one React Native app, at our versions it pairs `react-native` 0.83 for iOS with `react-native-macos` 0.83 for macOS in one package (the Metro config already maps imports to react-native-macos only for the macos platform), and one app keeps a single React, one dependency tree and one set of components for canvas, GPS rings, math and questions. iOS uses the shared TypeScript protocol types, reconciliation and host client directly and is checked against the same shared JSON fixtures; components that differ per platform use `.ios.tsx`/`.macos.tsx` files. A simplified terminal client presents transcript, questions and text descriptions over the same commands. |
| Classroom tools | Expose lesson-scoped tools via MCP where supported. Validate structured actions from other providers through the same handlers. Examples include reading a selection, labeling an object, opening a question and linking a teaching observation to an attempt. |

### Client implementation sequence

Build one complete browser exchange through the Mac service first. Immediately afterward, have a minimal React Native macOS window load the same lesson, send a follow-up and observe the same committed turn in both clients. Both connect to one host process. Verify that closing either client preserves the library and leaves the other usable. Use a versioned host contract and shared fixture tests for both clients.

Develop each new classroom interaction on web, then exercise its hardest native behavior before expanding the feature. For the canvas, test selecting, dragging, typing a label, keyboard focus and viewport restoration against identical object IDs and revisions on Mac. Verify trackpad pan and zoom and keyboard focus transfer back to chat in the embedded canvas. Profile a representative lesson for input lag before adding rendering complexity. Advance to full native packaging once the pilot teaching loop works. If iOS proceeds, start with one paired-device workflow: open a lesson and answer a pending card. Proceed to touch canvas editing and offline sync after that workflow passes.

## Persistent data and protocol

- **Library.** Store lessons, turns, messages and stable IDs for canvas objects. Keep an append-only revision for each accepted edit with author, turn or gesture ID, parent revision and payload. An attempt references a question version and a canvas revision. Keep deleted objects recoverable for historical references. Save viewport, selected object, pane split, transcript anchor and scoped draft per lesson and client. Default drafts recover after abrupt closure.
- **Learning evidence.** An attempt stores submitted content, assistance already seen and submission time. Revisions and fresh practice get new records. An observation links a topic and specific evidence to an interpretation and its status. A learner correction supersedes the interpretation. For the next turn, retrieve relevant evidence and the latest correction; allow “unknown” for untested skills. A card references the exchange and historical diagram. A concept link stores source, relationship, target and supporting passage; derive backlinks by querying the target.
- **Durability.** Enable SQLite foreign keys and version migrations. Serialize writes through the Mac service. Commit command receipt, domain updates and ordered event in one transaction. A unique client command ID returns its original outcome on retry. A stale object revision returns a conflict with the current revision and preserves the pending edit. Use a consistent SQLite backup plus referenced assets before migrations. Validate restore into a separate library.
- **Transport.** Expose a lesson snapshot, a command submission and an event stream under a versioned API. Snapshot includes the latest committed sequence. Subscribe from that sequence; replay later events in order and ignore already-applied sequence numbers. If replay history is unavailable, reload the snapshot. A canvas-edit command contains command ID, lesson ID, target object, expected revision and edit. Service derives author from the caller. Streamed tutor text is provisional until its turn is finalized. Cancellation or host restart marks an incomplete turn interrupted and preserves the submitted learner attempt.
- **Model context.** Send the active question, relevant conversation, selected objects/revisions, recent attempts, focus instructions and relevant observations. Serve further lesson-local reads on demand. Exclude unrelated lessons, machine paths and provider credentials from ordinary prompts. Show the configured provider before the first live turn. The relay, when added, carries the paired client connection; provider requests originate on the Mac.
- **Tool actions.** Start with read selection, create/update object, highlight, ask a structured question and record an evidence-linked observation. Validate allowed object kinds, bounds, lesson scope and revision on the host. Parse equations as data and sanitize rendered content. Store a tool-call receipt per turn/action so reconnect and handoff can reuse committed results. Keep executable code, external installs and filesystem tools outside this initial classroom capability set.

### Storage layout

| Records | Identity and integrity |
|---|---|
| Lesson, turn, message | Stable IDs, lesson ownership, author and turn status. A provider thread ID can change during handoff. |
| Object, revision, asset | Stable object ID; immutable revision with parent and author. A canvas version resolves the revisions visible at that sequence. Large assets live in files keyed by content hash. Retain any revision or asset used by an attempt. |
| Notebook page, placement, composition | Keep stable page and placement IDs, page order and object references. Record the source turn and revision for tutor-authored passages. Group changes under one command receipt and check expected revisions when updating a passage. |
| Question, attempt, observation | Version the prompt, choices and answer criteria. Preserve the initial answer, assistance and revisions. Link corrections to the superseded observation. |
| Concept, link, card | Store a relationship once with source and target. Index both ends for backlinks. A card resolves the original exchange; practice attempts get independent question IDs. |
| Goal, plan, focus, prompt | Many-to-many lesson membership. Store prerequisite and scheduling constraints, prompt versions and scoped overrides. Archiving a goal preserves lessons. |
| View state, command receipt, event | Key view state by client and lesson. Enforce a unique command ID and monotonic per-lesson event sequence. Track the last applied sequence per client. |

### Single-learner editing scope

The Mac serializes writes for one learner. Handle the practical overlap between a learner draft, a tutor response based on an older revision, and a retry from the learner’s other client. Accept independent object edits. On an outdated edit to the same object, preserve the draft, return the current revision and let the tutor reconsider or offer the change. A retried submission returns its saved receipt. Multi-user presence, collaborative cursors and character-level merging are outside scope.

### Command and event contract

Fetch a consistent snapshot with `GET /api/v1/lessons/{id}/snapshot`. Send mutations to `POST /api/v1/lessons/{id}/commands` and subscribe over `/api/v1/events` with the lesson ID and the snapshot sequence. Publish events only after commit. For example:

```json
{"commandId":"c17","kind":"object.label","objectId":"ring-a","expectedRevision":4,"text":"Distance to receiver"}
```

Success returns the command ID, committed sequence and new revision. Repeating the same ID and payload returns the original receipt. Reject ID reuse with different content. Return a conflict for a stale revision and include the latest revision so the editor can reconcile. An event carries schema version, sequence, type, lesson, command ID and result. Keep transient token deltas scoped to a turn. The committed message replaces its streaming preview. Authorize snapshot, write and subscribe independently.

### Canvas context and cache reuse

Keep the full client snapshot for opening or recovering a lesson. For tutoring, keep a baseline of the relevant objects and revisions associated with each model thread. At a meaningful pause or turn, send the selected object and relevant changes since the known baseline. Pure viewport movement updates client state locally unless the learner explicitly asks about the visible region. Support an explicit read of current objects so the model can recover missing context after compaction or handoff.

When visual appearance matters, render the relevant region. Cache that crop locally by its object revisions, region, rendering parameters and renderer version. Reuse identical bytes when needed. A local asset hash identifies the image to learnt; the model needs access to its content. Start a new baseline when switching provider contexts. Keep reusable instructions stable ahead of changing lesson data where the provider supports prompt caching.

Verify with an unchanged follow-up, a one-label edit and a provider handoff. Record outgoing object counts and image bytes separately from provider-reported token usage. The unchanged follow-up should add no duplicate image attachment, the edit should transmit the relevant revision, and the successor should correctly interpret the current selection. Treat cache-hit metrics as unknown when unavailable.

### Adaptation and model routing

At the start of a turn select the lesson objective, current exercise, learner instructions, relevant observations and referenced objects. Persist the attempt before requesting feedback. Ask the tutor for a response plus validated actions. Observations cite the attempt and identify the skill, demonstrated reasoning, assistance and unresolved issue. Distinguish a learner-reported preference from assessed performance. Apply a correction on the next turn and show the supporting exchange on request.

In Auto mode, route each request within the learner’s enabled models according to the task, available tools and current lesson state. The active tutor handles ordinary exchanges. For a difficult individual question, the router can consult a stronger eligible model using the relevant question, evidence and canvas revisions. Return its findings to the active tutor for one learner-facing reply. Attribute both models in reply details. The consultant supplies advice; the active turn owns any canvas edits.

The Mac owns the fallback order and its runtime state. Usage limits trigger fallback by default. Allow other supported provider failures as opt-in triggers. Treat repeated failure notifications for one turn as a single handoff. Skip ineligible routes and routes still waiting for a usage reset. On a qualifying failure, checkpoint committed actions and continue with the next capable model in the learner’s configured fallback order. Restore the pending question and its context. Keep the successor as the active tutor after the handoff; Auto may route future requests as needed. If no eligible model remains, preserve the draft and offer a model choice or retry. Distinguish “Consulted for this question” from “Switched after usage limit” in the UI. In Watch along, coalesce edits at gesture completion or a typing pause; suppress duplicate nudges for the same issue. Release a teaching pause when the learner responds or exits coaching. Assessment feedback follows the configured interview or assessment format.

## Remote access and offline downloads

Pair a client on the Mac using an expiring single-use challenge and a verified host identity. Store a revocable per-device credential in secure client storage. Try LAN or Tailscale directly. For relay access, the Mac maintains an outbound connection and authenticates the paired client end to end. Route changes carry the same lesson ID and event cursor. Exclude private course data from relay persistence. Revocation closes active access and prevents new sessions.

Cache recently opened lessons and referenced assets. A learner can explicitly download a tutor-selected set based on their goal and recent attempts, then add or remove questions. Each download includes immutable question versions, diagrams, keys and prepared explanations. Offline, retain first response and whether reveal occurred before the answer, afterward or never. Persist an outbox entry with a stable attempt ID until the Mac acknowledges it. Pin manual downloads until removed. Evict automatic caches under storage pressure after protecting unsynced attempts. With no provider connection, keep prepared practice available and preserve the live draft for retry. Show the next provider reset when known.

**Optional direct API continuation.** After the paired-client and outbox stories, support an internet-connected device continuing a cached lesson through a learner-configured provider API when the Mac is unreachable or its model routes are exhausted. Offer this as an explicit choice. Keep the API credential in device secure storage and exclude it from sync. Show which lesson material is available locally and disable tools that require the Mac. Save each exchange locally with a stable turn ID and its base lesson revision. On reconnect, import acknowledged turns exactly once without regenerating replies. If the Mac lesson advanced independently, retain the device exchange as a linked branch. Verify by dropping the Mac connection, completing a turn, advancing the host separately and reconnecting twice.

### Cloud services

Run learnt's cloud side on Cloudflare. It exists to identify the learner, register their devices and connect a client to the Mac. The Mac remains the single writer for the library.

| Service | Role |
|---|---|
| Worker and Durable Object relay | One Durable Object per host joins the Mac's outbound connection to an authenticated client. It forwards end-to-end encrypted frames and keeps none of them. |
| D1 database | Account, profile fields the learner chose to sync, device registry with public keys and revocation state, host presence and relay routing records. |
| Authentication | Account sign-in on each client. Pairing still verifies the host identity, so an account alone cannot read a library. |

Lessons, attempts, observations and canvas assets stay in SQLite on the Mac and are not written to D1. Keep relay and database schema migrations in the repository with a deploy script and separate development and production environments. Revoking a device in Settings updates the registry and closes its relay session. Deleting the account removes its cloud records and leaves the local library intact.

### Device, settings and recovery flows

- **Pair and revoke.** From Devices on the Mac, enable remote access and display a QR or pairing link containing a one-time code and host fingerprint. Verify the fingerprint on the client, expire unused codes, rate-limit attempts and issue a separate credential per paired device. Display connection state, route, paired device name and revocation. Credential revocation returns the device to pairing. Verify the same pinned identity across LAN, Tailscale and relay.
- **Host and provider availability.** Distinguish Mac unreachable, expired pairing, provider signed out and model limit reached. Offer the corresponding action: retry connection, pair again, sign in on the Mac or switch to an eligible model. When the phone opens a download without a connection, show available prepared material immediately. On reconnect, offer tutor feedback on pending open-ended answers with their original reveal history.
- **Preferences and daily use.** Expose effective model, reasoning effort, teaching pace, assistance preferences, theme, timing, accessibility and device settings. Show whether a setting applies to the library, focus or current lesson. Validate edits inline and retain drafts after an error. Provide keyboard and plain-text help for the web and SSH clients. Expose diagnostics for host, database and provider readiness.

## Subject tools, distribution and operations

A subject add-on declares what it puts on the canvas, which actions are available, what state learnt should save and what result an action returns. For chess, save the starting position, moves, variation and active position; expose play move, undo move and analyze position. Tag analysis with the position it evaluated so a delayed result stays attached to that position. Restore the board from the saved state when the lesson reopens. The host owns lesson history and evidence.

Use a versioned package manifest with ID, author, version, package kind, compatible host range, dependencies, content hashes and declared permissions. Preview imports and resolve dependencies before applying changes. Import data packs transactionally. Run approved executable capabilities through isolated host workers with bounded runtime and output. Code runs use an isolated temporary workspace with network access off by default. Store the exact input, test results and code revision. A failed update leaves the last usable package installed. Exports select content explicitly and omit device secrets, model credentials and learning history by default.

Index library titles, labels, captions and question text locally. Search results include a preview and stable target. Generate concept-link suggestions only with identifiable supporting passages. Compute map size from references and readiness from attempts. For planning, allocate available time around deadlines and prerequisites, reserve review opportunities and disclose untested skills or insufficient capacity. Reject circular dependencies on pack import. Keep dated research sources attached to the planned activity.

Package a launcher, the web bundle, the host and its Node runtime, and schema migrations together. Expose health and provider-readiness checks. Log request IDs and failure categories locally and redact credentials and learner content by default. Before upgrade, back up SQLite consistently with its referenced assets. Test restoration by opening a separate library and resolving a historical attempt and its diagram. Smoke-test the packaged app on a Mac without a developer toolchain.

## Interaction and recovery

The classroom opens with a useful explanation. On wide screens chat and canvas share a resizable split. On a narrow screen give each a full-width view with an explicit switch and preserve its reading position. Show **Saved**, **Saving**, **Retry** and **Interrupted** only when the underlying state supports that message. Use “Tutor” and “You” on revisions; combine accent color with text or a marker. Provide keyboard selection, numeric or keyboard movement for diagram controls, text alternatives for meaningful geometry, visible focus, reduced motion and announcements for submission and errors.

A tutor edit can request a wider canvas. Manual resizing or panning takes priority during an interaction. **Check my answer** commits an attempt against the displayed diagram. Scrubbing history is read-only; Undo writes a new revision. Where a newer edit overlaps the change being undone, offer to inspect it before overwriting. **Ask about this** attaches the chosen object and revision to a chat question. Persistent question pins remain a design option.

On an unavailable provider, preserve the draft and present available models or demo. A stop request cancels the current generation and blocks later actions from that turn. On restart, recover committed actions, then explicitly retry or resume an interrupted turn. A switch of model rehydrates lesson context and checks required capabilities before continuing. Deterministic demo runs exercise storage and UI; a real, locally authenticated provider run is required for pilot acceptance.

### Decisions reserved for product review

| Decision | Working default | What would change |
|---|---|---|
| Cloud copy of learning data | The library lives only on the Mac. Cloudflare holds account, device and relay records. | Syncing lessons and attempts to a cloud database would let a phone study with the Mac off. It adds encryption-at-rest design, conflict handling between two writers, storage cost and a privacy statement. |
| Cloud storage for images | Images live in the Mac library and reach other devices through the host. | Moving them to cloud object storage adds upload and encryption design, a quota, and deletion that reaches the cloud copy. |
| Canvas questions for later | Ask about this sends a selection into the active conversation. | A pinned-question feature would add open/resolved status and a way to find unanswered pins. |
| Specialized tools | Design the capability interface for both chess and coding. Use one reference implementation before building the second. | Which ships first determines the first installable pack and integration test. |
| Optional iOS companion | Web and React Native macOS exercise the shared protocol first. | Shipping iOS adds mobile pairing, Keychain storage, touch interaction and foreground/reconnect validation. |
| Source intake and catalog publishing | Support questions without setup, explicit source attachments and curated packs. | Automatic video ingestion, public author submissions and paid listings need separate product decisions. |

## End-to-end feature verification

Use the pilot gates for the first release. Use these additional scenarios as their corresponding milestones ship.

| Workflow | Observable result | Milestone |
|---|---|---|
| Try a new topic, interrupt, restart | A brief explanation starts the conversation. The original material and half-written follow-up survive a host restart. | 1–2 |
| Mark up a diagram and ask about it | Circle an intersection, preview the selection in chat, ask a question and pin the useful reply to the canvas. Undo a tutor edit, scrub its history and identify both authors. | 2 |
| Preserve understanding across an interruption | Trigger a model limit immediately after a canvas edit and a question. The successor understands “because that branch handles zero,” and neither the edit nor the question appears twice. | 3 |
| Turn practice into durable evidence | Save the original diagram, first answer and correction. Revisit reproduces that moment; Practice creates a new example. Correct an inference in chat and inspect the resulting evidence. | 3 |
| Plan and explore | Enter a company and date, choose Practice or Diagnostic, follow a tangent, save it, return to the original draft and accept or dismiss a reschedule. See remaining untested skills. | 4 |
| Export and reuse a focus | Export a single prompt and a plan with a timeline. Import for a new deadline and verify availability is respected; import a fixed-date plan and verify the shared dates. The recipient begins with their own history. | 4 |
| Review a tutor-made notebook | Search for an equation, open the matching passage, follow it to the source drawing and return. Undo the tutor’s composition after reconnecting. A repeated event creates no duplicate page. | 4 |
| Recover a personal library | Open a verified backup as a separate library and inspect an attempt-linked diagram. Try a backup with a missing asset and confirm the active library remains usable. | 5 |
| Study on another device | Pair on the Mac, reconnect over a different route and answer the same card once. Download tutor-selected practice, change the set, answer offline, reveal an explanation and sync once. | 5 |
| Learn a chess principle | Try a legal alternative, ask “why,” inspect the engine continuation or cited passage, branch on the board and return to the saved position. | 6 |
| Practice programming | Predict output when the exercise requires it, run the exact saved revision and tests, inspect results and discuss a failure. Cancel a long run and retain code and observations. | 6 |

**Optional design variants.** Questions pinned for later, the first intake flow for links without accompanying questions, and publication rules for a commercial marketplace can be evaluated independently. The required canvas selection, private exports, curated catalog and web pilot have defined delivery paths.

## Delivery checklist

Each checkbox is an implementation story. Read the feature section linked under its group for the full behavior. The IDs after **Requires** are direct prerequisites; “—” marks a starting task. Check a story after its observable result passes. Groups 1–3 deliver the web pilot and early native Mac checks. The iOS story is optional.

### 1. Local classroom with a real tutor

Feature details: [Runtime architecture](#runtime-architecture).

- [ ] **S01 · Connect a real tutor.** Requires —. With an authenticated Mac provider, probe the DAEX catalog and capabilities. Stream a reply, cancel another, and expose a recoverable provider error.
- [ ] **S02 · Start the local classroom.** Requires —. Launch the Mac host and serve the web UI on its authenticated loopback origin. Verify a browser can bootstrap and reopen a session.
- [ ] **S03 · Persist a lesson.** Requires S02. Create the SQLite library, migrations, command receipts and sequenced events. Reopen a lesson after host restart and retry a write with the same ID. It must occur once.
- [ ] **S04 · Chat in the browser.** Requires S01, S03. Wire the composer to the host and its SDK adapter. Replace provisional deltas with the saved message. Exercise Stop, interruption and retry using both a real turn and the demo adapter.
- [ ] **S05 · Leave and resume.** Requires S04. Show the curiosity prompt and Continue at launch. Save drafts and reading position. Restart both processes, resume, and send a follow-up that depends on the saved exchange.
- [ ] **S06 · Continue from native Mac.** Requires S05. Open the same lesson in a minimal React Native macOS window. Send a follow-up and observe one committed turn in both clients. Close one client and continue in the other.

- [ ] **Gate:** Ask a new question through the browser, receive a real tutor reply, close both processes and continue the same lesson. In a minimal React Native macOS window, open that lesson and send a follow-up visible in both clients. Replay the same flow in demo. Interrupt once and verify that retry creates only one learner message.

### 2. Persistent editable canvas (depends on 1)

Feature details: [Canvas, concepts and recall](#canvas-concepts-and-recall).

- [ ] **S07 · Edit persistent objects.** Requires S03, S06. Give every object a stable ID and revision. Render a resizable chat and canvas split; save its viewport. Reject a stale edit from a second client while preserving the draft.
- [ ] **S08 · Annotate and inspect history.** Requires S07. Support text, arrows, pen, selection, anchored labels and authored tutor edits. Move a labeled diagram, scrub its history, return to the live view, then Undo one gesture.
- [ ] **S09 · Discuss a selection.** Requires S04, S08. Attach a preview of an object and revision to Ask about this. Keep a reply on the canvas with a backlink. Follow the tutor, pan manually and return without losing the selected passage.
- [ ] **S10 · Manipulate and answer a diagram.** Requires S08. Build the GPS rings, draggable centers and candidate marks. Submit with Check my answer. Edit again and reopen the exact submitted revision. Test mouse and keyboard on web and drag, labels, focus and resume on native Mac.
- [ ] **S42 · Add a photo of written work.** Requires S08, S09. Import an image by camera, file, paste and drag into the canvas and store it in the library assets. Transcribe a handwritten derivation, correct one symbol, and ask about a specific line. Restart, find the page by searching for an equation in it, and verify the original photo, the corrected transcription and the backup all contain it.
- [ ] **S44 · Attach pictures from any client and track lesson assets.** Requires S42. Put the attach button in the composer and canvas toolbar on web, Mac and phone width, with the PDF page picker. Attach a photo from a phone-width client and see it once in the Mac lesson; attach with the host offline and confirm it sends once on reconnect. Let the tutor choose between answering, placing and transcribing, and override it in words. Open the Assets list, follow an asset to where it is used, and confirm deleting a referenced asset warns first.
- [ ] **S43 · Read and write math.** Requires S04, S08. Render inline and block math in chat, canvas and notebook, including during streaming and for a malformed expression. Enter a fraction and an integral with `$…$` and with the equation editor, edit one line of a three-line derivation, and submit a math answer. Repeat entry on a phone-width browser with the on-screen math keyboard and in the Mac app. Restart and verify the stored LaTeX, rendering and search by equation.

- [ ] **Gate:** Move a ring, annotate it, submit, and edit it again. Open the earlier attempt and verify its original geometry and marks. Restore the latest viewport after restart. Submit conflicting edits from two tabs and preserve the rejected draft.

### 3. Adaptation and library recall (depends on 1–2; pilot exit)

Feature details: [Tutoring and working alongside the learner](#tutoring-and-working-alongside-the-learner).

- [ ] **S11 · Capture attempts and assistance.** Requires S10. Keep drafts, clarification, thought, hint, reveal, submitted answer, revision and skip distinct. Verify the first answer survives a correction and a skipped skill remains unknown.
- [ ] **S12 · Adapt from inspectable evidence.** Requires S11. Retrieve topic-specific observations. Show the supporting exchange and honor a correction in chat on the next turn. Verify a fresh exercise targets the unresolved step in two different subjects.
- [ ] **S13 · Save, revisit and practice.** Requires S11. Save selected exchanges manually or through the tutor. Revisit opens the original diagram and answer. Practice issues a new question and stores its attempt independently.
- [ ] **S14 · Find remembered work.** Requires S09, S13. Index titles, captions and question text in the library. Search by a remembered description, identify the diagram from its preview and jump to its stable location.
- [ ] **S15 · Hand off between models.** Requires S04, S12. Configure eligible models, effort and fallback order. Verify an ordinary turn, a one-question consultation that keeps the active tutor, and an automatic limit-triggered handoff during a pending question. Rehydrate context, verify tool capabilities, display the reason and deduplicate committed edits.
- [ ] **S16 · Verify pilot recovery.** Requires S12, S14, S15. Exercise reconnect during submission, abrupt closure with a draft, accessible keyboard completion, and restore from backup. Run the test suite, typecheck, production build and two-session live teaching walkthrough.
- [x] **S45 · Complete the design reference.** Requires —. Draw mockups for the Settings sections Library and data, Prompts, and Appearance and accessibility; the pairing dialog; Settings with the host unreachable; one missing-dependency state; the PDF page picker; the lesson Assets list; the composer attach menu on phone and desktop; and the equation editor with its on-screen math keyboard. Add each to the design reference table and replace the phone frame in the image import mockup.
- [ ] **S38 · Control the app from Settings.** Requires S15. Add the Settings destination with search, scope labels and the Profile, Models, Appearance and Prompts sections, including the host-unreachable and missing-dependency states. Change the fallback order and the default tutor, restart, and verify the next turn uses them and the route log shows why.

- [ ] **Gate:** The learner can find the old diagram, correct a mistaken inference and see the next turn use that correction. Verify draft/selection recovery, reconnect during submit, keyboard-only completion and restoration from backup. Run the test suite, typecheck and production build alongside targeted protocol and UI regression checks.

### 4. Planning and learning workflows (depends on 3)

Feature details: [Planning, detours and readiness](#planning-detours-and-readiness).

- [ ] **S17 · Create a sourced study plan.** Requires S12. Use a goal and deadline to research a role, link sources and fit work around availability. Let the learner start with a diagnostic or immediate practice. Show what cannot fit.
- [ ] **S18 · Coach during independent work.** Requires S08, S11, S12. In writing or code, observe a natural pause, give an anchored nudge and allow Keep going. Require new evidence before a hard pause. Preserve the draft on release; attribute incidental edits and support Undo.
- [ ] **S19 · Assess and debrief.** Requires S13, S17. Support versioned questionnaires, diagram prompts and interview-specific help rules. Distinguish collaboration from hints. Show on-track status and missing evidence. Keep explained vocabulary and freeform notes with the relevant exchange.
- [ ] **S20 · Follow a detour and return.** Requires S05, S17. Offer **Explore from here** on a turn. Start the exploration at its message and canvas revision, preserve the original draft and working position, and list saved explorations inside the lesson. The tutor may suggest branching when a tangent develops. Offer **Save tangent & return**. The plan item stays pending. Move it only on acceptance of a revised slot.
- [ ] **S21 · Explore concept connections.** Requires S09, S14. Generate an evidence-backed link between two passages, expose backlinks and concept-only global view. Node size follows references. Verify a new edge leaves the hand-arranged canvas in place.
- [ ] **S34 · Compose an editable notebook.** Requires S08, S09. While the learner types in chat with the canvas open, have the tutor compose a notebook page. Verify the learner keeps their view, cursor and draft, then open the page and undo the attributed tutor edit. Create and reorder pages using keyboard controls, place a canvas diagram beside a written explanation and edit its label. Verify both views show the edit, tutor authorship and working backlinks. Restart and resume the saved page position; reopen an attempt and verify its historical diagram.
- [x] **S35 · Navigate and verify notebook material.** Requires S14, S34. Index passages, add the outline and source links. Rename a page and change a diagram, then locate the passage by search and open its original revision.
- [ ] **S36 · Review background notebook edits.** Requires S34. Group a tutor composition, preserve a concurrent learner draft and support undo. Replay its receipt after reconnect and verify neither the edit nor an undone page is duplicated.
- [ ] **S22 · Customize and share a focus.** Requires S12, S17. Edit reusable prompts, carry preferences across lessons within their focus and honor a one-exercise override. Export a prompt and a plan; import flexible and fixed-date schedules with fresh learner history.
- [ ] **S23 · Track study and reviews.** Requires S11, S17, S19. Track active minutes with pause, idle recovery and manual correction. Schedule spaced review, show upcoming and overdue work, and distinguish time spent from independently demonstrated understanding.
- [ ] **S39 · Inspect and edit what the tutor learned.** Requires S12, S23, S38. Add the Learning and Study time sections. Open a tutor-set pace for a topic, follow it to its evidence, revert it and reset the topic. Correct recorded minutes. Verify the next turn reflects each change and the original attempts remain.

- [ ] **Gate:** Follow a detour, return to the saved draft, and see the scheduled item still pending. Inspect a readiness judgment and identify which skills remain untested. Export a prompt and reimport a plan on a new timeline.

### 5. Additional clients and remote use (depends on stable protocol from 1–3)

Feature details: [Remote access and offline downloads](#remote-access-and-offline-downloads).

- [ ] **S24 · Distribute the native Mac app.** Requires S06, S16. Package the React Native app, the host with its Node runtime, and web assets. Verify startup without developer tooling, single-host discovery, upgrade backup and clean shutdown.
- [ ] **S37 · Back up and restore the library.** Requires S16, S24. Provide a Mac Settings flow to save, validate, preview and open a personal backup. Test restoration of a historical diagram and recovery from a corrupt or incomplete archive.
- [ ] **S25 · Pair and revoke a client.** Requires S03, S15. Pair using a single-use challenge, verify the host identity and store a per-device credential. Confirm revocation closes access and an expired code leads back to pairing.
- [x] **S40 · Stand up the cloud services.** Requires S25. Deploy the relay Worker and Durable Object, the D1 schema and account sign-in to a development environment from the repository. Verify a signed-in client registers a device, a revoked device is refused, and no lesson content is stored.
- [ ] **S26 · Continue on iOS (optional).** Requires S13, S25. If shipping iOS, load a lesson, choose a supported model and answer a pending card from the paired device. Verify one answer on the Mac and confirm reading position on a narrow display.
- [ ] **S27 · Reach the host remotely.** Requires S25, S40. Validate direct LAN, Tailscale and encrypted relay access. Change route while submitting an answer. Restore the snapshot or replay missing events and verify the attempt appears once.
- [ ] **S41 · Manage devices, connection and data from Settings.** Requires S27, S37, S38, S40. Add the pairing dialog and the Devices and connection and Library and data sections. Disable the relay route and confirm a remote client falls back or reports why it cannot connect. Revoke a device from another client and confirm its session closes.
- [ ] **S28 · Practice from a download.** Requires S13, S25. Prepare questions for a goal, edit the selection and download assets and explanations. Complete practice offline and preserve reveal order. Reconnect and sync each answer once before evicting cached data.
- [ ] **S29 · Study over SSH.** Requires S04, S13. Render a simplified transcript, question, draft and meaningful diagram description through the terminal client. Resume a lesson started in the graphical UI and submit through the same host commands.

- [ ] **Gate:** Switch networks during an answer, resume on the other device, then complete downloaded practice offline. On reconnect, show each attempt once with its reveal order. Verify revocation on both direct and relay connections.

### 6. Subject tools and distribution (depends on canvas and tool contracts)

Feature details: [Lesson sharing and add-ons](#lesson-sharing-and-add-ons).

- [ ] **S30 · Install a capability and a content pack.** Requires S07, S13. Define manifests, versions, permission declarations and dependency checks. Preview a pack and resolve the required tool. A failed installation leaves the last usable package intact.
- [ ] **S31 · Explore a verified chess line.** Requires S10, S30. Validate board positions and moves. Run Stockfish on the host; replay a cited continuation and return to the original position. Verify book or study positions before assessing an attempt.
- [ ] **S32 · Run code and tests.** Requires S11, S30. Run the submitted revision in a bounded isolated worker. Report actual output beside the revision; handle cancellation, timeout and failed tests without losing the attempt.
- [ ] **S33 · Browse and share packs.** Requires S22, S30. Browse curated content, preview author, dependencies and permissions, install a lesson, and export a clean pack for another library. Verify its recipient starts with independent learning history.

- [ ] **Gate:** Download one lesson with a declared tool dependency, inspect what it installs and complete it. Verify a tutor claim against its actual engine or test output. Export a clean lesson without private attempts.
