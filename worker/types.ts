import type { DurableObject } from "cloudflare:workers";

export type WorkerEnv = {
  DB: D1Database;
  SESSION_ROOM: DurableObjectNamespace<DurableObject>;
  BACKUPS: R2Bucket;
  LOGS: KVNamespace;
  ASSETS: Fetcher;
  SUPER_ADMIN_PASSWORD?: string;
  EMAIL_API_KEY?: string;
  EMAIL_FROM?: string;
  BACKUP_ENABLED?: string;
  BACKUP_INTERVAL_HOURS?: string;
  BACKUP_MAX_COUNT?: string;
  BACKUP_ON_STARTUP?: string;
};

export type TeamIndex = Map<string, string>;

export type MetaData = {
  resetTokens: Array<{
    tokenHash: string;
    teamId: string;
    createdAt: number;
    expiresAt: number;
  }>;
  orphanedFeedbacks: unknown[];
};

export type BackupEntry = {
  id: string;
  filename: string;
  type: "auto" | "manual" | "startup";
  label?: string;
  createdAt: string;
  sizeBytes: number;
  teamCount: number;
  protected: boolean;
};
