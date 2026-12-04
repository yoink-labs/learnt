const encoder = new TextEncoder();

export const encode = (value: string) => encoder.encode(value);
export const base64url = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const fromBase64url = (value: string) => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (byte) => byte.charCodeAt(0));
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const isToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export const digest = async (value: string) =>
  base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(value))));

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function json(value: unknown, status = 200, headers?: Headers) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return Response.json(value, { status, headers: responseHeaders });
}

export function cookie(request: Request, name: string) {
  return request.headers.get("Cookie")?.split(";").map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function setCookie(headers: Headers, name: string, value: string, seconds: number) {
  headers.append("Set-Cookie", `${name}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${seconds}`);
}

export async function body(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("Content-Type")?.split(";")[0] !== "application/json" || !request.body) {
    throw new HttpError(415, "Expected JSON");
  }
  const maxBytes = 16 * 1024;
  const buffer = new Uint8Array(maxBytes);
  const reader = request.body.getReader();
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.byteLength > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, "Request is too large");
    }
    buffer.set(value, length);
    length += value.byteLength;
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(buffer.subarray(0, length)));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Return the same error for malformed JSON and unexpected JSON types.
  }
  throw new HttpError(400, "Invalid JSON");
}
