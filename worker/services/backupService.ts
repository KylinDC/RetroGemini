import type { BackupEntry, WorkerEnv } from "../types";

const createBackupService = ({ dataStore, env }: { dataStore: any; env: WorkerEnv }) => {
  const BACKUP_ENABLED = env.BACKUP_ENABLED !== "false";
  const BACKUP_INTERVAL_HOURS = Math.max(1, Number(env.BACKUP_INTERVAL_HOURS || 24));
  const BACKUP_MAX_COUNT = Math.max(1, Number(env.BACKUP_MAX_COUNT || 7));
  const BACKUP_ON_STARTUP = env.BACKUP_ON_STARTUP !== "false";
  const STARTUP_DEDUP_MS = 5 * 60 * 1000;

  const generateId = () => `backup_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

  const toBytes = (value: string) => new TextEncoder().encode(value);
  const fromBytes = (value: Uint8Array) => new TextDecoder().decode(value);

  const compress = async (input: string): Promise<Uint8Array> => {
    if (
      typeof CompressionStream === "undefined" ||
      typeof Blob === "undefined" ||
      typeof Blob.prototype.stream !== "function"
    ) {
      return toBytes(input);
    }
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream("gzip"));
    const arrayBuffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(arrayBuffer);
  };

  const decompress = async (input: Uint8Array): Promise<string> => {
    if (
      typeof DecompressionStream === "undefined" ||
      typeof Blob === "undefined" ||
      typeof Blob.prototype.stream !== "function"
    ) {
      return fromBytes(input);
    }
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  };

  const createBackup = async (type: BackupEntry["type"], label?: string) => {
    const currentData = await dataStore.loadPersistedData();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `retrogemini-backup-${timestamp}.json.gz`;
    const raw = JSON.stringify(currentData, null, 2);
    const compressed = await compress(raw);
    const id = generateId();
    const r2Key = `backups/${id}.json.gz`;
    await env.BACKUPS.put(r2Key, compressed);

    const entry: BackupEntry = {
      id,
      filename,
      type,
      label: label || undefined,
      createdAt: new Date().toISOString(),
      sizeBytes: compressed.byteLength,
      teamCount: currentData.teams?.length || 0,
      protected: false
    };
    await dataStore.saveBackup(entry, r2Key);

    if (type === "auto" || type === "startup") {
      await dataStore.purgeOldBackups(["auto", "startup"], BACKUP_MAX_COUNT);
    }
    return entry;
  };

  const listBackups = async () => dataStore.listBackups();
  const getBackupConfig = () => ({
    enabled: BACKUP_ENABLED,
    intervalHours: BACKUP_INTERVAL_HOURS,
    maxCount: BACKUP_MAX_COUNT,
    onStartup: BACKUP_ON_STARTUP,
    backupDir: "r2://retrogemini-backups"
  });
  const getBackupData = async (id: string) => dataStore.getBackupData(id);
  const deleteBackup = async (id: string) => dataStore.deleteBackup(id);
  const updateBackup = async (id: string, updates: { label?: string; protected?: boolean }) =>
    dataStore.updateBackup(id, updates);

  const restoreFromBackup = async (backupId: string) => {
    const result = await dataStore.getBackupData(backupId);
    if (!result) throw new Error("Backup not found");
    const jsonData = await decompress(result.data);
    const data = JSON.parse(jsonData);
    await dataStore.savePersistedData(data);
    return { id: backupId, filename: result.filename };
  };

  const createStartupBackup = async () => {
    if (!BACKUP_ENABLED || !BACKUP_ON_STARTUP) return null;
    const existing = await dataStore.getRecentStartupBackup(STARTUP_DEDUP_MS);
    if (existing) return null;
    return createBackup("startup", "Server startup");
  };

  return {
    createBackup,
    listBackups,
    getBackupConfig,
    getBackupData,
    deleteBackup,
    restoreFromBackup,
    updateBackup,
    createStartupBackup
  };
};

export { createBackupService };
