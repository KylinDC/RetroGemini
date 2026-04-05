import { hashSha256Hex, secureCompare } from "./security";

const SESSION_TOKEN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

const createTokenService = ({ dataStore, superAdminPassword }: { dataStore: any; superAdminPassword?: string }) => {
  const generateSessionToken = (): string => {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  };

  const upsertToken = async (payload: {
    token: string;
    teamId?: string | null;
    visitorId?: string | null;
    type: "team" | "super-admin";
  }) => {
    const now = Date.now();
    const tokenHash = await hashSha256Hex(payload.token);
    await dataStore.kvSet(`session-token:${tokenHash}`, {
      tokenHash,
      teamId: payload.teamId || null,
      visitorId: payload.visitorId || null,
      type: payload.type,
      createdAt: now,
      expiresAt: now + SESSION_TOKEN_EXPIRY_MS
    });
  };

  const readToken = async (token: string) => {
    const tokenHash = await hashSha256Hex(token);
    const entry = await dataStore.kvGet(`session-token:${tokenHash}`, null);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      await dataStore.kvDelete(`session-token:${tokenHash}`);
      return null;
    }
    return entry;
  };

  const createSessionToken = async (teamId: string, visitorId: string | null) => {
    const token = generateSessionToken();
    await upsertToken({ token, teamId, visitorId, type: "team" });
    return token;
  };

  const validateSessionToken = async (token: string) => {
    const entry = await readToken(token);
    if (!entry || entry.type !== "team") return null;
    return { teamId: entry.teamId, visitorId: entry.visitorId, createdAt: entry.createdAt };
  };

  const invalidateSessionToken = async (token: string) => {
    const tokenHash = await hashSha256Hex(token);
    await dataStore.kvDelete(`session-token:${tokenHash}`);
  };

  const createSuperAdminToken = async () => {
    const token = generateSessionToken();
    await upsertToken({ token, type: "super-admin" });
    return token;
  };

  const validateSuperAdminToken = async (token: string) => {
    const entry = await readToken(token);
    return !!entry && entry.type === "super-admin";
  };

  const validateSuperAdminAuth = async (body: { password?: string; sessionToken?: string }) => {
    if (!superAdminPassword) return false;
    const password = body?.password;
    if (password && secureCompare(password, superAdminPassword)) return true;
    const sessionToken = body?.sessionToken;
    if (sessionToken && (await validateSuperAdminToken(sessionToken))) return true;
    return false;
  };

  return {
    createSessionToken,
    validateSessionToken,
    invalidateSessionToken,
    createSuperAdminToken,
    validateSuperAdminToken,
    validateSuperAdminAuth,
    sessionTokenExpiryMs: SESSION_TOKEN_EXPIRY_MS
  };
};

export { createTokenService };
