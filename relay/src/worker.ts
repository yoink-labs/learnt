import { clearSession, logout, passkey, session } from "./account";
import { HttpError, isId, json } from "./http";
import { beginAccountDeletion, createEnrollment, deviceChallenge, deviceProof, enrollDevice, finishAccountDeletion, listDevices, redeemTicket, registerDevice, revokeDevice } from "./registry";
import type { Env } from "./relay";
import { accountPage } from "./page";
import { browserScript } from "./browser-script.generated";

export { HostRelay } from "./relay";

async function relayRequest(env: Env, hostId: string, deviceId: string | null, request: Request) {
  const url = new URL("https://relay.internal/");
  url.searchParams.set("host", hostId);
  if (deviceId) url.searchParams.set("device", deviceId);
  const stub = env.HOST_RELAY.getByName(hostId);
  const headers = new Headers();
  if (request.method === "GET") headers.set("Upgrade", "websocket");
  return stub.fetch(new Request(url, { method: request.method, headers }));
}

async function serve(request: Request, env: Env): Promise<Response> {
  const origin = new URL(env.ACCOUNT_ORIGIN);
  const url = new URL(request.url);
  if (url.origin !== origin.origin) throw new HttpError(421, "Use the configured relay origin");
  const { method } = request;
  const { pathname } = url;
  if (pathname === "/health" && method === "GET") {
    await env.DB.prepare("SELECT deleting FROM accounts LIMIT 0").all();
    return json({ status: "ok" });
  }
  const native = pathname.startsWith("/api/native/");
  const requestOrigin = request.headers.get("Origin");
  if (method !== "GET" && requestOrigin !== origin.origin && !(native && requestOrigin === null)) {
    throw new HttpError(403, "Same-origin request required");
  }
  if (method === "GET" && (pathname === "/" || pathname === "/account.js")) {
    return new Response(pathname === "/" ? accountPage : browserScript, {
      headers: {
        "Content-Type": pathname === "/" ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      },
    });
  }
  if (method === "GET" && pathname === "/api/relay") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      throw new HttpError(426, "WebSocket upgrade required");
    }
    const browserOrigin = request.headers.get("Origin");
    if (browserOrigin && browserOrigin !== origin.origin) throw new HttpError(403, "Unknown relay origin");
    const { host_id, device_id } = await redeemTicket(env.DB, request);
    return relayRequest(env, host_id, device_id, request);
  }
  const ceremony = pathname.match(/^\/api\/passkeys\/(register|login)\/(options|verify)$/);
  if (method === "POST" && ceremony) {
    const allowed = await env.AUTH_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") ?? "local" });
    if (!allowed.success) throw new HttpError(429, "Too many passkey requests. Try again shortly.");
    return passkey(env.DB, request, origin, ceremony[1] === "register" ? "register" : "login", ceremony[2]!);
  }
  if (method === "POST" && pathname === "/api/logout") return logout(env.DB, request);

  if (method === "POST" && native) {
    const allowed = await env.AUTH_LIMIT.limit({ key: `native:${request.headers.get("CF-Connecting-IP") ?? "local"}` });
    if (!allowed.success) throw new HttpError(429, "Too many device requests. Try again shortly.");
    if (pathname === "/api/native/enroll") return enrollDevice(env.DB, request);
    const operation = pathname.match(/^\/api\/native\/devices\/([^/]+)\/(challenge|proof)$/);
    const id = operation?.[1];
    if (isId(id)) return operation?.[2] === "challenge"
      ? deviceChallenge(env.DB, null, id, request)
      : deviceProof(env.DB, null, id, request);
    throw new HttpError(404, "Unknown device operation");
  }

  const current = await session(env.DB, request);
  if (method === "GET" && pathname === "/api/session") return json({ signedIn: Boolean(current) });
  if (!current) throw new HttpError(401, "Sign in with a passkey");
  if (method === "DELETE" && pathname === "/api/account") {
    const hosts = await beginAccountDeletion(env.DB, current);
    await closeRoutes(env, hosts, null);
    await finishAccountDeletion(env.DB, current);
    return clearSession();
  }
  if (method === "GET" && pathname === "/api/devices") return listDevices(env.DB, current);
  if (current.deleting) throw new HttpError(409, "Account deletion is pending. Retry deleting the account.");
  if (method === "POST" && pathname === "/api/enrollments") return createEnrollment(env.DB, current, request);
  if (method === "POST" && pathname === "/api/devices") return registerDevice(env.DB, current, request);

  const devicePath = pathname.match(/^\/api\/devices\/([^/]+)(?:\/(challenge|proof))?$/);
  const id = devicePath?.[1];
  if (isId(id)) {
    if (method === "POST" && devicePath?.[2] === "challenge") return deviceChallenge(env.DB, current, id, request);
    if (method === "POST" && devicePath?.[2] === "proof") return deviceProof(env.DB, current, id, request);
    if (method === "DELETE" && !devicePath?.[2]) {
      await closeRoutes(env, await revokeDevice(env.DB, current, id), id);
      return json({ revoked: true });
    }
  }
  throw new HttpError(404, "Unknown relay operation");
}

async function closeRoutes(env: Env, hosts: string[], deviceId: string | null) {
  const results = await Promise.allSettled(hosts.map((id) =>
    relayRequest(env, id, deviceId, new Request("https://relay.internal", { method: "DELETE" }))));
  if (results.some((result) => result.status === "rejected" || !result.value.ok)) {
    throw new HttpError(503, "Retry closing relay connections");
  }
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      return await serve(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      // Errors can carry credential or request data. Keep the public response and logs generic.
      return json({ error: "Relay service unavailable" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
