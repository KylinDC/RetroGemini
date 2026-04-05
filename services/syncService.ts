import { RetroSession, HealthCheckSession } from '../types';

type SyncedSession = RetroSession | HealthCheckSession;
type SessionUpdateCallback = (session: SyncedSession) => void;
type MemberEventCallback = (data: { userId: string; userName: string }) => void;
type RosterEventCallback = (data: { id: string; name: string }[]) => void;

class SyncService {
  private socket: WebSocket | null = null;
  private isSocketConnected = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private sessionUpdateCallbacks: SessionUpdateCallback[] = [];
  private memberJoinedCallbacks: MemberEventCallback[] = [];
  private memberLeftCallbacks: MemberEventCallback[] = [];
  private rosterCallbacks: RosterEventCallback[] = [];
  private currentSessionId: string | null = null;
  private currentUserId: string | null = null;
  private currentUserName: string | null = null;
  private pendingJoin: { sessionId: string; userId: string; userName: string } | null = null;
  private connectionPromise: Promise<void> | null = null;
  private queuedSession: SyncedSession | null = null;

  connect(): Promise<void> {
    if (this.isSocketConnected) {
      return Promise.resolve();
    }

    if (this.connectionPromise) {
      return this.connectionPromise;
    }

    const envUrl = (import.meta as any)?.env?.VITE_SYNC_SERVER_URL as string | undefined;
    const baseUrl = envUrl || window.location.origin;
    const wsBase = baseUrl.replace(/^http/, 'ws').replace(/\/+$/, '');
    const url = this.currentSessionId
      ? `${wsBase}/ws/session/${encodeURIComponent(this.currentSessionId)}`
      : `${wsBase}/ws/session/global`;
    console.log('[SyncService] Connecting to:', url);

    this.socket = new WebSocket(url);

    this.connectionPromise = new Promise((resolve) => {
      this.socket!.addEventListener('open', () => {
        this.isSocketConnected = true;
        this.reconnectAttempts = 0;
        console.log('[SyncService] Connected to sync server');

        // Process pending join if any
        if (this.pendingJoin) {
          console.log('[SyncService] Processing pending join:', this.pendingJoin);
          this.sendMessage('join-session', this.pendingJoin);
          this.pendingJoin = null;
        } else if (this.currentSessionId && this.currentUserId && this.currentUserName) {
          // Auto-rejoin session after reconnection (e.g., after pod restart during rolling update)
          console.log('[SyncService] Reconnected - auto-rejoining session:', this.currentSessionId);
          this.sendMessage('join-session', {
            sessionId: this.currentSessionId,
            userId: this.currentUserId,
            userName: this.currentUserName
          });
        }

        // Flush any queued session update
        if (this.queuedSession) {
          console.log('[SyncService] Flushing queued session update');
          this.sendMessage('update-session', this.queuedSession);
          this.queuedSession = null;
        }

        resolve();
      });
    });

    this.socket.addEventListener('message', (event) => {
      try {
        const parsed = JSON.parse(event.data);
        const { type, payload } = parsed || {};
        if (type === 'session-update') {
          this.sessionUpdateCallbacks.forEach(cb => cb(payload as SyncedSession));
        } else if (type === 'member-joined') {
          this.memberJoinedCallbacks.forEach(cb => cb(payload as { userId: string; userName: string }));
        } else if (type === 'member-left') {
          this.memberLeftCallbacks.forEach(cb => cb(payload as { userId: string; userName: string }));
        } else if (type === 'member-roster') {
          this.rosterCallbacks.forEach(cb => cb(payload as { id: string; name: string }[]));
        }
      } catch (error) {
        console.error('[SyncService] Invalid message payload:', error);
      }
    });

    this.socket.addEventListener('close', () => {
      console.log('[SyncService] Disconnected from sync server');
      this.isSocketConnected = false;
      this.connectionPromise = null;
      this.scheduleReconnect();
    });

    this.socket.addEventListener('error', (error) => {
      console.error('[SyncService] Connection error:', error);
    });

    return this.connectionPromise;
  }

  private sendMessage(type: string, payload?: unknown) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type, payload }));
  }

  private scheduleReconnect() {
    if (!this.currentSessionId) return;
    if (this.reconnectAttempts >= 10) return;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 15000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  disconnect() {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
      this.connectionPromise = null;
      this.isSocketConnected = false;
    }
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  joinSession(sessionId: string, userId: string, userName: string) {
    if (this.currentSessionId && this.currentSessionId !== sessionId) {
      this.leaveSession();
    }

    this.currentSessionId = sessionId;
    this.currentUserId = userId;
    this.currentUserName = userName;

    const joinData = { sessionId, userId, userName };

    if (this.isSocketConnected) {
      console.log('[SyncService] Emitting join-session:', joinData);
      this.sendMessage('join-session', joinData);
      return;
    }

    console.log('[SyncService] Socket not connected, queuing join:', joinData);
    this.pendingJoin = joinData;
    // Ensure a connection attempt is in flight
    this.connect();
  }

  leaveSession() {
    const sessionId = this.currentSessionId;
    if (!sessionId) return;

    if (this.isSocketConnected) {
      this.sendMessage('leave-session', { sessionId });
    }

    if (this.pendingJoin?.sessionId === sessionId) {
      this.pendingJoin = null;
    }

    this.currentSessionId = null;
    this.currentUserId = null;
    this.currentUserName = null;
  }

  updateSession(session: SyncedSession) {
    // If not connected yet, queue the latest session and ensure a connection attempt
    if (!this.isSocketConnected) {
      console.warn('[SyncService] Cannot update session - not connected. Queuing update.');
      this.queuedSession = session;
      this.connect();
      return;
    }

    console.log('[SyncService] Broadcasting session update, phase:', session.phase);
    this.queuedSession = null;
    this.sendMessage('update-session', session);
  }

  onSessionUpdate(callback: SessionUpdateCallback) {
    this.sessionUpdateCallbacks.push(callback);
    return () => {
      this.sessionUpdateCallbacks = this.sessionUpdateCallbacks.filter(cb => cb !== callback);
    };
  }

  onMemberJoined(callback: MemberEventCallback) {
    this.memberJoinedCallbacks.push(callback);
    return () => {
      this.memberJoinedCallbacks = this.memberJoinedCallbacks.filter(cb => cb !== callback);
    };
  }

  onMemberLeft(callback: MemberEventCallback) {
    this.memberLeftCallbacks.push(callback);
    return () => {
      this.memberLeftCallbacks = this.memberLeftCallbacks.filter(cb => cb !== callback);
    };
  }

  onRoster(callback: RosterEventCallback) {
    this.rosterCallbacks.push(callback);
    return () => {
      this.rosterCallbacks = this.rosterCallbacks.filter(cb => cb !== callback);
    };
  }

  isConnected() {
    return this.isSocketConnected;
  }

  getCurrentSessionId() {
    return this.currentSessionId;
  }
}

export const syncService = new SyncService();
