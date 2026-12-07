import { hostname } from "node:os";
import {
  activeQuestion, DEFAULT_REVIEW_INTERVALS, DEFAULT_PROMPT_ID, DEFAULT_PROMPT_TEXT, renderLearnerContext, sharedStudyPrompts,
  type CatalogModel, type EffectiveInstructions, type FocusInstructions, type InstructionPart,
  type LibraryPrompt, type Profile, type ProfileKey, type PromptVersion, type SetBy,
  type Message, type SettingsCommand, type StudyShare, type SettingsEvent, type SettingsReceipt, type SettingsSnapshot,
  type LearningEdit, type LearningItem, type LearningSettings, type ReviewInterval, type TutorInfo, type TutorLearnerContext, type TutorRoute,
} from "@learnt/protocol";
import { learningPreferences, studyTargetProgress, teachingPreferences } from "./learningPreferences.ts";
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

  private topicFocuses(): LearningItem[] {
    return this.store.db.all(`WITH topics AS (
      SELECT topic FROM observations UNION SELECT topic FROM questions WHERE topic IS NOT NULL
      UNION SELECT substr(focus_id, 7) FROM settings_focus WHERE focus_id LIKE 'topic:%'
      UNION SELECT topic FROM topic_focus_lifecycle WHERE deleted_at IS NULL
    )
    SELECT topics.topic, lifecycle.archived_at FROM topics
    LEFT JOIN topic_focus_lifecycle lifecycle USING (topic)
    WHERE lifecycle.deleted_at IS NULL ORDER BY topics.topic`
    ).map((row) => ({ id: String(row.topic), title: String(row.topic), archived: row.archived_at !== null }));
  }

  private targets() {
    const lessons = this.store.listLessonsIn().map((lesson) => ({ id: lesson.id, label: lesson.title }));
    const topics = this.topicFocuses().filter((focus) => !focus.archived);
    const goals = this.store.db.all("SELECT lesson_id, json_extract(target_json, '$.title') AS title FROM study_goals WHERE deleted_at IS NULL ORDER BY rowid DESC");
    const focuses = [
      ...goals.map(({ lesson_id, title }) => ({ id: `study:${lesson_id}`, label: String(title) })),
      ...topics.map(({ id, title }) => ({ id: `topic:${id}`, label: title })),
      ...this.store.listLessonsIn({ includeArchived: true }).map(({ id, title }) => ({ id: `lesson:${id}`, label: title })),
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
      ...this.targets(), learning: this.learning(), focusInstructions: this.focusRows(),
    };
  }

  private learning(): LearningSettings {
    const db = this.store.db;
    const { values, saved } = learningPreferences(db);
    return {
      preferences: values,
      preferenceSetBy: Object.fromEntries(Object.keys(saved).map((key) => [key, "learner"])),
      topics: this.observations.learningTopics(),
      goals: db.all("SELECT * FROM study_goals WHERE deleted_at IS NULL ORDER BY rowid DESC").map((goal) => ({
        id: String(goal.lesson_id), title: (JSON.parse(String(goal.target_json)) as { title: string }).title,
        archived: goal.archived_at !== null, revision: Number(goal.revision),
        intervals: goal.review_intervals_json ? JSON.parse(String(goal.review_intervals_json)) as ReviewInterval[] : [...DEFAULT_REVIEW_INTERVALS],
      })),
      lessons: db.all(`SELECT l.id, l.title, l.archived_at FROM lessons l
        WHERE NOT EXISTS (SELECT 1 FROM study_goals g WHERE g.lesson_id = l.id AND g.deleted_at IS NULL)
        ORDER BY l.updated_at DESC, l.id`
      ).map((row) => ({ id: String(row.id), title: String(row.title), archived: row.archived_at !== null })),
      focuses: this.topicFocuses(),
      targetProgress: studyTargetProgress(db, values),
      time: db.all(
        `SELECT l.id, l.title, t.active_ms, t.correction_revision, g.lesson_id AS goal_id
          FROM lessons l LEFT JOIN study_time t ON t.lesson_id = l.id
          LEFT JOIN study_sessions s ON s.lesson_id = l.id
          LEFT JOIN study_reviews r ON r.lesson_id = l.id
          LEFT JOIN study_goals g ON g.lesson_id = COALESCE(s.goal_id, r.goal_id, l.id) AND g.deleted_at IS NULL
          ORDER BY l.updated_at DESC`,
      ).map((row) => ({
        lessonId: String(row.id), title: String(row.title), goalId: row.goal_id ? String(row.goal_id) : null,
        topics: this.observations.topics(String(row.id)), activeMs: Number(row.active_ms ?? 0), revision: Number(row.correction_revision ?? 0),
        days: db.all("SELECT day, active_ms FROM study_time_days WHERE lesson_id = ? AND active_ms > 0 ORDER BY day DESC", String(row.id))
          .map((day) => ({ day: day.day ? String(day.day) : null, activeMs: Number(day.active_ms) })),
      })),
    };
  }

  private applyLearning(edit: LearningEdit, at: string) {
    const db = this.store.db;
    switch (edit.kind) {
      case "learning.preference":
        if (edit.value === null) db.run("DELETE FROM learning_preferences WHERE key = ?", edit.key);
        else db.run("INSERT OR REPLACE INTO learning_preferences VALUES (?, ?)", edit.key, JSON.stringify(edit.value));
        return;
      case "learning.pace":
      case "learning.pace_revert":
      case "learning.topic_reset": {
        const { topic } = edit;
        if (!db.get(
          "SELECT 1 FROM questions WHERE topic = ? UNION SELECT 1 FROM observations WHERE topic = ? UNION SELECT 1 FROM learning_topics WHERE topic = ?",
          topic, topic, topic,
        )) invalid("Choose a topic in this library.");
        if (edit.kind === "learning.pace") {
          db.run(`INSERT INTO learning_topics (topic, pace) VALUES (?, ?)
            ON CONFLICT (topic) DO UPDATE SET pace = excluded.pace`, topic, edit.pace);
        } else if (edit.kind === "learning.topic_reset") {
          db.run(`INSERT INTO learning_topics (topic, generation) VALUES (?, 1)
            ON CONFLICT (topic) DO UPDATE SET generation = generation + 1, pace = NULL`, topic);
        } else {
          const { manual, evidence } = this.observations.topicPace(topic);
          if ((manual ? null : evidence?.id ?? null) !== edit.evidenceId || (!manual && !evidence)) {
            throw new CommandRejected("stale_revision", "The topic pace changed. Reopen its settings.", 409);
          }
          if (manual) db.run("UPDATE learning_topics SET pace = NULL WHERE topic = ?", topic);
          else db.run(`INSERT INTO learning_observation_edits (observation_id, pace_dismissed) VALUES (?, 1)
            ON CONFLICT (observation_id) DO UPDATE SET pace_dismissed = 1`, edit.evidenceId);
        }
        return;
      }
      case "learning.observation_edit":
      case "learning.observation_revert": {
        const row = this.observations.settingsObservation(edit.id);
        if (!row) throw new CommandRejected("stale_revision", "The observation changed. Reopen its settings.", 409);
        if (edit.kind === "learning.observation_edit") {
          db.run(`INSERT INTO learning_observation_edits (observation_id, interpretation) VALUES (?, ?)
            ON CONFLICT (observation_id) DO UPDATE SET interpretation = excluded.interpretation`, edit.id, edit.interpretation.trim());
        } else if (row.edited) {
          db.run("UPDATE learning_observation_edits SET interpretation = NULL WHERE observation_id = ?", edit.id);
        } else {
          db.run(`INSERT INTO learning_observation_edits (observation_id, dismissed) VALUES (?, 1)
            ON CONFLICT (observation_id) DO UPDATE SET dismissed = 1`, edit.id);
        }
        return;
      }
      case "learning.lesson_archive": {
        this.store.lessonRow(edit.id);
        if (db.get("SELECT 1 FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL", edit.id)) {
          invalid("Manage this study goal from its goal row.");
        }
        db.run("UPDATE lessons SET archived_at = ? WHERE id = ?", edit.archived ? at : null, edit.id);
        return;
      }
      case "learning.focus_archive":
      case "learning.focus_delete": {
        if (!this.topicFocuses().some((focus) => focus.id === edit.topic)) invalid("Choose a focus in this library.");
        if (edit.kind === "learning.focus_archive" && !edit.archived) {
          db.run("DELETE FROM topic_focus_lifecycle WHERE topic = ?", edit.topic);
        } else {
          db.run(`INSERT INTO topic_focus_lifecycle (topic, archived_at, deleted_at) VALUES (?, ?, ?)
            ON CONFLICT (topic) DO UPDATE SET archived_at = excluded.archived_at, deleted_at = excluded.deleted_at`,
          edit.topic, at, edit.kind === "learning.focus_delete" ? at : null);
          if (edit.kind === "learning.focus_delete") db.run("DELETE FROM settings_focus WHERE focus_id = ?", `topic:${edit.topic}`);
        }
        return;
      }
      case "learning.goal_archive":
      case "learning.goal_delete":
      case "learning.review_intervals": {
        const goal = db.get("SELECT revision FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL", edit.id);
        if (goal?.revision !== edit.revision) throw new CommandRejected("stale_revision", "The goal changed. Reopen its settings.", 409);
        if (edit.kind === "learning.review_intervals") {
          db.run("UPDATE study_goals SET review_intervals_json = ?, revision = revision + 1 WHERE lesson_id = ?", JSON.stringify(edit.intervals), edit.id);
        } else if (edit.kind === "learning.goal_delete") {
          db.run("UPDATE study_goals SET deleted_at = ?, archived_at = COALESCE(archived_at, ?), revision = revision + 1 WHERE lesson_id = ?", at, at, edit.id);
        } else {
          db.run("UPDATE study_goals SET archived_at = ?, revision = revision + 1 WHERE lesson_id = ?", edit.archived ? at : null, edit.id);
        }
      }
    }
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
    parts.push(...teachingPreferences(this.store.db));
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
    const topic = activeTopic ?? (context?.topics.length === 1 ? context.topics[0] : null);
    const topicFocus = topic && !this.store.db.get("SELECT 1 FROM topic_focus_lifecycle WHERE topic = ?", topic)
      ? `topic:${topic}` : null;
    const lessonFocus = lessonId ? `lesson:${lessonId}` : null;
    const study = lessonId && this.store.db.get(
      `SELECT lesson_id AS goal_id FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL
       UNION ALL SELECT s.goal_id FROM study_sessions s JOIN study_goals g ON g.lesson_id = s.goal_id
       WHERE s.lesson_id = ? AND g.deleted_at IS NULL LIMIT 1`, lessonId, lessonId,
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
    if (message.purpose || message.selection || message.freeformQuestion || Object.keys(args).length !== 2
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

  focusSharing(goalId: string) {
    const settings = this.focusRows()[`study:${goalId}`];
    return {
      activePromptId: settings?.promptId ?? this.defaultPromptId(),
      guidance: settings?.override.trim() ? settings.override : undefined,
      prompts: this.prompts().map(({ id, current: { title, text } }) => ({ id, title, text })),
    };
  }

  importGuidanceIn(goalId: string, share: StudyShare): void {
    const prompts = sharedStudyPrompts(share).map((prompt) => ({ ...prompt, id: newId("prompt") }));
    const active = share.version === 2 ? share.activePrompt : 0;
    const promptId = active === undefined ? null : prompts[active]?.id ?? null;
    if (prompts.length) this.applyIn({
      kind: "prompt.import", commandId: newId("settings"), expectedSequence: this.sequence,
      prompts,
    }, []);
    if (promptId || share.guidance) this.setFocusIn(`study:${goalId}`, promptId, share.guidance ?? "");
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

  apply(command: SettingsCommand, models: CatalogModel[], afterEdit?: () => void): SettingsReceipt {
    return this.store.db.write(() => {
      const receipt = this.applyIn(command, models);
      afterEdit?.();
      return receipt;
    });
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
      case "learning.preference":
      case "learning.pace":
      case "learning.pace_revert":
      case "learning.topic_reset":
      case "learning.observation_edit":
      case "learning.observation_revert":
      case "learning.lesson_archive":
      case "learning.focus_archive":
      case "learning.focus_delete":
      case "learning.goal_archive":
      case "learning.goal_delete":
      case "learning.review_intervals":
        this.applyLearning(edit, at);
        break;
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
