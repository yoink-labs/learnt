import { hostname } from "node:os";
import {
  activeQuestion, DEFAULT_PROMPT_ID, DEFAULT_PROMPT_TEXT, renderLearnerContext,
  type CatalogModel, type EffectiveInstructions, type FocusInstructions, type InstructionPart,
  type LibraryPrompt, type Profile, type ProfileKey, type PromptVersion, type SetBy,
  type Message, type SettingsCommand, type SharedStudyPlan, type SettingsEvent, type SettingsReceipt, type SettingsSnapshot,
  type TutorInfo, type TutorLearnerContext, type TutorRoute,
} from "@learnt/protocol";
import { utcnow } from "./db.ts";
import type { ObservationStore } from "./observations.ts";
import type { TutorRouter } from "./routing.ts";
import { CommandRejected, newId, payloadHash, type Store } from "./store.ts";

const DEFAULT_PROFILE: Profile = { displayName: "", timezone: "UTC", description: "", availability: [0, 0, 0, 0, 0, 0, 0] };
const DEFAULT_PROMPT: PromptVersion = { version: 0, title: "Classroom tutor", text: DEFAULT_PROMPT_TEXT, setBy: "default", savedAt: null };
const invalid = (message: string): never => { throw new CommandRejected("bad_request", message, 400); };

export class LibrarySettings {
  constructor(private readonly store: Store, private readonly router: TutorRouter, private readonly observations: ObservationStore) {}

  get sequence(): number {
    return Number(this.store.db.get("SELECT max(sequence) AS sequence FROM settings_events")?.sequence ?? 0);
  }

  private profile() {
    const profile = { ...DEFAULT_PROFILE };
    const profileSetBy = Object.fromEntries(Object.keys(profile).map((key) => [key, "default"])) as Record<ProfileKey, SetBy>;
    for (const row of this.store.db.all("SELECT key, value_json FROM settings_profile")) {
      const key = String(row.key) as ProfileKey;
      Object.assign(profile, { [key]: JSON.parse(String(row.value_json)) });
      profileSetBy[key] = "learner";
    }
    return { profile, profileSetBy };
  }

  private defaultPromptId(): string {
    const row = this.store.db.get("SELECT prompt_id FROM settings_default_prompt WHERE singleton = 1");
    return row ? String(row.prompt_id) : DEFAULT_PROMPT_ID;
  }

  private prompts(): LibraryPrompt[] {
    const versions = new Map<string, PromptVersion[]>([[DEFAULT_PROMPT_ID, [DEFAULT_PROMPT]]]);
    for (const row of this.store.db.all("SELECT * FROM settings_prompt_versions ORDER BY prompt_id, version")) {
      const id = String(row.prompt_id);
      const next: PromptVersion = { version: Number(row.version), title: String(row.title), text: String(row.body), setBy: "learner", savedAt: String(row.saved_at) };
      const history = versions.get(id);
      if (history) history.push(next);
      else versions.set(id, [next]);
    }
    return Array.from(versions, ([id, history]) => ({ id, current: history.at(-1)!, history: history.reverse() }));
  }

  private focusRows(): Record<string, FocusInstructions> {
    return Object.fromEntries(this.store.db.all("SELECT * FROM settings_focus").map((row) => [
      String(row.focus_id), { promptId: row.prompt_id === null ? null : String(row.prompt_id), override: String(row.override), setBy: "learner" },
    ]));
  }

  private targets() {
    const lessons = this.store.listLessonsIn().map((lesson) => ({ id: lesson.id, label: lesson.title }));
    const topics = this.store.db.all("SELECT topic FROM observations UNION SELECT topic FROM questions WHERE topic IS NOT NULL ORDER BY topic");
    const goals = this.store.db.all("SELECT lesson_id, json_extract(target_json, '$.title') AS title FROM study_goals ORDER BY rowid DESC");
    const focuses = [
      ...goals.map(({ lesson_id, title }) => ({ id: `study:${lesson_id}`, label: String(title) })),
      ...topics.map(({ topic }) => ({ id: `topic:${topic}`, label: String(topic) })),
      ...lessons.map(({ id, label }) => ({ id: `lesson:${id}`, label })),
    ];
    return { lessons, focuses };
  }

  snapshot(tutor: TutorInfo, account: SettingsSnapshot["account"]): SettingsSnapshot {
    const { profile, profileSetBy } = this.profile();
    const defaultPromptId = this.defaultPromptId();
    const routes = this.store.db.all(
      `SELECT t.id, t.lesson_id, t.created_at, t.route_json, l.title
        FROM turns t JOIN lessons l ON l.id = t.lesson_id
        WHERE t.route_json IS NOT NULL AND t.adapter = ? ORDER BY t.created_at DESC, t.rowid DESC LIMIT 12`, tutor.adapter,
    ).map((row) => ({
      turnId: String(row.id), lessonId: String(row.lesson_id), title: String(row.title), createdAt: String(row.created_at),
      route: JSON.parse(String(row.route_json)) as TutorRoute,
    }));
    return {
      schemaVersion: 1, sequence: this.sequence, host: hostname(),
      profile, profileSetBy, tutor, account, routes, routingSetBy: tutor.routing ? "learner" : "default",
      prompts: this.prompts(), defaultPromptId, defaultPromptSetBy: defaultPromptId === DEFAULT_PROMPT_ID ? "default" : "learner",
      ...this.targets(), focusInstructions: this.focusRows(),
    };
  }

  effective(lessonId: string | null, focusId?: string, learner?: TutorLearnerContext | null, messageId?: string): EffectiveInstructions {
    if (focusId) {
      if (!this.targets().focuses.some((focus) => focus.id === focusId)) invalid("Choose a focus in this library.");
      if (lessonId === null && focusId.startsWith("lesson:")) lessonId = focusId.slice(7);
      if (lessonId === null && focusId.startsWith("topic:")) lessonId = this.lessonForTopic(focusId.slice(6));
    }
    if (lessonId !== null) this.store.lessonRow(lessonId);
    const context = learner === undefined && lessonId ? this.observations.context(lessonId) : learner;
    const focus = focusId ?? this.activeFocus(lessonId, context);
    const rows = this.focusRows();
    const settings = focus ? rows[focus] : undefined;
    const promptId = settings?.promptId ?? this.defaultPromptId();
    const row = this.store.db.get("SELECT title, body FROM settings_prompt_versions WHERE prompt_id = ? ORDER BY version DESC LIMIT 1", promptId);
    const prompt = row ? { title: String(row.title), text: String(row.body), setBy: "learner" as const } : DEFAULT_PROMPT;
    const parts: InstructionPart[] = [{ source: "library prompt", title: prompt.title, text: prompt.text, setBy: prompt.setBy }];
    if (settings?.override) parts.push({ source: "focus override", title: "Focus override", text: settings.override, setBy: settings.setBy });
    const { profile, profileSetBy } = this.profile();
    if (profile.displayName) parts.push({ source: "learner profile", title: "Display name", text: profile.displayName, setBy: profileSetBy.displayName });
    if (profile.description) parts.push({ source: "learner profile", title: "About the learner", text: profile.description, setBy: profileSetBy.description });
    const notes = renderLearnerContext(context);
    if (notes) parts.push({ source: "tutor note", title: "Classroom notes and learner corrections", text: notes, setBy: "tutor" });
    const exercise = lessonId === null ? null : this.exerciseGuidance(lessonId, messageId);
    if (exercise) parts.push({ source: "exercise override", title: "This exercise", text: exercise, setBy: "learner" });
    return { lessonId, focus, parts };
  }

  private activeFocus(lessonId: string | null, context: TutorLearnerContext | null | undefined): string | null {
    const activeTopic = context?.activeQuestion && this.store.db.get(
      "SELECT topic FROM questions WHERE id = ? AND lesson_id = ? ORDER BY version DESC LIMIT 1", context.activeQuestion.id, lessonId,
    )?.topic;
    const rows = this.focusRows();
    const topicFocus = activeTopic ? `topic:${activeTopic}` : context?.topics.length === 1 ? `topic:${context.topics[0]}` : null;
    const lessonFocus = lessonId ? `lesson:${lessonId}` : null;
    const study = lessonId && this.store.db.get(
      `SELECT lesson_id AS goal_id FROM study_goals WHERE lesson_id = ?
       UNION ALL SELECT goal_id FROM study_sessions WHERE lesson_id = ? LIMIT 1`, lessonId, lessonId,
    );
    if (study) return `study:${study.goal_id}`;
    return topicFocus && rows[topicFocus] ? topicFocus : lessonFocus && rows[lessonFocus] ? lessonFocus : topicFocus ?? lessonFocus;
  }

  private openExercise(lessonId: string) {
    const questions = this.observations.questions.listIn(lessonId).questions;
    return activeQuestion(questions.filter(({ question, attempts, evidence }) =>
      !attempts.some((attempt) => attempt.questionVersion === question.version && attempt.result.correct) &&
      !evidence.some((entry) => entry.questionVersion === question.version && entry.kind === "skip"),
    ))?.question;
  }

  private exerciseGuidance(lessonId: string, messageId?: string): string | null {
    const transient = messageId && this.store.db.get(
      "SELECT body FROM learner_guidance WHERE lesson_id = ? AND message_id = ? AND question_id IS NULL AND scope = 'exercise'", lessonId, messageId,
    );
    if (transient) return String(transient.body);
    const question = this.openExercise(lessonId);
    if (!question) return null;
    const row = this.store.db.get(
      `SELECT body FROM learner_guidance WHERE lesson_id = ? AND question_id = ? AND question_version = ? AND scope = 'exercise'
       ORDER BY rowid DESC LIMIT 1`, lessonId, question.id, question.version,
    );
    return row ? String(row.body) : null;
  }

  /** Accept scoped directions only from the authenticated learner's new message. */
  changeGuidanceIn(lessonId: string, messageId: string, message: string): void {
    const text = message.trim();
    const exercise = /^(?:\/exercise(?:\s+|$)|(?:just |only )?for this exercise[,:]\s*)([\s\S]*)$/i.exec(text)?.[1]
      ?? /^([\s\S]+?)[,.]?\s+(?:just|only) for this exercise[.!]?$/i.exec(text)?.[1];
    const focus = /^(?:\/focus(?:\s+|$)|(?:for this focus|from now on)[,:]\s*)([\s\S]*)$/i.exec(text)?.[1];
    const guidance = (exercise ?? focus)?.trim();
    if (guidance === undefined) return;
    if (!guidance || [...guidance].length > 12000) invalid("Enter teaching guidance using up to 12,000 characters.");
    this.saveGuidanceIn(lessonId, messageId, exercise !== undefined ? "exercise" : "focus", guidance);
  }

  /** Keep only the learner's exact words. A tool cannot write guidance from a quote or invent text. */
  captureGuidanceIn(lessonId: string, message: Message, args: Record<string, unknown>) {
    const { scope, instruction } = args;
    if (message.purpose || message.selection || Object.keys(args).length !== 2
      || (scope !== "focus" && scope !== "exercise") || typeof instruction !== "string"
      || !instruction.trim() || [...instruction].length > 12000 || !message.text.includes(instruction)) {
      return invalid("Use the learner’s exact teaching preference from their current message.");
    }
    const limited = /\b(?:just|only) for this exercise\b/i.test(message.text);
    return this.saveGuidanceIn(lessonId, message.id, limited ? "exercise" : scope, instruction.trim());
  }

  private saveGuidanceIn(lessonId: string, messageId: string, scope: "focus" | "exercise", text: string) {
    const existing = this.store.db.get("SELECT scope, body FROM learner_guidance WHERE message_id = ?", messageId);
    if (existing) return { scope: existing.scope, text: existing.body };

    const question = scope === "exercise" ? this.openExercise(lessonId) : undefined;
    this.store.db.run("INSERT INTO learner_guidance VALUES (?, ?, ?, ?, ?, ?)",
      messageId, lessonId, question?.id ?? null, question?.version ?? null, scope, text);
    if (scope === "focus") {
      const id = this.activeFocus(lessonId, this.observations.contextIn(lessonId))!;
      const current = this.focusRows()[id];
      if (current?.override !== text) this.setFocusIn(id, current?.promptId ?? null, text);
    }
    return { scope, text };
  }

  shareableGuidance(goalId: string): Pick<SharedStudyPlan, "prompt" | "guidance"> {
    const settings = this.focusRows()[`study:${goalId}`];
    const id = settings?.promptId ?? this.defaultPromptId();
    const current = this.prompts().find((prompt) => prompt.id === id)?.current;
    return {
      ...(current ? { prompt: { title: current.title, text: current.text } } : {}),
      ...(settings?.override.trim() ? { guidance: settings.override } : {}),
    };
  }

  importGuidanceIn(goalId: string, { prompt, guidance }: Pick<SharedStudyPlan, "prompt" | "guidance">): void {
    const promptId = prompt ? newId("prompt") : null;
    if (prompt && promptId) this.applyIn({
      kind: "prompt.import", commandId: newId("settings"), expectedSequence: this.sequence,
      prompts: [{ ...prompt, id: promptId }],
    }, []);
    if (promptId || guidance) this.setFocusIn(`study:${goalId}`, promptId, guidance ?? "");
  }

  private setFocusIn(id: string, promptId: string | null, override: string): void {
    this.applyIn({ kind: "focus.set", commandId: newId("settings"), expectedSequence: this.sequence, id, promptId, override }, []);
  }

  private lessonForTopic(topic: string): string | null {
    const row = this.store.db.get(
      `SELECT id FROM lessons WHERE id IN (
        SELECT lesson_id FROM observations WHERE topic = ?
        UNION SELECT lesson_id FROM questions WHERE topic = ?
      ) ORDER BY updated_at DESC, id LIMIT 1`, topic, topic,
    );
    return row ? String(row.id) : null;
  }

  events(after: number): SettingsEvent[] {
    return this.store.db.all("SELECT * FROM settings_events WHERE sequence > ? ORDER BY sequence LIMIT 100", after).map((row) => ({
      schemaVersion: 1, sequence: Number(row.sequence), type: "settings.changed", commandId: String(row.command_id),
      at: String(row.changed_at), setBy: "learner", result: JSON.parse(String(row.edit_json)),
    }));
  }

  replay({ commandId, ...content }: SettingsCommand): SettingsReceipt | null {
    return this.store.existingReceipt<SettingsReceipt>(commandId, payloadHash("settings", content));
  }

  apply(command: SettingsCommand, models: CatalogModel[]): SettingsReceipt {
    return this.store.db.write(() => this.applyIn(command, models));
  }

  private applyIn(command: SettingsCommand, models: CatalogModel[]): SettingsReceipt {
    const { commandId, expectedSequence, ...edit } = command;
    const digest = payloadHash("settings", { expectedSequence, ...edit });
    const prior = this.store.existingReceipt<SettingsReceipt>(commandId, digest);
    if (prior) return prior;
    const sequence = this.sequence + 1;
    if (expectedSequence !== sequence - 1) {
      throw new CommandRejected("stale_revision", "Settings changed on the host. Review the latest values and try again.", 409, { sequence: sequence - 1 });
    }
    const at = utcnow();
    const db = this.store.db;
    switch (edit.kind) {
      case "routing.set":
        this.router.validate(edit.routing, models);
        this.router.save(edit.routing);
        break;
      case "profile.set": {
        const { key, value } = edit;
        if (value === null) {
          db.run("DELETE FROM settings_profile WHERE key = ?", key);
          break;
        }
        if (key === "availability" ? !Array.isArray(value) : typeof value !== "string") invalid("Enter a value for this field.");
        if (key === "displayName" && String(value).length > 120) invalid("Use at most 120 characters for the display name.");
        if (key === "timezone") {
          try {
            if (!/^[a-zA-Z][a-zA-Z0-9_+/-]*$/.test(String(value))) throw new RangeError();
            new Intl.DateTimeFormat("en", { timeZone: String(value) });
          } catch { invalid("Enter an IANA timezone such as Europe/London or UTC."); }
        }
        db.run("INSERT OR REPLACE INTO settings_profile (key, value_json) VALUES (?, ?)", key, JSON.stringify(value));
        break;
      }
      case "prompt.save":
      case "prompt.revert": {
        const prompt = this.prompts().find((entry) => entry.id === edit.id);
        const version = edit.kind === "prompt.save" ? edit : prompt?.history.find((entry) => entry.version === edit.version);
        if (!version) throw new CommandRejected("not_found", "That prompt version is unavailable.", 404);
        db.run("INSERT INTO settings_prompt_versions VALUES (?, ?, ?, ?, ?)",
          edit.id, (prompt?.current.version ?? 0) + 1, version.title, version.text, at);
        break;
      }
      case "prompt.import": {
        const ids = new Set(this.prompts().map((prompt) => prompt.id));
        for (const prompt of edit.prompts) {
          if (ids.has(prompt.id)) invalid("Each imported prompt must have a new ID.");
          ids.add(prompt.id);
          db.run("INSERT INTO settings_prompt_versions VALUES (?, 1, ?, ?, ?)", prompt.id, prompt.title, prompt.text, at);
        }
        break;
      }
      case "prompt.default":
        if (!this.prompts().some((entry) => entry.id === edit.id)) invalid("Choose a library prompt.");
        if (edit.id === DEFAULT_PROMPT_ID) db.run("DELETE FROM settings_default_prompt");
        else db.run("INSERT OR REPLACE INTO settings_default_prompt VALUES (1, ?)", edit.id);
        break;
      case "focus.set":
        if (!this.targets().focuses.some((entry) => entry.id === edit.id)) invalid("Choose a focus in this library.");
        if (edit.promptId && !this.prompts().some((entry) => entry.id === edit.promptId)) invalid("Choose a library prompt.");
        if (!edit.promptId && !edit.override) db.run("DELETE FROM settings_focus WHERE focus_id = ?", edit.id);
        else db.run("INSERT OR REPLACE INTO settings_focus VALUES (?, ?, ?)", edit.id, edit.promptId, edit.override);
        break;
    }
    db.run("INSERT INTO settings_events VALUES (?, ?, ?, ?)", sequence, commandId, at, JSON.stringify(edit));
    const result: SettingsEvent = { schemaVersion: 1, sequence, type: "settings.changed", commandId, at, setBy: "learner", result: edit };
    const receipt: SettingsReceipt = { commandId, sequence, result };
    this.store.saveReceipt(commandId, null, edit.kind, digest, receipt);
    return receipt;
  }
}
