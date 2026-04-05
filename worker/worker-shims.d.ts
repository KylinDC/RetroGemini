declare module "cloudflare:workers" {
  export class DurableObject<Env = unknown> {
    protected ctx: any;
    protected env: Env;
    constructor(ctx: any, env: Env);
  }
}

type Fetcher = {
  fetch(request: RequestInfo | URL, init?: RequestInit): Promise<Response>;
};

type D1PreparedStatement = {
  bind(...args: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number } }>;
};

type D1Database = {
  prepare(query: string): D1PreparedStatement;
};

type DurableObjectNamespace<T = unknown> = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

type R2ObjectBody = {
  arrayBuffer(): Promise<ArrayBuffer>;
};

type R2Bucket = {
  put(key: string, value: ArrayBuffer | ArrayBufferView | string): Promise<void>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string): Promise<void>;
};

type KVNamespace = {
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }>;
};

type ExecutionContext = {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException: () => void;
  props: Record<string, unknown>;
};

type ScheduledEvent = unknown;

declare class WebSocketPair {
  0: WebSocket;
  1: WebSocket;
}

// Cloudflare Workers WebSocket Hibernation API extensions.
// These methods exist on the server-side WebSocket returned by acceptWebSocket().
interface WebSocket {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

interface ResponseInit {
  webSocket?: WebSocket;
}
