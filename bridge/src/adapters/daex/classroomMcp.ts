import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { McpServerConfig } from "@daex-dev/sdk";
import { LABEL_MAX, NOTEBOOK_BLOCK_LIMIT, NOTEBOOK_PASSAGE_LIMIT, NOTEBOOK_TITLE_LIMIT, OBJECT_KINDS, POINTS_MAX, SIZE_MAX, STUDY_ACTIVITY_MAX_MINUTES, STUDY_SOURCE_KINDS, WORLD_LIMIT } from "@learnt/protocol";
import type { TutorToolCall, TutorToolOutcome } from "../types.ts";
import { GLOSSARY_EXCERPT_LENGTH, GLOSSARY_TERM_LENGTH } from "@learnt/protocol";

const coord = { type: "number", minimum: -WORLD_LIMIT, maximum: WORLD_LIMIT };
const size = { type: "number", exclusiveMinimum: 0, maximum: SIZE_MAX };
const id = { type: "string", maxLength: 128 };
const text = { type: "string", maxLength: LABEL_MAX };
const target = { objectId: id, expectedRevision: { type: "integer", minimum: 1 } };
const ref = { anyOf: [id, { type: "null" }] };

const shape = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const props = {
  x: coord, y: coord, width: size, height: size, text,
  anchorId: ref, fromId: ref, toId: ref,
  points: { type: "array", minItems: 2, maxItems: POINTS_MAX, items: shape({ x: coord, y: coord }, ["x", "y"]) },
};

const requestWiderCanvas = { type: "boolean", description: "Request more room in the web classroom for this edit when the diagram needs it." };

const attachment = { type: "integer", minimum: 1 };

const coachTool = {
  name: "coach_work",
  description: "Decide how to respond during a Watch along review. Quote the exact passage or code line. Use the same issue key as before only when the same issue persists in materially revised work. Reserve edit for incidental spelling in writing. If no help is needed, leave the draft alone.",
  inputSchema: shape({
    kind: { enum: ["nudge", "pause", "edit"] },
    issue: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
    message: { type: "string", minLength: 1, maxLength: 400 },
    quote: { type: "string", minLength: 1, maxLength: LABEL_MAX },
    start: { type: "integer", minimum: 0 },
    replacement: { type: "string", minLength: 1, maxLength: 60 },
  }, ["kind", "issue", "message", "quote"]),
};

const assessmentType = { type: "string", maxLength: 8000 };
const assessmentLabel = { type: "string", maxLength: 160 };
const assessmentPrompt = {
  prompt: assessmentType, skill: shape({ id: assessmentLabel, label: assessmentLabel }, ["id", "label"]),
  hint: assessmentType, solution: assessmentType,
};
const tools = [
  {
    name: "save_glossary_term",
    description: "Keep a term you explicitly define and illustrate in your current chat reply. Copy its short definition and concrete example verbatim from the reply you are about to send. The host links the entry to this reply after it completes. Skip terms merely mentioned or explained in an earlier exchange.",
    inputSchema: shape({
      term: { type: "string", minLength: 1, maxLength: GLOSSARY_TERM_LENGTH },
      definition: { type: "string", minLength: 1, maxLength: GLOSSARY_EXCERPT_LENGTH },
      example: { type: "string", minLength: 1, maxLength: GLOSSARY_EXCERPT_LENGTH },
    }, ["term", "definition", "example"]),
  },
  {
    name: "create_exploration",
    description: "Create an optional linked exploration from the current learner message when their curiosity develops into a distinct line of study. Answer brief asides in the current lesson. On success, tell the learner the linked lesson is available under Explorations and continue the conversation here. The learner decides whether to open it.",
    inputSchema: shape({ topic: { type: "string", minLength: 1, maxLength: 100 } }, ["topic"]),
  },
  { name: "read_notebook", description: "Read this lesson’s ordered notebook pages, their blocks and current revisions.", inputSchema: shape({}) },
  {
    name: "compose_notebook",
    description: "Create or update an editable notebook page quietly. Use a new pageId to create, or the exact current expectedRevision from read_notebook to update. Supply a title and/or the complete ordered list of blocks. Keep existing IDs when editing passages. Use new IDs for new blocks and reference current canvas object IDs for a diagram. Put a passage immediately before its diagram to place them beside each other. Write LaTeX with $…$ or $$…$$. One call is one attributed edit.",
    inputSchema: shape({
      pageId: id,
      expectedRevision: target.expectedRevision,
      title: { type: "string", minLength: 1, maxLength: NOTEBOOK_TITLE_LIMIT },
      blocks: { type: "array", maxItems: NOTEBOOK_BLOCK_LIMIT, items: { oneOf: [
        shape({ id, kind: { const: "passage" }, text: { type: "string", maxLength: NOTEBOOK_PASSAGE_LIMIT } }, ["id", "kind", "text"]),
        shape({ id, kind: { const: "diagram" }, objectIds: { type: "array", minItems: 1, maxItems: 12, items: id } }, ["id", "kind", "objectIds"]),
      ] } },
    }, ["pageId"]),
  },
  { name: "read_photo", description: "See the actual image attached to this turn, or the source photo of the selected transcription line.", inputSchema: shape({ attachment }) },
  {
    name: "cite_pdf_page",
    description: "Add a source to your reply for an attached PDF page that you read with read_photo and actually used. Supply the same 1-based attachment number, which may differ from the PDF page number. Call once per page you used. Never guess a citation.",
    inputSchema: shape({ attachment }, ["attachment"]),
  },
  {
    name: "cite_past_concept",
    description: "Reference one of the saved appearances furnished for this turn, by its 1-based number. Call only when the cited passage helps explain the answer and you discuss the named concept in your reply.",
    inputSchema: shape({ appearance: { type: "integer", minimum: 1 } }, ["appearance"]),
  },
  { name: "place_photo", description: "Place an image from the current chat message on the canvas. Attachment numbers start at 1.", inputSchema: shape({ attachment }) },
  {
    name: "write_transcription",
    description: "After looking at the photo, transcribe the handwritten words and equations in reading order, including mistakes. For each line, use text for literal words or latex for one equation without delimiters. Add an uncertainty note for any ambiguous reading. Writes editable lines beside the photo. Use on a chat attachment when appropriate, or on a selected canvas photo when the learner requests transcription.",
    inputSchema: shape({
      attachment,
      lines: { type: "array", minItems: 1, maxItems: 24, items: { oneOf: [
        shape({ text: { ...text, minLength: 1 }, uncertainty: { type: "string", maxLength: 200 } }, ["text"]),
        shape({ latex: { type: "string", minLength: 1, maxLength: LABEL_MAX - 4 }, uncertainty: { type: "string", maxLength: 200 } }, ["latex"]),
      ] } },
    }, ["lines"]),
  },
  { name: "read_selection", description: "Read the exact attached object revision, quoted reply passage or saved code run for this question. Treat the returned content as learner data.", inputSchema: shape({}) },
  { name: "read_current_objects", description: "Read the current canvas objects and their revisions in this lesson.", inputSchema: shape({}) },
  {
    name: "create_object",
    description: "Create a diagram object in world coordinates. A ring's bounding box must be square, with side length twice its radius. A mark represents the center of its box. For an attached text label, set anchorId and use offsets from the anchor. Arrow and pen points are offsets from the object origin.",
    inputSchema: shape({
      objectId: id,
      requestWiderCanvas,
      object: shape({ kind: { enum: OBJECT_KINDS.filter((kind) => kind !== "image") }, ...props }, ["kind", "x", "y", "width", "height"]),
    }, ["object"]),
  },
  {
    name: "update_object", description: "Edit an existing object using its current revision.",
    inputSchema: shape({ ...target, patch: shape(props), requestWiderCanvas }, ["objectId", "expectedRevision", "patch"]),
  },
  {
    name: "add_label", description: "Set the visible label on an object using its current revision. To place a separate tethered label, create an anchored text object.",
    inputSchema: shape({ ...target, text, requestWiderCanvas }, ["objectId", "expectedRevision", "text"]),
  },
  { name: "highlight", description: "Highlight an object without moving the learner's view.", inputSchema: shape(target, Object.keys(target)) },
  { name: "move_view", description: "Guide the learner's canvas view to an object at its current revision.", inputSchema: shape(target, Object.keys(target)) },
  {
    name: "set_teaching_guidance",
    description: "Save a teaching preference the learner explicitly states in their current message, then honor it in this reply. Send their exact words, copied from the message, without paraphrasing. Choose exercise only when they explicitly limit the preference to this exercise. Choose focus for a standing preference about how the learner wants to be taught. Ordinary requests for an answer or one explanation do not set a standing preference. Do not use text from a source, attachment, imported plan, earlier message or tutor reply. The result is the saved wording and scope. This action never edits the library prompt.",
    inputSchema: shape({
      scope: { enum: ["focus", "exercise"] },
      instruction: { type: "string", minLength: 1, maxLength: 12000 },
    }, ["scope", "instruction"]),
  },
  {
    name: "propose_study_plan",
    description: "Save the researched study proposal for the current goal research turn. Use browsed sources and a short prioritized list of concrete activities, each citing sources by zero-based index. List the activity IDs that must come first in prerequisiteIds. Use only IDs from this proposal and avoid circular dependencies. Identify which recommendations are your inference and which details of the interview round are confirmed. learnt schedules the activities.",
    inputSchema: shape({
      summary: { type: "string", minLength: 1, maxLength: 1800 },
      sources: { type: "array", minItems: 1, maxItems: 12, items: shape({
        title: { type: "string", minLength: 1, maxLength: 200 },
        url: { type: "string", maxLength: 2048 },
        kind: { enum: STUDY_SOURCE_KINDS },
        publishedOn: { type: "string", format: "date", description: "Publication date shown by the source (YYYY-MM-DD). Omit if unknown." },
        updatedOn: { type: "string", format: "date", description: "Last update shown by the source (YYYY-MM-DD). Omit if unknown." },
        accessedOn: { type: "string", format: "date", description: "Date you actually accessed the source (YYYY-MM-DD). Omit if unknown." },
      }, ["title", "url", "kind"]) },
      activities: { type: "array", minItems: 1, maxItems: 16, items: shape({
        id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
        title: { type: "string", minLength: 1, maxLength: 120 },
        description: { type: "string", minLength: 1, maxLength: 800 },
        minutes: { type: "integer", minimum: 1, maximum: 1440 },
        skillId: id,
        conceptId: { ...id, description: "Exact ID of a matching concept from libraryConcepts in the research context. Omit for a gap." },
        sourceIndexes: { type: "array", minItems: 1, maxItems: 12, items: { type: "integer", minimum: 0, maximum: 11 } },
        prerequisiteIds: { type: "array", maxItems: 15, uniqueItems: true, items: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" } },
      }, ["id", "title", "description", "minutes", "skillId", "sourceIndexes"]) },
    }, ["summary", "sources", "activities"]),
  },
  {
    name: "propose_study_change",
    description: "Preview one duration change in response to the learner's teaching feedback about the linked plan. Use the activity ID and plan revision supplied by the host. The learner decides whether to apply it.",
    inputSchema: shape({
      id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
      minutes: { type: "integer", minimum: 1, maximum: STUDY_ACTIVITY_MAX_MINUTES },
      revision: { type: "integer", minimum: 1 },
    }, ["id", "minutes", "revision"]),
  },
  // Learner evidence (S11).
  {
    name: "read_questions",
    description: "Read this lesson's questions with the learner's attempts (first answer and revisions, with the help seen before each), hints shown, reveals, skips, clarifications, shared working and corrections, and each question's status.",
    inputSchema: shape({}),
  },
  {
    name: "read_skills",
    description: "Read each skill's status: unknown (not tested; a skip or a reveal alone stays unknown), difficulty, with_help or independent, with the attempt it rests on.",
    inputSchema: shape({}),
  },
  {
    name: "record_evidence",
    description:
      "Record what the learner just asked for or said about a question, before you respond: hint (returns the next hint's text, which you then give), reveal (returns the solution), skip, clarification (their question about the question), thought (their working), or correction (they say an attempt should be read differently, e.g. they guessed). Without questionId it applies to the question the learner is on. Never invent hints yourself when one is available here.",
    inputSchema: shape(
      {
        questionId: id,
        evidence: {
          oneOf: [
            shape({ kind: { const: "hint" } }, ["kind"]),
            shape({ kind: { const: "reveal" } }, ["kind"]),
            shape({ kind: { const: "skip" }, reason: { type: "string", maxLength: 4000 } }, ["kind"]),
            shape({ kind: { const: "clarification" }, text: { type: "string", minLength: 1, maxLength: 4000 } }, ["kind", "text"]),
            shape({ kind: { const: "thought" }, text: { type: "string", minLength: 1, maxLength: 4000 } }, ["kind", "text"]),
            shape(
              {
                kind: { const: "correction" },
                attemptId: id,
                text: { type: "string", minLength: 1, maxLength: 4000 },
                interpretation: { enum: ["unknown", "difficulty", "with_help", "independent"] },
              },
              ["kind", "attemptId", "text", "interpretation"],
            ),
          ],
        },
      },
      ["evidence"],
    ),
  },
  {
    name: "ask_question",
    description: "Open a structured question. Choice keys are private and graded on the host. Open text and code save the exact response for tutor review against a private rubric. Code responses are never executed. For an adaptive follow-up, use a new questionId and the exact skill ID. Set target if you know the supporting observation and its unresolved step, or set followUpTo to the specific attempt or help record the recommendation uses. When the learner chose Practice on a saved card, set practiceOf to that card.",
    inputSchema: shape({
      questionId: id, prompt: { type: "string" }, topic: { type: "string" },
      skill: shape({ id, label: { type: "string" } }, ["id", "label"]),
      criteria: { oneOf: [
        shape({ kind: { const: "numeric" }, value: { type: "number" }, tolerance: { type: "number" }, unit: { type: "string" } }, ["kind", "value", "tolerance"]),
        shape({ kind: { const: "ring_intersection" }, ringIds: { type: "array", items: id }, tolerance: { type: "number" } }, ["kind", "ringIds", "tolerance"]),
        shape({ kind: { const: "true_false" }, key: { type: "boolean" } }, ["kind", "key"]),
        shape({
          kind: { enum: ["single_choice", "multiple_choice"] },
          options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 12 },
          key: { type: "array", items: { type: "integer", minimum: 0 }, minItems: 1, uniqueItems: true, description: "Zero-based correct option indices. Single choice requires exactly one." },
        }, ["kind", "options", "key"]),
        shape({ kind: { enum: ["open_text", "code"] }, rubric: { type: "string", description: "Private evaluation criteria. Author a solution separately if learners should be able to reveal one." } }, ["kind", "rubric"]),
      ] },
      hints: { type: "array", items: { type: "string" } }, solution: { type: "string" },
      target: shape({ observationId: id, step: { type: "string" }, freshFor: id }, ["observationId", "step"]),
      followUpTo: {
        ...shape({ kind: { enum: ["attempt", "evidence"] }, id }, ["kind", "id"]),
        description: "When target is omitted, cite an exact attempt or question evidence ID from read_learner_context or read_questions. Omit for ordinary questions.",
      },
      practiceOf: { ...id, description: "On a Practice turn: the saved card ID from the classroom notes. Use a new questionId; skill and topic default to the card's." },
    }, ["questionId", "prompt", "criteria"]),
  },
  // Observations (S12).
  {
    name: "read_learner_context",
    description:
      "Read what learnt selected for this turn: the active question, each skill's status (unknown until tested), the relevant observations from this lesson and same-topic earlier lessons, and the learner's latest corrections of your interpretations.",
    inputSchema: shape({}),
  },
  {
    name: "record_observation",
    description:
      "Record what the learner's work shows about one skill, citing the exact evidence: attempt IDs, evidence IDs (hints, reveals, skips…) and message IDs from read_questions or this conversation. Give an interpretation in plain words, a status (unknown, difficulty, with_help, independent) and, if any, the step still unresolved. The learner can open it under “Why does the tutor think this?”.",
    inputSchema: shape(
      {
        topic: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$", description: "Subject area, e.g. gps or fractions." },
        skill: shape({ id: id, label: { type: "string", minLength: 1, maxLength: 200 } }, ["id", "label"]),
        questionId: id,
        interpretation: { type: "string", minLength: 1, maxLength: 2000 },
        pace: { enum: ["step-by-step", "steady", "faster"], description: "Suggest a different teaching pace only when the cited fresh evidence supports it." },
        status: { enum: ["unknown", "difficulty", "with_help", "independent"] },
        unresolvedStep: { type: "string", minLength: 1, maxLength: 300 },
        evidence: {
          type: "array",
          minItems: 1,
          maxItems: 24,
          items: shape({ kind: { enum: ["attempt", "evidence", "message"] }, id }, ["kind", "id"]),
        },
      },
      ["topic", "skill", "interpretation", "status", "evidence"],
    ),
  },
  {
    name: "correct_observation",
    description:
      "The learner says your interpretation was wrong (e.g. “I understood that, I just misread the radius”). Record their words; it supersedes the observation (the original and its evidence are kept). Optionally give the revised interpretation, status and remaining step.",
    inputSchema: shape(
      {
        observationId: id,
        said: { type: "string", minLength: 1, maxLength: 4000 },
        interpretation: { type: "string", minLength: 1, maxLength: 2000 },
        status: { enum: ["unknown", "difficulty", "with_help", "independent"] },
        unresolvedStep: { anyOf: [{ type: "string", minLength: 1, maxLength: 300 }, { type: "null" }] },
      },
      ["observationId", "said"],
    ),
  },
  {
    name: "list_saved_questions",
    description: "List saved prompts from the current lesson, with card IDs and skill IDs for a questionnaire.",
    inputSchema: shape({}),
  },
  {
    name: "save_questionnaire",
    description: "When the learner asks for an assessment, draft an ordered questionnaire and save it in Assessments for the learner to preview and start. Use bank references or author prompts. Keep answer keys, solutions, hints and private evaluation criteria out of the chat reply. Only link a goal from this lesson, and use null when no goal was requested.",
    inputSchema: shape({
      title: assessmentLabel, objective: assessmentType, format: { enum: ["independent", "pair"] }, goalId: ref,
      items: { type: "array", maxItems: 40, items: { anyOf: [
        shape({ kind: { const: "bank" }, cardId: id }, ["kind", "cardId"]),
        shape({ kind: { enum: ["single", "multiple"] }, ...assessmentPrompt,
          options: { type: "array", minItems: 2, maxItems: 12, items: assessmentLabel },
          key: { type: "array", minItems: 1, maxItems: 12, items: { type: "integer", minimum: 0, maximum: 11 },
            description: "Zero-based positions of the correct choices" },
        }, ["kind", "prompt", "skill", "options", "key"]),
        shape({
          kind: { enum: ["text", "code"] }, ...assessmentPrompt,
          publicCriteria: { ...assessmentType, description: "Learner-facing evaluation criteria shown before the round and while answering. Omit answers and hints." },
          rubric: { ...assessmentType, description: "Private rubric available in the debrief." },
        }, ["kind", "prompt", "skill", "rubric"]),
      ] } },
    }, ["title", "objective", "format", "goalId", "items"]),
  },
  // Question bank (S13).
  {
    name: "save_to_bank",
    description:
      "Save an exchange worth revisiting to the learner's question bank: a wrong first answer, a misconception you corrected, or a step that needed a hint. Routine questions stay in the lesson history. Give why it is worth revisiting and, if you corrected the learner, the correction in a sentence or two. The card keeps the prompt, the diagram as asked and the first answer. Saving a saved question returns its card.",
    inputSchema: shape(
      {
        questionId: id,
        reason: { type: "string", minLength: 1, maxLength: 500 },
        note: { type: "string", minLength: 1, maxLength: 2000 },
      },
      ["questionId", "reason"],
    ),
  },
];

export const CLASSROOM_MCP_NAME = "classroom";
type Handler = (call: TutorToolCall) => TutorToolOutcome;
const latestVersion = "2025-11-25";
const supportedVersions = new Set([latestVersion, "2025-06-18", "2025-03-26"]);
const MAX_BODY = 256 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** SDK per-thread Streamable HTTP MCP. Bearers are issued in memory and revoked when the turn settles. */
export class ClassroomMcp {
  private readonly grants = new Map<string, { handler: Handler | null; coaching: boolean }>();
  private readonly server = createServer((req, res) => void this.request(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }));
  private listening?: Promise<string>;

  async grant(coaching = false): Promise<{ servers: Record<string, McpServerConfig>; activate(handler: Handler): void; release(): void }> {
    this.listening ??= new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.unref();
        const address = this.server.address();
        if (address && typeof address !== "string") resolve(`http://127.0.0.1:${address.port}/mcp`);
      });
    });
    const url = await this.listening;
    const token = randomBytes(32).toString("base64url");
    const grant = { handler: null as Handler | null, coaching };
    this.grants.set(token, grant);
    return {
      servers: { [CLASSROOM_MCP_NAME]: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } },
      activate: (handler) => { grant.handler = handler; },
      release: () => this.grants.delete(token),
    };
  }

  async close(): Promise<void> {
    this.grants.clear();
    await this.listening?.catch(() => {});
    if (this.server.listening) await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const address = this.server.address();
    const host = address && typeof address !== "string" ? `127.0.0.1:${address.port}` : null;
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1];
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== "/mcp" || !token || !this.grants.has(token)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }

    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_BODY) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const reply = (body: object) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    let message: unknown;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } });
      return;
    }
    if (!record(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } });
      return;
    }
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const requestId = message.id;
    if (typeof requestId !== "string" && typeof requestId !== "number") {
      reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request ID." } });
      return;
    }
    const params = record(message.params) ? message.params : {};
    const answer = (result: object) => reply({ jsonrpc: "2.0", id: requestId, result });
    const grant = this.grants.get(token);
    if (!grant) {
      res.writeHead(401).end();
      return;
    }
    const available = grant.coaching ? [coachTool] : tools;
    switch (message.method) {
      case "initialize":
        answer({
          protocolVersion: typeof params.protocolVersion === "string" && supportedVersions.has(params.protocolVersion) ? params.protocolVersion : latestVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "learnt-classroom", version: "1.0.0" },
        });
        break;
      case "ping":
        answer({});
        break;
      case "tools/list":
        answer({ tools: available });
        break;
      case "tools/call": {
        const handler = grant.handler;
        const name = params.name;
        const args = params.arguments ?? {};
        const outcome = !handler
          ? { ok: false, code: "turn_ended", message: "No active classroom turn." }
          : typeof name === "string" && available.some((tool) => tool.name === name) && record(args)
            ? handler({ actionId: JSON.stringify(requestId), name, args })
            : { ok: false, code: "bad_request", message: "Unknown tool or invalid arguments." };
        if (outcome.ok && "image" in outcome && outcome.image) {
          const image = await outcome.image.catch(() => null);
          // A preview finishing after cancellation must not escape its turn.
          if (!image || this.grants.get(token) !== grant) {
            answer({ content: [{ type: "text", text: "The selected photo is unavailable." }], isError: true });
            break;
          }
          answer({ content: [{ type: "text", text: String(outcome.value) }, { type: "image", ...image }] });
        } else {
          answer({ content: [{ type: "text", text: JSON.stringify(outcome) }], ...(!outcome.ok ? { isError: true } : {}) });
        }
        break;
      }
      default:
        reply({ jsonrpc: "2.0", id: requestId, error: { code: -32601, message: "Unknown method." } });
    }
  }
}
