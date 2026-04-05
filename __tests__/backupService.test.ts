import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBackupService } from "../worker/services/backupService";

const mockPersistedData = {
  teams: [
    { id: "team-1", name: "Alpha", members: [] },
    { id: "team-2", name: "Beta", members: [] }
  ],
  meta: { revision: 1, updatedAt: "2025-01-01T00:00:00.000Z" },
  resetTokens: [],
  orphanedFeedbacks: []
};

const createMockDataStore = () => ({
  loadPersistedData: vi.fn().mockResolvedValue(mockPersistedData),
  savePersistedData: vi.fn().mockResolvedValue(mockPersistedData),
  saveBackup: vi.fn().mockResolvedValue(undefined),
  listBackups: vi.fn().mockResolvedValue([]),
  getBackupData: vi.fn().mockResolvedValue(null),
  deleteBackup: vi.fn().mockResolvedValue(false),
  updateBackup: vi.fn().mockResolvedValue(null),
  getRecentStartupBackup: vi.fn().mockResolvedValue(null),
  purgeOldBackups: vi.fn().mockResolvedValue(0)
});

const createMockBucket = () => {
  const store = new Map<string, Uint8Array>();
  return {
    put: vi.fn(async (key: string, value: Uint8Array) => {
      store.set(key, value);
    }),
    get: vi.fn(async (key: string) => {
      const value = store.get(key);
      if (!value) return null;
      return {
        arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
      };
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    })
  };
};

describe("Backup Service (Workers)", () => {
  let dataStore: ReturnType<typeof createMockDataStore>;
  let backups: ReturnType<typeof createMockBucket>;
  let env: any;

  beforeEach(() => {
    dataStore = createMockDataStore();
    backups = createMockBucket();
    env = {
      BACKUPS: backups,
      BACKUP_ENABLED: "true",
      BACKUP_INTERVAL_HOURS: "24",
      BACKUP_MAX_COUNT: "3",
      BACKUP_ON_STARTUP: "true"
    };
  });

  it("creates a manual backup and stores metadata + R2 object", async () => {
    const service = createBackupService({ dataStore, env });
    const entry = await service.createBackup("manual", "checkpoint");

    expect(entry).toBeTruthy();
    expect(entry.type).toBe("manual");
    expect(entry.label).toBe("checkpoint");
    expect(entry.teamCount).toBe(2);
    expect(entry.sizeBytes).toBeGreaterThan(0);
    expect(dataStore.saveBackup).toHaveBeenCalledOnce();
    expect(backups.put).toHaveBeenCalledOnce();
  });

  it("returns backup config from worker env settings", () => {
    const service = createBackupService({ dataStore, env });
    expect(service.getBackupConfig()).toEqual({
      enabled: true,
      intervalHours: 24,
      maxCount: 3,
      onStartup: true,
      backupDir: "r2://retrogemini-backups"
    });
  });

  it("restores backup data into persisted store", async () => {
    const encoded = new TextEncoder().encode(JSON.stringify(mockPersistedData));
    dataStore.getBackupData.mockResolvedValue({
      filename: "retrogemini-backup-test.json.gz",
      data: encoded
    });
    const service = createBackupService({ dataStore, env });

    const result = await service.restoreFromBackup("backup-1");
    expect(result).toEqual({
      id: "backup-1",
      filename: "retrogemini-backup-test.json.gz"
    });
    expect(dataStore.savePersistedData).toHaveBeenCalledWith(
      expect.objectContaining({ teams: expect.any(Array) })
    );
  });

  it("creates startup backup only when dedup check is clear", async () => {
    const service = createBackupService({ dataStore, env });
    const first = await service.createStartupBackup();
    expect(first?.type).toBe("startup");

    dataStore.getRecentStartupBackup.mockResolvedValueOnce({ id: "existing-startup" });
    const second = await service.createStartupBackup();
    expect(second).toBeNull();
  });
});
