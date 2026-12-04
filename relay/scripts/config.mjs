export const development = {
  worker: "learnt-relay-development",
  database: "learnt-relay-development",
  databaseId: "b7180ef5-41ba-4d04-90a1-e59ac280cad0",
  origin: "https://learnt-relay-development.yoinklabs.workers.dev",
  rateLimitId: "1040",
};

export function configuration(target) {
  if (target === "development") return development;
  if (target !== "production") throw new Error("Choose development or production");
  const databaseId = process.env.LEARNT_RELAY_PRODUCTION_DATABASE_ID;
  const subdomain = process.env.LEARNT_RELAY_PRODUCTION_WORKERS_SUBDOMAIN;
  if (!databaseId || databaseId === development.databaseId || !subdomain || !/^[a-z0-9-]+$/.test(subdomain)) {
    throw new Error("Set a separate production D1 database ID and Workers subdomain");
  }
  return {
    worker: "learnt-relay-production", database: "learnt-relay-production", databaseId,
    origin: `https://learnt-relay-production.${subdomain}.workers.dev`, rateLimitId: "1041",
  };
}

export const compatibilityDate = "2026-07-30";
export const migrationTag = "host-relay-v1";

export function workerMetadata(config, currentTag) {
  if (currentTag && currentTag !== migrationTag) throw new Error("Unexpected Durable Object migration tag");
  return {
    main_module: "worker.mjs",
    compatibility_date: compatibilityDate,
    observability: { enabled: false },
    logpush: false,
    tail_consumers: [],
    bindings: [
      { name: "DB", type: "d1", database_id: config.databaseId },
      { name: "HOST_RELAY", type: "durable_object_namespace", class_name: "HostRelay" },
      { name: "ACCOUNT_ORIGIN", type: "plain_text", text: config.origin },
      { name: "AUTH_LIMIT", type: "ratelimit", namespace_id: config.rateLimitId, simple: { limit: 30, period: 60 } },
    ],
    ...(currentTag ? {} : { migrations: { new_tag: migrationTag, new_sqlite_classes: ["HostRelay"] } }),
  };
}
