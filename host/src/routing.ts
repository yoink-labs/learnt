import { consultantChoices, type CatalogModel, type HandoffReason, type RoutedModel, type TutorRouting } from "@learnt/protocol";
import type { Store } from "./store.ts";
import { CommandRejected, canonicalJson, newId } from "./store.ts";

export interface RoutingConfig {
  routing: TutorRouting;
  routingVersion: string;
}

export class TutorRouter {
  constructor(private readonly store: Store) {}

  config(): RoutingConfig | null {
    const row = this.store.db.get("SELECT * FROM tutor_routing WHERE adapter = ?", this.store.adapter);
    return row ? { routing: JSON.parse(String(row.config_json)), routingVersion: String(row.version) } : null;
  }

  validate(routing: TutorRouting, catalog: CatalogModel[]): void {
    const models = new Map(catalog.map((model) => [model.id, model]));
    const previous = this.config()?.routing;
    const invalid = (message: string): never => { throw new CommandRejected("bad_request", message, 400); };
    if (routing.backgroundModel && routing.backgroundModel !== previous?.backgroundModel && !models.has(routing.backgroundModel)) invalid("Choose an available background model.");
    const consultants = consultantChoices(routing);
    const priorConsultants = previous && consultantChoices(previous);
    const seen = { tutor: new Set<string>(), consultant: new Set<string>() };
    if (!routing.tutors.length && (consultants.length || routing.backgroundModel)) invalid("Choose an active tutor before choosing a consultant.");
    for (const [role, choice] of [
      ...routing.tutors.map((choice) => ["tutor", choice] as const),
      ...consultants.map((choice) => ["consultant", choice] as const),
    ]) {
      const model = models.get(choice.modelId);
      const old = role === "tutor" ? previous?.tutors.find((item) => item.modelId === choice.modelId) : priorConsultants?.find((item) => item.modelId === choice.modelId);
      if (old?.modelId !== choice.modelId || old.effort !== choice.effort) {
        if (!model || (role === "tutor" && !model.classroom)) invalid("Choose a model available for that role on this Mac.");
        if (choice.effort !== null && !model?.efforts.includes(choice.effort)) invalid("Choose an effort supported by that model.");
      }
      if (seen[role].has(choice.modelId)) invalid("Each model can appear once in each role.");
      seen[role].add(choice.modelId);
    }
  }

  /** Write from the same transaction as the Settings command and its receipt. */
  save(routing: TutorRouting): RoutingConfig | null {
    if (!routing.tutors.length) {
      this.store.db.run("DELETE FROM tutor_routing WHERE adapter = ?", this.store.adapter);
      return null;
    }
    const previous = this.config();
    if (previous && canonicalJson(previous.routing) === canonicalJson(routing)) return previous;
    const routingVersion = newId("route");
    this.store.db.run(
      "INSERT OR REPLACE INTO tutor_routing (adapter, version, config_json) VALUES (?, ?, ?)",
      this.store.adapter, routingVersion, JSON.stringify(routing),
    );
    return { routing, routingVersion };
  }

  active(lessonId: string, version: string): { modelId: string; contextId: string } | null {
    const row = this.store.db.get(
      "SELECT model_id, context_id FROM lesson_tutors WHERE lesson_id = ? AND adapter = ? AND config_version = ?",
      lessonId, this.store.adapter, version,
    );
    return row ? { modelId: String(row.model_id), contextId: String(row.context_id) } : null;
  }

  coolingDown(modelId: string): boolean {
    const row = this.store.db.get("SELECT reset_at FROM tutor_limits WHERE adapter = ? AND model_id = ?", this.store.adapter, modelId);
    return Date.parse(String(row?.reset_at)) > Date.now();
  }

  recordLimit(modelId: string, resetAt?: string): void {
    // A provider without a reset timestamp gets a short backoff. Explicit retry is available after it.
    const reset = resetAt && Date.parse(resetAt) > Date.now() ? resetAt : new Date(Date.now() + 60_000).toISOString();
    this.store.db.write(() => this.store.db.run(
      "INSERT OR REPLACE INTO tutor_limits (adapter, model_id, reset_at) VALUES (?, ?, ?)",
      this.store.adapter, modelId, reset,
    ));
  }
}

export function routedModel(model: CatalogModel | undefined, id: string): RoutedModel {
  return { id, label: model?.label ?? id, provider: model?.provider ?? "" };
}

export function fallbackReason(code: string, config: TutorRouting): HandoffReason | null {
  if (code === "rate_limited" || code === "budget_exceeded") return config.fallbackOnUsageLimit === false ? null : "usage_limit";
  if (code === "model_unavailable") return config.fallbackOnUnavailable === false ? null : "model_unavailable";
  if (code === "tutor_timeout") return config.fallbackOnTimeout ? "timeout" : null;
  if (code === "context_overflow") return config.fallbackOnContextOverflow ? "context_overflow" : null;
  if (config.fallbackOnProviderFailure && ["provider_auth", "provider_missing", "provider_busy", "provider_error", "network"].includes(code)) {
    return "provider_failure";
  }
  return null;
}
