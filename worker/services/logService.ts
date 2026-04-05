const LOG_LIMIT = 1000;

const createLogService = ({ logsNamespace }: { logsNamespace: KVNamespace }) => {
  const addServerLog = async (level: "error" | "warn" | "info", source: string, message: string) => {
    const id = `${Date.now()}-${crypto.randomUUID()}`;
    const entry = {
      id,
      timestamp: new Date().toISOString(),
      level,
      source,
      message
    };
    await logsNamespace.put(`log:${id}`, JSON.stringify(entry), {
      expirationTtl: 24 * 60 * 60
    });
  };

  const getServerLogs = async () => {
    const listed = await logsNamespace.list({ prefix: "log:", limit: LOG_LIMIT });
    const entries = await Promise.all(
      listed.keys.map(async (key) => {
        const raw = await logsNamespace.get(key.name);
        return raw ? JSON.parse(raw) : null;
      })
    );
    return entries.filter(Boolean).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  };

  const clearServerLogs = async () => {
    const listed = await logsNamespace.list({ prefix: "log:", limit: LOG_LIMIT });
    await Promise.all(listed.keys.map((key) => logsNamespace.delete(key.name)));
  };

  return { addServerLog, getServerLogs, clearServerLogs };
};

export { createLogService };
