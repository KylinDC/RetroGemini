import { Hono } from "hono";
import { compactInviteLink } from "../../utils/inviteLink.js";

const createPublicRoutes = ({
  dataStore,
  mailerService,
  escapeHtml,
  sanitizeEmailLink
}: {
  dataStore: any;
  mailerService: any;
  escapeHtml: (value?: string) => string;
  sanitizeEmailLink: (value?: string) => string;
}) => {
  const app = new Hono();

  app.get("/info-message", async (c) => {
    try {
      const settings = await dataStore.loadGlobalSettings();
      return c.json({ infoMessage: settings.infoMessage || "" });
    } catch {
      return c.json({ error: "failed_to_load" }, 500);
    }
  });

  app.get("/data", (c) =>
    c.json(
      {
        error: "endpoint_deprecated",
        teams: [],
        meta: { revision: 0, updatedAt: new Date().toISOString() }
      },
      410
    )
  );

  app.post("/data", (c) => c.json({ error: "endpoint_deprecated", message: "Use /api/team endpoints instead" }, 410));

  app.post("/send-invite", async (c) => {
    if (!mailerService.smtpEnabled) {
      return c.json({ error: "email_not_configured" }, 501);
    }

    const { email, name, link, teamName, sessionName } = await c.req.json();
    if (!email || !link) {
      return c.json({ error: "missing_fields" }, 400);
    }

    const compactedLink = compactInviteLink(link);
    const safeInviteLink = sanitizeEmailLink(compactedLink);
    const safeName = escapeHtml(name || "You");
    const safeTeamName = escapeHtml(teamName || "a RetroGemini team");
    const safeSessionName = sessionName ? escapeHtml(sessionName) : "";
    const safeInviteLinkHtml = escapeHtml(safeInviteLink);

    try {
      await mailerService.sendMail({
        to: email,
        subject: `Invitation to join ${teamName || "RetroGemini"}`,
        text: `${name || "You"},\n\nYou have been invited to join ${teamName || "a RetroGemini team"}${sessionName ? ` for the session "${sessionName}"` : ""}.\nUse this link to join: ${compactedLink}\n`,
        html: `<p>${safeName},</p><p>You have been invited to join <strong>${safeTeamName}</strong>${safeSessionName ? ` for the session "${safeSessionName}"` : ""}.</p><p><a href="${safeInviteLinkHtml}" target="_blank" rel="noreferrer">Join with this link</a></p>`
      });
      return c.body(null, 204);
    } catch {
      return c.json({ error: "send_failed" }, 500);
    }
  });

  return app;
};

export { createPublicRoutes };
