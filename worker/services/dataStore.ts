import type { BackupEntry, MetaData, TeamIndex, WorkerEnv } from "../types";

const asJson = <T>(value: unknown, fallback: T): T => {
  if (!value || typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const normalizeMeta = (meta: unknown): MetaData => {
  const base = (meta && typeof meta === "object" ? meta : {}) as Partial<MetaData>;
  return {
    resetTokens: Array.isArray(base.resetTokens) ? base.resetTokens : [],
    orphanedFeedbacks: Array.isArray(base.orphanedFeedbacks) ? base.orphanedFeedbacks : []
  };
};

const indexToMap = (value: unknown): TeamIndex => {
  const map = new Map<string, string>();
  const obj = (value && typeof value === "object" ? value : {}) as { teams?: Record<string, string> };
  const teams = obj.teams || {};
  for (const [key, teamId] of Object.entries(teams)) {
    map.set(key, teamId);
  }
  return map;
};

const mapToIndex = (map: TeamIndex) => {
  const teams: Record<string, string> = {};
  for (const [key, teamId] of map.entries()) {
    teams[key] = teamId;
  }
  return { teams };
};

const createDataStore = (env: WorkerEnv) => {
  const kvGet = async <T>(key: string, fallback: T): Promise<T> => {
    const row = await env.DB.prepare("SELECT value FROM kv_store WHERE key = ?").bind(key).first<{ value: string }>();
    return asJson(row?.value, fallback);
  };

  const kvSet = async (key: string, value: unknown) => {
    await env.DB.prepare(
      `INSERT INTO kv_store (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = datetime('now')`
    )
      .bind(key, JSON.stringify(value))
      .run();
  };

  const kvDelete = async (key: string) => {
    await env.DB.prepare("DELETE FROM kv_store WHERE key = ?").bind(key).run();
  };

  const kvGetMultipleByPrefix = async (prefix: string) => {
    const result = await env.DB.prepare("SELECT key, value FROM kv_store WHERE key LIKE ?").bind(`${prefix}%`).all<{
      key: string;
      value: string;
    }>();
    return (result.results || []).map((row) => ({ key: row.key, value: asJson(row.value, {}) }));
  };

  const loadTeam = async (teamId: string) => {
    const team = await kvGet<Record<string, unknown> | null>(`team:${teamId}`, null);
    if (!team) return null;
    const { _rev, _updatedAt, ...clean } = team;
    return clean;
  };

  const loadTeamRaw = async (teamId: string) => {
    return kvGet<Record<string, unknown> | null>(`team:${teamId}`, null);
  };

  const saveTeam = async (teamId: string, teamData: Record<string, unknown>) => {
    const rev = Number((teamData as { _rev?: number })._rev ?? 0) + 1;
    const payload = { ...teamData, _rev: rev, _updatedAt: new Date().toISOString() };
    await kvSet(`team:${teamId}`, payload);
    return payload;
  };

  const deleteTeamRecord = async (teamId: string) => {
    await kvDelete(`team:${teamId}`);
  };

  const loadAllTeams = async () => {
    const rows = await kvGetMultipleByPrefix("team:");
    return rows
      .filter((entry) => entry.key.startsWith("team:") && !entry.key.startsWith("team-index"))
      .map((entry) => {
        const { _rev, _updatedAt, ...team } = entry.value as Record<string, unknown>;
        return team;
      });
  };

  const atomicTeamSave = async (teamId: string, teamData: Record<string, unknown>, expectedRevision: number) => {
    const key = `team:${teamId}`;
    const nextData = {
      ...teamData,
      _rev: expectedRevision + 1,
      _updatedAt: new Date().toISOString()
    };
    const payload = JSON.stringify(nextData);

    if (expectedRevision === 0) {
      const inserted = await env.DB.prepare(
        "INSERT OR IGNORE INTO kv_store (key, value, updated_at) VALUES (?, ?, datetime('now'))"
      )
        .bind(key, payload)
        .run();
      if (Number(inserted.meta?.changes ?? 0) > 0) {
        return { success: true, data: nextData };
      }
    } else {
      const updated = await env.DB.prepare(
        `UPDATE kv_store
         SET value = ?, updated_at = datetime('now')
         WHERE key = ?
         AND CAST(json_extract(value, '$._rev') AS INTEGER) = ?`
      )
        .bind(payload, key, expectedRevision)
        .run();
      if (Number(updated.meta?.changes ?? 0) > 0) {
        return { success: true, data: nextData };
      }
    }

    const current = await kvGet<Record<string, unknown> | null>(key, null);
    return { success: false, data: current };
  };

  const atomicTeamUpdate = async (teamId: string, updater: (team: any) => any) => {
    const key = `team:${teamId}`;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await kvGet<Record<string, unknown> | null>(key, null);
      if (!current) return { success: false, error: "team_not_found" };
      const { _rev, _updatedAt, ...clean } = current;
      const updated = updater(clean);
      if (!updated) return { success: true, team: clean };
      const revision = Number(_rev ?? 0);
      const result = await atomicTeamSave(teamId, updated, revision);
      if (result.success) return { success: true, team: updated };
    }
    return { success: false, error: "max_retries_exceeded" };
  };

  const loadTeamIndex = async () => indexToMap(await kvGet("team-index", { teams: {} }));
  const saveTeamIndex = async (index: TeamIndex) => kvSet("team-index", mapToIndex(index));
  const atomicTeamIndexUpdate = async (updater: (index: TeamIndex) => TeamIndex | null) => {
    for (let i = 0; i < 5; i += 1) {
      const current = await loadTeamIndex();
      const updated = updater(current);
      if (!updated) return current;
      await saveTeamIndex(updated);
      return updated;
    }
    throw new Error("Failed to update team index");
  };

  const loadMetaData = async () => normalizeMeta(await kvGet("retro-meta", {}));
  const saveMetaData = async (meta: MetaData) => kvSet("retro-meta", normalizeMeta(meta));
  const atomicMetaUpdate = async (updater: (meta: MetaData) => MetaData | null) => {
    for (let i = 0; i < 5; i += 1) {
      const current = await loadMetaData();
      const updated = updater(current);
      if (!updated) return current;
      await saveMetaData(updated);
      return updated;
    }
    throw new Error("Failed to update metadata");
  };

  const loadSessionState = async (sessionId: string) => kvGet(`session:${sessionId}`, null);
  const saveSessionState = async (sessionId: string, sessionData: Record<string, unknown>) => {
    const currentRev = Number((sessionData as { _rev?: number })._rev ?? 0);
    const payload = { ...sessionData, _rev: currentRev + 1, _updatedAt: new Date().toISOString() };
    await kvSet(`session:${sessionId}`, payload);
    return payload;
  };

  const loadGlobalSettings = async () => kvGet("global-settings", {});
  const saveGlobalSettings = async (settings: Record<string, unknown>) => kvSet("global-settings", settings || {});

  const normalizePersistedData = (data: any) => ({
    teams: Array.isArray(data?.teams) ? data.teams : [],
    meta: data?.meta && typeof data.meta === "object" ? data.meta : { revision: 0, updatedAt: new Date().toISOString() },
    resetTokens: Array.isArray(data?.resetTokens) ? data.resetTokens : [],
    orphanedFeedbacks: Array.isArray(data?.orphanedFeedbacks) ? data.orphanedFeedbacks : []
  });

  const loadPersistedData = async () => {
    const teams = await loadAllTeams();
    const meta = await loadMetaData();
    return normalizePersistedData({
      teams,
      meta: { revision: 0, updatedAt: new Date().toISOString() },
      resetTokens: meta.resetTokens,
      orphanedFeedbacks: meta.orphanedFeedbacks
    });
  };

  const savePersistedData = async (data: any) => {
    const normalized = normalizePersistedData(data);
    const index = new Map<string, string>();
    for (const team of normalized.teams) {
      await saveTeam(team.id, team);
      index.set(team.name.toLowerCase(), team.id);
    }
    await saveTeamIndex(index);
    await saveMetaData({
      resetTokens: normalized.resetTokens,
      orphanedFeedbacks: normalized.orphanedFeedbacks
    });
    return normalized;
  };

  const refreshPersistedData = async () => loadPersistedData();

  const migrateFromLegacyFormat = async () => {
    const legacy = await kvGet<any | null>("retro-data", null);
    if (!legacy) return false;
    const existingIndex = await kvGet("team-index", null);
    if (existingIndex) {
      await kvDelete("retro-data");
      return false;
    }
    const normalized = normalizePersistedData(legacy);
    const index = new Map<string, string>();
    for (const team of normalized.teams) {
      await kvSet(`team:${team.id}`, { ...team, _rev: 1, _updatedAt: new Date().toISOString() });
      index.set(team.name.toLowerCase(), team.id);
    }
    await kvSet("team-index", mapToIndex(index));
    await kvSet("retro-meta", {
      resetTokens: normalized.resetTokens,
      orphanedFeedbacks: normalized.orphanedFeedbacks
    });
    await kvDelete("retro-data");
    return true;
  };

  const saveBackup = async (entry: BackupEntry, r2Key: string) => {
    await env.DB.prepare(
      `INSERT INTO backup_metadata (id, filename, type, label, created_at, size_bytes, team_count, protected, r2_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        entry.id,
        entry.filename,
        entry.type,
        entry.label || null,
        entry.createdAt,
        entry.sizeBytes,
        entry.teamCount,
        entry.protected ? 1 : 0,
        r2Key
      )
      .run();
  };

  const listBackups = async () => {
    const result = await env.DB.prepare(
      `SELECT id, filename, type, label, created_at, size_bytes, team_count, protected, r2_key
       FROM backup_metadata ORDER BY created_at DESC`
    ).all<any>();
    return (result.results || []).map((row) => ({
      id: row.id,
      filename: row.filename,
      type: row.type,
      label: row.label || undefined,
      createdAt: row.created_at,
      sizeBytes: row.size_bytes,
      teamCount: row.team_count,
      protected: !!row.protected,
      r2Key: row.r2_key
    }));
  };

  const getBackupData = async (id: string) => {
    const row = await env.DB.prepare(
      "SELECT filename, r2_key FROM backup_metadata WHERE id = ?"
    ).bind(id).first<{ filename: string; r2_key: string }>();
    if (!row) return null;
    const object = await env.BACKUPS.get(row.r2_key);
    if (!object) return null;
    const data = new Uint8Array(await object.arrayBuffer());
    return { filename: row.filename, data, r2Key: row.r2_key };
  };

  const deleteBackup = async (id: string) => {
    const row = await env.DB.prepare("SELECT r2_key FROM backup_metadata WHERE id = ?").bind(id).first<{ r2_key: string }>();
    if (!row) return false;
    await env.BACKUPS.delete(row.r2_key);
    const deleted = await env.DB.prepare("DELETE FROM backup_metadata WHERE id = ?").bind(id).run();
    return Number(deleted.meta?.changes ?? 0) > 0;
  };

  const updateBackup = async (id: string, updates: { label?: string; protected?: boolean }) => {
    const setClauses: string[] = [];
    const values: Array<string | number | null> = [];
    if (updates.label !== undefined) {
      setClauses.push("label = ?");
      values.push(updates.label || null);
    }
    if (updates.protected !== undefined) {
      setClauses.push("protected = ?");
      values.push(updates.protected ? 1 : 0);
    }
    if (setClauses.length === 0) return null;
    values.push(id);
    await env.DB.prepare(`UPDATE backup_metadata SET ${setClauses.join(", ")} WHERE id = ?`).bind(...values).run();
    return env.DB.prepare(
      `SELECT id, filename, type, label, created_at, size_bytes, team_count, protected, r2_key
       FROM backup_metadata WHERE id = ?`
    ).bind(id).first();
  };

  const getRecentStartupBackup = async (withinMs: number) => {
    const cutoff = new Date(Date.now() - withinMs).toISOString();
    return env.DB.prepare(
      "SELECT id FROM backup_metadata WHERE type = 'startup' AND created_at > ? LIMIT 1"
    ).bind(cutoff).first();
  };

  const purgeOldBackups = async (types: string[], maxCount: number) => {
    const placeholders = types.map(() => "?").join(", ");
    const query = `SELECT id FROM backup_metadata WHERE type IN (${placeholders}) AND protected = 0 ORDER BY created_at ASC`;
    const rows = await env.DB.prepare(query).bind(...types).all<{ id: string }>();
    const list = rows.results || [];
    const excess = list.length - maxCount;
    if (excess <= 0) return 0;
    const ids = list.slice(0, excess).map((row) => row.id);
    for (const id of ids) {
      await deleteBackup(id);
    }
    return excess;
  };

  return {
    kvGet,
    kvSet,
    kvDelete,
    kvGetMultipleByPrefix,
    initDatabase: async () => Promise.resolve(),
    loadTeam,
    loadTeamRaw,
    saveTeam,
    deleteTeamRecord,
    loadAllTeams,
    atomicTeamSave,
    atomicTeamUpdate,
    loadTeamIndex,
    saveTeamIndex,
    atomicTeamIndexUpdate,
    loadMetaData,
    saveMetaData,
    atomicMetaUpdate,
    loadSessionState,
    saveSessionState,
    loadGlobalSettings,
    saveGlobalSettings,
    loadPersistedData,
    savePersistedData,
    refreshPersistedData,
    migrateFromLegacyFormat,
    saveBackup,
    listBackups,
    getBackupData,
    deleteBackup,
    updateBackup,
    getRecentStartupBackup,
    purgeOldBackups,
    usePostgres: false
  };
};

export { createDataStore };
