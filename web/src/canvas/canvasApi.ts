/** Canvas calls to the host. Object commands need the 409 body (`current`), so they don't go through api.command. */
import {
  API_PREFIX,
  type ApiError,
  type CanvasObject,
  type CommandReceipt,
  type ObjectCommand,
  type ObjectCommandResult,
  type SaveViewStateRequest,
  type ViewState,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";

/** The host rejected an edit as stale (or the object's deleted state changed); `current` is its latest object. */
export class ConflictError extends HttpError {
  constructor(
    code: string,
    message: string,
    readonly current: CanvasObject,
  ) {
    super(409, code, message);
  }
}

const lessonPath = (lessonId: string) => `${API_PREFIX}/lessons/${encodeURIComponent(lessonId)}`;

async function send<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...init.headers } });
  } catch {
    throw new HttpError(0, "network", "Can't reach the learnt host.");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    const err = body?.error;
    if (res.status === 409 && err?.current) throw new ConflictError(err.code, err.message, err.current);
    throw new HttpError(res.status, err?.code ?? "http_error", err?.message ?? res.statusText);
  }
  return (await res.json()) as T;
}

export const canvasApi = {
  command: (lessonId: string, command: ObjectCommand) =>
    send<CommandReceipt<ObjectCommandResult>>(`${lessonPath(lessonId)}/commands`, { method: "POST", body: JSON.stringify(command) }),
  view: (lessonId: string, clientId: string) =>
    send<{ view: ViewState | null }>(`${lessonPath(lessonId)}/views/${encodeURIComponent(clientId)}`, { method: "GET" }),
  saveView: (lessonId: string, clientId: string, body: SaveViewStateRequest, keepalive = false) =>
    send<{ view: ViewState }>(`${lessonPath(lessonId)}/views/${encodeURIComponent(clientId)}`, {
      method: "PUT",
      body: JSON.stringify(body),
      keepalive,
    }),
};

/** One ID per browser profile: view state is kept per client and lesson. */
export function clientId(storage: Pick<Storage, "getItem" | "setItem"> = localStorage): string {
  const key = "learnt:clientId";
  let id = storage.getItem(key);
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) {
    id = `web_${crypto.randomUUID().replaceAll("-", "")}`;
    storage.setItem(key, id);
  }
  return id;
}
