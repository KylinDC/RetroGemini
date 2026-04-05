import { DurableObject } from "cloudflare:workers";

type ClientInfo = {
  userId: string;
  userName: string;
  sessionId: string;
};

type Env = {
  DB: D1Database;
};

export class SessionRoom extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected websocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // acceptWebSocket enables Hibernation — DO can be evicted between messages.
    // In-memory state (plain class fields) is NOT preserved across hibernation.
    // All per-socket state must be stored via serializeAttachment().
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      const data = JSON.parse(
        typeof message === "string" ? message : new TextDecoder().decode(message)
      );

      if (data.type === "join-session") {
        const { sessionId, userId, userName } = data.payload;
        // Persist client info on the WebSocket itself — survives DO hibernation.
        socket.serializeAttachment({ sessionId, userId, userName } satisfies ClientInfo);

        const persisted = await this.loadSessionState(sessionId);
        if (persisted) {
          socket.send(JSON.stringify({ type: "session-update", payload: persisted }));
        }
        this.broadcast("member-joined", { userId, userName }, socket);
        this.broadcastRoster(sessionId);
        await this.persistPresence(sessionId);
        return;
      }

      // All subsequent messages require the client to have joined first.
      const clientInfo = socket.deserializeAttachment() as ClientInfo | null;
      if (!clientInfo) return;

      if (data.type === "leave-session") {
        socket.serializeAttachment(null);
        this.broadcast("member-left", { userId: clientInfo.userId, userName: clientInfo.userName }, socket);
        this.broadcastRoster(clientInfo.sessionId);
        await this.persistPresence(clientInfo.sessionId);
        return;
      }

      if (data.type === "update-session") {
        const saved = await this.saveSessionState(clientInfo.sessionId, data.payload);
        this.broadcast("session-update", saved, socket);
      }
    } catch {
      // Ignore malformed messages to keep the room healthy.
    }
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    const clientInfo = socket.deserializeAttachment() as ClientInfo | null;
    if (!clientInfo) return;
    socket.serializeAttachment(null);
    this.broadcast("member-left", { userId: clientInfo.userId, userName: clientInfo.userName }, socket);
    this.broadcastRoster(clientInfo.sessionId);
    await this.persistPresence(clientInfo.sessionId);
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    const clientInfo = socket.deserializeAttachment() as ClientInfo | null;
    if (!clientInfo) return;
    socket.serializeAttachment(null);
    this.broadcast("member-left", { userId: clientInfo.userId, userName: clientInfo.userName }, socket);
    this.broadcastRoster(clientInfo.sessionId);
    await this.persistPresence(clientInfo.sessionId);
  }

  // Use ctx.getWebSockets() — returns all WebSockets even after hibernation wakeup.
  private broadcast(type: string, payload: unknown, except?: WebSocket) {
    const message = JSON.stringify({ type, payload });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(message);
      } catch {
        // Ignore stale sockets.
      }
    }
  }

  private broadcastRoster(sessionId: string) {
    const roster = this.ctx
      .getWebSockets()
      .map((ws) => ws.deserializeAttachment() as ClientInfo | null)
      .filter((info): info is ClientInfo => !!info && info.sessionId === sessionId)
      .map((info) => ({ id: info.userId, name: info.userName }));

    const message = JSON.stringify({ type: "member-roster", payload: roster });
    for (const ws of this.ctx.getWebSockets()) {
      const info = ws.deserializeAttachment() as ClientInfo | null;
      if (!info || info.sessionId !== sessionId) continue;
      try {
        ws.send(message);
      } catch {
        // Ignore stale sockets.
      }
    }
  }

  private async loadSessionState(sessionId: string) {
    const row = await this.env.DB.prepare("SELECT value FROM kv_store WHERE key = ?")
      .bind(`session:${sessionId}`)
      .first<{ value: string }>();
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  private async saveSessionState(sessionId: string, sessionData: Record<string, unknown>) {
    const currentRev = Number((sessionData as { _rev?: number })._rev ?? 0);
    const payload = {
      ...sessionData,
      _rev: currentRev + 1,
      _updatedAt: new Date().toISOString()
    };
    await this.env.DB.prepare(
      `INSERT INTO kv_store (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = datetime('now')`
    )
      .bind(`session:${sessionId}`, JSON.stringify(payload))
      .run();
    return payload;
  }

  private async persistPresence(sessionId: string) {
    const participants = this.ctx
      .getWebSockets()
      .map((ws) => ws.deserializeAttachment() as ClientInfo | null)
      .filter((info): info is ClientInfo => !!info && info.sessionId === sessionId)
      .map((info) => ({ id: info.userId, name: info.userName }));

    if (participants.length === 0) {
      await this.env.DB.prepare("DELETE FROM kv_store WHERE key = ?")
        .bind(`session-presence:${sessionId}`)
        .run();
      return;
    }

    const payload = {
      sessionId,
      participants,
      updatedAt: new Date().toISOString()
    };
    await this.env.DB.prepare(
      `INSERT INTO kv_store (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = datetime('now')`
    )
      .bind(`session-presence:${sessionId}`, JSON.stringify(payload))
      .run();
  }
}
