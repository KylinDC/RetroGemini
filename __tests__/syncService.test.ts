import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event?: any) => void;

class MockWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  private listeners: Record<string, Listener[]> = {};

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners[type] = this.listeners[type] || [];
    this.listeners[type].push(listener);
  }

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.readyState = 3;
    this.dispatch('close');
  }

  dispatch(type: string, event?: any) {
    (this.listeners[type] || []).forEach((listener) => listener(event));
  }
}

const getLastSocket = () => MockWebSocket.instances[MockWebSocket.instances.length - 1];
const parseSent = (socket: MockWebSocket) => socket.sent.map((item) => JSON.parse(item));

describe('syncService', () => {
  let service: typeof import('../services/syncService').syncService;

  beforeEach(async () => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as any);
    vi.resetModules();
    service = (await import('../services/syncService')).syncService;
  });

  it('queues join when socket is not yet connected and flushes on connect', async () => {
    const joinPromise = service.connect();
    service.joinSession('s1', 'u1', 'Alice');
    const socket = getLastSocket();
    expect(socket.sent).toHaveLength(0);
    socket.readyState = MockWebSocket.OPEN;
    socket.dispatch('open');
    await joinPromise;
    expect(parseSent(socket)).toContainEqual({
      type: 'join-session',
      payload: { sessionId: 's1', userId: 'u1', userName: 'Alice' }
    });
  });

  it('broadcasts queued session update once connected', async () => {
    const session = { id: 's1', phase: 'DISCUSS', status: 'IN_PROGRESS' } as any;
    const connection = service.connect();
    const socket = getLastSocket();
    socket.readyState = MockWebSocket.OPEN;
    socket.dispatch('open');
    await connection;

    service.updateSession(session);
    expect(parseSent(socket)).toContainEqual({ type: 'update-session', payload: session });
  });

  it('registers and cleans callbacks for roster and member events', async () => {
    const connection = service.connect();
    const socket = getLastSocket();
    socket.readyState = MockWebSocket.OPEN;
    socket.dispatch('open');
    await connection;

    const joins: string[] = [];
    const leaves: string[] = [];
    const roster: string[][] = [];
    const stopJoin = service.onMemberJoined(({ userName }) => joins.push(userName));
    const stopLeft = service.onMemberLeft(({ userName }) => leaves.push(userName));
    const stopRoster = service.onRoster(data => roster.push(data.map(d => d.name)));

    socket.dispatch('message', { data: JSON.stringify({ type: 'member-joined', payload: { userName: 'Alice', userId: '1' } }) });
    socket.dispatch('message', { data: JSON.stringify({ type: 'member-left', payload: { userName: 'Bob', userId: '2' } }) });
    socket.dispatch('message', { data: JSON.stringify({ type: 'member-roster', payload: [{ id: '1', name: 'Alice' }] }) });

    expect(joins).toEqual(['Alice']);
    expect(leaves).toEqual(['Bob']);
    expect(roster).toEqual([['Alice']]);

    stopJoin();
    stopLeft();
    stopRoster();
    socket.dispatch('message', { data: JSON.stringify({ type: 'member-joined', payload: { userName: 'Ignored', userId: '3' } }) });
    expect(joins).toEqual(['Alice']);
  });

  it('handles leave and disconnect lifecycle', async () => {
    const connection = service.connect();
    const socket = getLastSocket();
    socket.readyState = MockWebSocket.OPEN;
    socket.dispatch('open');
    await connection;

    service.joinSession('s1', 'u1', 'Alice');
    expect(service.getCurrentSessionId()).toBe('s1');
    service.leaveSession();
    expect(parseSent(socket)).toContainEqual({ type: 'leave-session', payload: { sessionId: 's1' } });

    service.disconnect();
    expect(service.isConnected()).toBe(false);
  });
});
