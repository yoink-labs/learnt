import { DurableObject } from "cloudflare:workers";
import { encode, isId } from "./http";
import { activeRoute, canForward, protocol } from "./registry";

export type Env = {
  DB: D1Database;
  HOST_RELAY: DurableObjectNamespace<HostRelay>;
  ACCOUNT_ORIGIN: string;
  AUTH_LIMIT: { limit(input: { key: string }): Promise<{ success: boolean }> };
};

const idBytes = 36;
const maxFrameBytes = 256 * 1024;
const hostRouteDisabled = 4004;

export class HostRelay extends DurableObject<Env> {
  private readonly pendingFrames = new WeakMap<WebSocket, Promise<void>>();

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const hostId = url.searchParams.get("host");
    const deviceId = url.searchParams.get("device");
    if (!isId(hostId)) return new Response(null, { status: 400 });
    if (request.method === "DELETE") {
      const sockets = isId(deviceId) && deviceId !== hostId
        ? this.ctx.getWebSockets(deviceId) : this.ctx.getWebSockets();
      for (const socket of sockets) socket.close(4003, "Device revoked");
      return new Response(null, { status: 204 });
    }
    if (!isId(deviceId) || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 400 });
    }

    // Serialize the final D1 check and socket acceptance with closing a revoked route.
    return this.ctx.blockConcurrencyWhile(async () => {
      const route = await activeRoute(this.env.DB, hostId, deviceId);
      if (!route) return new Response(null, { status: 403 });
      if (route.role === "host") {
        await this.env.DB.prepare("UPDATE devices SET last_connected_at = ? WHERE id = ? AND revoked_at IS NULL")
          .bind(Date.now(), hostId).run();
      } else if (!this.ctx.getWebSockets("host").some((socket) => socket.readyState === WebSocket.OPEN)) {
        return new Response(null, { status: 503 });
      }
      for (const old of this.ctx.getWebSockets(deviceId)) old.close(4001, "Connection replaced");
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [deviceId, route.role]);
      pair[1].serializeAttachment({ deviceId, role: route.role });
      return new Response(null, {
        status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": protocol },
      });
    });
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    // D1 reads may finish out of order. Preserve each sender's WebSocket frame order.
    const previous = this.pendingFrames.get(socket) ?? Promise.resolve();
    const pending = previous.then(() => this.forwardFrame(socket, message));
    this.pendingFrames.set(socket, pending);
    try {
      await pending;
    } finally {
      if (this.pendingFrames.get(socket) === pending) this.pendingFrames.delete(socket);
    }
  }

  private async forwardFrame(socket: WebSocket, message: string | ArrayBuffer) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (typeof message === "string") {
      socket.close(1003, "Binary encrypted frames only");
      return;
    }
    const { role, deviceId } = socket.deserializeAttachment() as { role: string; deviceId: string };
    const frame = new Uint8Array(message);
    const overhead = role === "host" ? idBytes : 0;
    if (frame.length <= overhead || frame.length > maxFrameBytes + overhead) {
      socket.close(1009, "Invalid frame size");
      return;
    }
    // A failed disconnect can leave sockets open after account deletion starts.
    const authorized = await canForward(this.env.DB, deviceId).catch(() => null);
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!authorized) {
      socket.close(authorized === null ? 1011 : 4003, "Relay unavailable");
      return;
    }
    if (role === "host") {
      const recipient = new TextDecoder().decode(frame.subarray(0, idBytes));
      if (!isId(recipient) || recipient === deviceId) return;
      this.send(recipient, frame.subarray(idBytes));
    } else {
      const envelope = new Uint8Array(idBytes + frame.length);
      envelope.set(encode(deviceId));
      envelope.set(frame, idBytes);
      this.send("host", envelope);
    }
  }

  private send(tag: string, frame: Uint8Array) {
    const socket = this.ctx.getWebSockets(tag).find((peer) => peer.readyState === WebSocket.OPEN);
    if (socket) socket.send(frame);
  }

  override webSocketClose(socket: WebSocket, code: number) {
    if (code === 1005 || code === 1006 || code === 1015) socket.close();
    else socket.close(code);
    const attachment = socket.deserializeAttachment() as { role: string } | null;
    // Wake phones as soon as the Mac disables relay, even if its last encrypted frame is in flight.
    if (code !== hostRouteDisabled || attachment?.role !== "host" || this.ctx.getWebSockets("host")
      .some((host) => host !== socket && host.readyState === WebSocket.OPEN)) return;
    for (const client of this.ctx.getWebSockets("client")) {
      if (client.readyState === WebSocket.OPEN) client.close(1012, "Mac disconnected from the relay");
    }
  }
}
