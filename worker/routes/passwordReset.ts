import { Hono } from "hono";

const createPasswordResetRoutes = ({
  dataStore,
  mailerService,
  escapeHtml,
  sanitizeEmailLink,
  hashSha256Hex,
  pruneResetTokens
}: {
  dataStore: any;
  mailerService: any;
  escapeHtml: (value?: string) => string;
  sanitizeEmailLink: (value?: string) => string;
  hashSha256Hex: (value: string) => Promise<string>;
  pruneResetTokens: <T extends { expiresAt: number }>(tokens: T[]) => T[];
}) => {
  const app = new Hono();
  const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

  app.post("/send-password-reset", async (c) => {
    if (!mailerService.smtpEnabled) return c.json({ error: "email_not_configured" }, 501);
    const { email, teamName, resetLink, resetBaseUrl } = await c.req.json();
    const requestedLink = resetBaseUrl || resetLink;
    if (!email || !requestedLink || !teamName) return c.json({ error: "missing_fields" }, 400);

    const safeTeamName = escapeHtml(teamName);
    const safeResetLink = sanitizeEmailLink(requestedLink);
    const resetUrl = new URL(safeResetLink);
    const normalizedEmail = String(email).trim().toLowerCase();

    const index = await dataStore.loadTeamIndex();
    const teamId = index.get(teamName.toLowerCase());
    if (!teamId) return c.body(null, 204);

    const team = await dataStore.loadTeam(teamId);
    if (!team || String(team.facilitatorEmail || "").trim().toLowerCase() !== normalizedEmail) {
      return c.body(null, 204);
    }

    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    const tokenHash = await hashSha256Hex(token);
    const now = Date.now();
    const expiresAt = now + RESET_TOKEN_TTL_MS;

    await dataStore.atomicMetaUpdate((meta: any) => {
      const tokens = pruneResetTokens<any>(meta.resetTokens || []);
      const filtered = tokens.filter((entry: any) => entry.teamId !== team.id);
      filtered.push({ tokenHash, teamId: team.id, createdAt: now, expiresAt });
      meta.resetTokens = filtered;
      return meta;
    });

    resetUrl.searchParams.set("reset", token);
    const resetLinkWithToken = resetUrl.toString();

    await mailerService.sendMail({
      to: email,
      subject: `Password Reset - ${teamName}`,
      text: `Hello,\n\nYou have requested a password reset for the team "${teamName}".\n\nClick this link to reset your password: ${resetLinkWithToken}\n\nThis link is valid for 1 hour.\n`,
      html: `<p>Hello,</p><p>You have requested a password reset for the team <strong>${safeTeamName}</strong>.</p><p><a href="${escapeHtml(resetLinkWithToken)}" target="_blank" rel="noreferrer">Click here to reset your password</a></p><p>This link is valid for 1 hour.</p>`
    });
    return c.body(null, 204);
  });

  app.post("/password-reset/verify", async (c) => {
    const { token } = await c.req.json();
    if (!token) return c.json({ error: "missing_token" }, 400);

    const meta = await dataStore.loadMetaData();
    const prunedTokens = pruneResetTokens<any>(meta.resetTokens || []);
    const tokenHash = await hashSha256Hex(token);
    const tokenEntry = prunedTokens.find((entry: any) => entry.tokenHash === tokenHash);

    if (prunedTokens.length !== (meta.resetTokens || []).length) {
      await dataStore.atomicMetaUpdate((m: any) => {
        m.resetTokens = pruneResetTokens<any>(m.resetTokens || []);
        return m;
      });
    }
    if (!tokenEntry) return c.json({ valid: false });
    const team = await dataStore.loadTeam(tokenEntry.teamId);
    if (!team) return c.json({ valid: false });
    return c.json({ valid: true, teamName: team.name });
  });

  app.post("/password-reset/confirm", async (c) => {
    const { token, newPassword } = await c.req.json();
    if (!token || !newPassword) return c.json({ error: "missing_fields" }, 400);
    if (newPassword.length < 4) return c.json({ error: "password_too_short" }, 400);

    let updated = false;
    let teamName: string | null = null;
    let targetTeamId: string | null = null;

    await dataStore.atomicMetaUpdate((meta: any) => {
      meta.resetTokens = pruneResetTokens<any>(meta.resetTokens || []);
      return meta;
    });
    const meta = await dataStore.loadMetaData();
    const tokenHash = await hashSha256Hex(token);
    const tokenEntry = (meta.resetTokens || []).find((entry: any) => entry.tokenHash === tokenHash);
    if (tokenEntry) targetTeamId = tokenEntry.teamId;
    if (!targetTeamId) return c.json({ error: "invalid_or_expired_token" }, 400);

    await dataStore.atomicMetaUpdate((m: any) => {
      m.resetTokens = (m.resetTokens || []).filter((entry: any) => entry.tokenHash !== tokenHash);
      return m;
    });

    const result = await dataStore.atomicTeamUpdate(targetTeamId, (team: any) => {
      teamName = team.name;
      team.passwordHash = newPassword;
      updated = true;
      return team;
    });
    if (!result.success || !updated) return c.json({ error: "invalid_or_expired_token" }, 400);

    return c.json({
      success: true,
      message: `Password updated for ${teamName}. You can now log in.`,
      teamName
    });
  });

  return app;
};

export { createPasswordResetRoutes };
