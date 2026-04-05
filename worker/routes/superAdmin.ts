import { Hono } from "hono";

const createSuperAdminRoutes = ({
  dataStore,
  tokenService,
  mailerService,
  logService,
  backupService,
  escapeHtml,
  superAdminPassword
}: {
  dataStore: any;
  tokenService: any;
  mailerService: any;
  logService: any;
  backupService: any;
  escapeHtml: (value?: string) => string;
  superAdminPassword?: string;
}) => {
  const app = new Hono();

  const parseJson = async (c: any) => c.req.json().catch(() => ({}));

  const requireAuth = async (c: any, body: any) => {
    const ok = await tokenService.validateSuperAdminAuth(body || {});
    if (!ok) return c.json({ error: "unauthorized" }, 401);
    return null;
  };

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

  app.post("/verify", async (c) => {
    const { password } = await parseJson(c);
    if (!superAdminPassword) return c.json({ error: "super_admin_not_configured" }, 503);
    if (await tokenService.validateSuperAdminAuth({ password })) {
      const sessionToken = await tokenService.createSuperAdminToken();
      return c.json({ success: true, sessionToken });
    }
    return c.json({ error: "invalid_password" }, 401);
  });

  app.post("/validate-session", async (c) => {
    const { sessionToken } = await parseJson(c);
    if (!superAdminPassword) return c.json({ error: "super_admin_not_configured" }, 503);
    if (!sessionToken || !(await tokenService.validateSuperAdminToken(sessionToken))) {
      return c.json({ error: "invalid_or_expired_token" }, 401);
    }
    return c.json({ success: true });
  });

  app.post("/teams", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;

    const teams = await dataStore.loadAllTeams();
    const sanitizedTeams = teams.map((team: any) => ({
      id: team.id,
      name: team.name,
      facilitatorEmail: team.facilitatorEmail,
      members: (team.members || []).map((m: any) => ({ id: m.id, name: m.name, color: m.color, role: m.role })),
      lastConnectionDate: team.lastConnectionDate
    }));
    return c.json({ teams: sanitizedTeams });
  });

  app.post("/feedbacks", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;

    const teams = await dataStore.loadAllTeams();
    const meta = await dataStore.loadMetaData();
    const feedbacks = teams.flatMap((team: any) =>
      (team.teamFeedbacks || []).map((feedback: any) => ({
        ...feedback,
        teamId: feedback.teamId || team.id,
        teamName: feedback.teamName || team.name,
        isRead: feedback.isRead ?? false,
        status: feedback.status || "pending"
      }))
    );
    const orphaned = (meta.orphanedFeedbacks || []).map((feedback: any) => ({
      ...feedback,
      isRead: feedback.isRead ?? false,
      status: feedback.status || "pending"
    }));
    feedbacks.push(...orphaned);
    feedbacks.sort((a: any, b: any) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
    return c.json({ feedbacks });
  });

  app.post("/update-email", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, facilitatorEmail } = body || {};
    if (!teamId) return c.json({ error: "missing_team_id" }, 400);
    const result = await dataStore.atomicTeamUpdate(teamId, (team: any) => {
      team.facilitatorEmail = facilitatorEmail || undefined;
      return team;
    });
    if (!result.success) return c.json({ error: "team_not_found" }, 404);
    return c.json({ success: true });
  });

  app.post("/feedbacks/update", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, feedbackId, updates } = body || {};
    if (!teamId || !feedbackId || !updates) return c.json({ error: "missing_feedback_data" }, 400);

    const team = await dataStore.loadTeam(teamId);
    let found = false;

    if (team?.teamFeedbacks) {
      const feedback = team.teamFeedbacks.find((f: any) => f.id === feedbackId);
      if (feedback) {
        found = true;
        await dataStore.atomicTeamUpdate(teamId, (t: any) => {
          const fb = t.teamFeedbacks.find((f: any) => f.id === feedbackId);
          if (!fb) return null;
          Object.assign(fb, updates);
          if (!fb.teamName) fb.teamName = t.name;
          if (!fb.teamId) fb.teamId = t.id;
          return t;
        });
      }
    }

    if (!found) {
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) return null;
        const feedback = meta.orphanedFeedbacks.find((f: any) => f.id === feedbackId);
        if (!feedback) return null;
        Object.assign(feedback, updates);
        if (!feedback.teamName) feedback.teamName = "Deleted Team";
        if (!feedback.teamId) feedback.teamId = teamId;
        return meta;
      });
    }

    return c.json({ success: true });
  });

  app.post("/feedbacks/delete", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, feedbackId } = body || {};
    if (!teamId || !feedbackId) return c.json({ error: "missing_feedback_data" }, 400);

    const team = await dataStore.loadTeam(teamId);
    let found = false;
    if (team?.teamFeedbacks?.find((f: any) => f.id === feedbackId)) {
      found = true;
      await dataStore.atomicTeamUpdate(teamId, (t: any) => {
        t.teamFeedbacks = (t.teamFeedbacks || []).filter((f: any) => f.id !== feedbackId);
        return t;
      });
    }

    if (!found) {
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) return null;
        meta.orphanedFeedbacks = meta.orphanedFeedbacks.filter((f: any) => f.id !== feedbackId);
        return meta;
      });
    }
    return c.json({ success: true });
  });

  app.post("/feedbacks/comment", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, feedbackId, content } = body || {};
    if (!teamId || !feedbackId || !content) return c.json({ error: "missing_comment_data" }, 400);

    const comment = {
      id: `comment_${Date.now()}_${crypto.randomUUID().slice(0, 5)}`,
      feedbackId,
      teamId: "super-admin",
      teamName: "Super Admin",
      authorId: "super-admin",
      authorName: "Super Admin",
      content: String(content).trim().slice(0, 1000),
      createdAt: new Date().toISOString(),
      isAdmin: true
    };

    const team = await dataStore.loadTeam(teamId);
    let found = false;
    if (team?.teamFeedbacks?.find((f: any) => f.id === feedbackId)) {
      found = true;
      await dataStore.atomicTeamUpdate(teamId, (t: any) => {
        const fb = (t.teamFeedbacks || []).find((f: any) => f.id === feedbackId);
        if (!fb) return null;
        if (!fb.comments) fb.comments = [];
        fb.comments.push(comment);
        return t;
      });
    }
    if (!found) {
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) return null;
        const feedback = meta.orphanedFeedbacks.find((f: any) => f.id === feedbackId);
        if (!feedback) return null;
        if (!feedback.comments) feedback.comments = [];
        feedback.comments.push(comment);
        return meta;
      });
    }
    return c.json({ success: true, comment });
  });

  app.post("/update-password", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, newPassword } = body || {};
    if (!teamId) return c.json({ error: "missing_team_id" }, 400);
    if (!newPassword || newPassword.length < 4) return c.json({ error: "password_too_short" }, 400);

    const result = await dataStore.atomicTeamUpdate(teamId, (team: any) => {
      team.passwordHash = newPassword;
      return team;
    });
    if (!result.success) return c.json({ error: "team_not_found" }, 404);
    return c.json({ success: true });
  });

  app.post("/rename-team", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { teamId, newName } = body || {};
    if (!teamId) return c.json({ error: "missing_team_id" }, 400);
    if (!newName || !String(newName).trim()) return c.json({ error: "team_name_empty" }, 400);

    const trimmedName = String(newName).trim();
    const team = await dataStore.loadTeam(teamId);
    if (!team) return c.json({ error: "team_not_found" }, 404);

    const newNameKey = trimmedName.toLowerCase();
    const oldNameKey = String(team.name).toLowerCase();
    try {
      await dataStore.atomicTeamIndexUpdate((index: Map<string, string>) => {
        if (index.has(newNameKey) && index.get(newNameKey) !== teamId) return null;
        index.delete(oldNameKey);
        index.set(newNameKey, teamId);
        return index;
      });
    } catch {
      return c.json({ error: "team_name_exists" }, 409);
    }

    await dataStore.atomicTeamUpdate(teamId, (t: any) => {
      t.name = trimmedName;
      return t;
    });
    return c.json({ success: true });
  });

  app.post("/restore", async (c) => {
    const headerPassword = c.req.header("x-super-admin-password");
    const sessionToken = c.req.header("x-super-admin-session-token");
    const authOk = await tokenService.validateSuperAdminAuth({
      password: headerPassword,
      sessionToken
    });
    if (!authOk) return c.json({ error: "unauthorized" }, 401);

    const arrayBuffer = await c.req.arrayBuffer();
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      return c.json({ error: "missing_archive" }, 400);
    }

    try {
      const bytes = new Uint8Array(arrayBuffer);
      let parsed: any = null;
      try {
        parsed = JSON.parse(await decompress(bytes));
      } catch {
        try {
          parsed = JSON.parse(fromBytes(bytes));
        } catch {
          return c.json({ error: "invalid_backup_format" }, 400);
        }
      }
      if (!parsed || typeof parsed !== "object") return c.json({ error: "invalid_backup_data" }, 400);
      if (!Array.isArray(parsed.teams)) parsed.teams = [];
      await dataStore.savePersistedData(parsed);
      return c.json({ success: true, teamsRestored: parsed.teams.length });
    } catch {
      return c.json({ error: "restore_failed" }, 500);
    }
  });

  app.post("/backup", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;

    const currentData = await dataStore.loadPersistedData();
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `retrogemini-backup-${timestamp}.json.gz`;
    const jsonData = JSON.stringify(currentData, null, 2);
    const compressed = await compress(jsonData);
    c.header("Content-Type", "application/gzip");
    c.header("Content-Disposition", `attachment; filename="${filename}"`);
    c.header("Cache-Control", "no-store");
    return c.body(compressed);
  });

  app.post("/backups/list", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const backups = await backupService.listBackups();
    const config = backupService.getBackupConfig();
    return c.json({ backups, config });
  });

  app.post("/backups/create", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const entry = await backupService.createBackup("manual", body?.label || undefined);
    if (!entry) return c.json({ error: "backup_in_progress" }, 409);
    return c.json({ success: true, backup: entry });
  });

  app.post("/backups/download", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { backupId } = body || {};
    if (!backupId) return c.json({ error: "missing_backup_id" }, 400);
    const result = await backupService.getBackupData(backupId);
    if (!result) return c.json({ error: "backup_not_found" }, 404);
    c.header("Content-Type", "application/gzip");
    c.header("Content-Disposition", `attachment; filename="${result.filename}"`);
    c.header("Cache-Control", "no-store");
    return c.body(result.data);
  });

  app.post("/backups/restore", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { backupId } = body || {};
    if (!backupId) return c.json({ error: "missing_backup_id" }, 400);
    await backupService.createBackup("auto", "Pre-restore snapshot");
    const entry = await backupService.restoreFromBackup(backupId);
    return c.json({ success: true, restored: entry });
  });

  app.post("/backups/delete", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { backupId } = body || {};
    if (!backupId) return c.json({ error: "missing_backup_id" }, 400);
    const success = await backupService.deleteBackup(backupId);
    if (!success) return c.json({ error: "backup_not_found" }, 404);
    return c.json({ success: true });
  });

  app.post("/backups/update", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { backupId, label, protected: isProtected } = body || {};
    if (!backupId) return c.json({ error: "missing_backup_id" }, 400);
    const updates: Record<string, unknown> = {};
    if (label !== undefined) updates.label = label;
    if (isProtected !== undefined) updates.protected = isProtected;
    const entry = await backupService.updateBackup(backupId, updates);
    if (!entry) return c.json({ error: "backup_not_found" }, 404);
    return c.json({ success: true, backup: entry });
  });

  app.post("/info-message", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const settings = await dataStore.loadGlobalSettings();
    settings.infoMessage = body?.infoMessage || "";
    await dataStore.saveGlobalSettings(settings);
    return c.json({ success: true });
  });

  app.post("/admin-email", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const settings = await dataStore.loadGlobalSettings();
    return c.json({ adminEmail: settings.adminEmail || "", notifyNewTeam: !!settings.notifyNewTeam });
  });

  app.post("/update-admin-email", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const settings = await dataStore.loadGlobalSettings();
    settings.adminEmail = body?.adminEmail || "";
    await dataStore.saveGlobalSettings(settings);
    return c.json({ success: true });
  });

  app.post("/update-notify-new-team", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const settings = await dataStore.loadGlobalSettings();
    settings.notifyNewTeam = !!body?.notifyNewTeam;
    await dataStore.saveGlobalSettings(settings);
    return c.json({ success: true });
  });

  app.post("/notify-feedback", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    const { feedback } = body || {};
    if (!mailerService.smtpEnabled) return c.json({ error: "email_not_configured" }, 501);
    const settings = await dataStore.loadGlobalSettings();
    const adminEmail = settings.adminEmail;
    if (!adminEmail) return c.json({ error: "admin_email_not_configured" }, 400);
    if (!feedback || !feedback.title || !feedback.type) return c.json({ error: "missing_feedback_data" }, 400);

    const typeLabel = feedback.type === "bug" ? "Bug Report" : "Feature Request";
    const typeEmoji = feedback.type === "bug" ? "🐛" : "✨";
    const safeFeedbackTitle = escapeHtml(feedback.title);
    const safeFeedbackTeamName = escapeHtml(feedback.teamName);
    const safeFeedbackSubmittedBy = escapeHtml(feedback.submittedByName);
    const safeFeedbackDescription = escapeHtml(feedback.description);
    const feedbackDate = new Date(feedback.submittedAt).toLocaleString();

    await mailerService.sendMail({
      to: adminEmail,
      subject: `${typeEmoji} New ${typeLabel}: ${feedback.title}`,
      text: `New ${typeLabel} submitted\n\nTitle: ${feedback.title}\nType: ${typeLabel}\nTeam: ${feedback.teamName}\nSubmitted by: ${feedback.submittedByName}\nDate: ${feedbackDate}\n\nDescription:\n${feedback.description}\n`,
      html: `<div><h2>${typeEmoji} New ${typeLabel}</h2><h3>${safeFeedbackTitle}</h3><p><strong>Team:</strong> ${safeFeedbackTeamName}</p><p><strong>Submitted by:</strong> ${safeFeedbackSubmittedBy}</p><p><strong>Date:</strong> ${feedbackDate}</p><p>${safeFeedbackDescription}</p></div>`
    });
    await logService.addServerLog("info", "email", `Feedback notification sent to ${adminEmail} for: ${feedback.title}`);
    return c.json({ success: true });
  });

  app.post("/active-sessions", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;

    const sessionPresenceRows = await dataStore.kvGetMultipleByPrefix("session-presence:");
    const sessions = await Promise.all(
      sessionPresenceRows.map(async (entry: any) => {
        const roomId = entry.key.replace("session-presence:", "");
        const presence = entry.value || {};
        let sessionData = await dataStore.loadSessionState(roomId);
        if (!sessionData) sessionData = {};
        let teamName = "Unknown";
        if (sessionData.teamId) {
          const team = await dataStore.loadTeam(sessionData.teamId);
          if (team) teamName = team.name;
        }
        const isHealthCheck = !!(sessionData.templateId || sessionData.dimensions);
        return {
          sessionId: roomId,
          type: isHealthCheck ? "healthcheck" : "retrospective",
          teamId: sessionData.teamId || "",
          teamName,
          sessionName: sessionData.name || "Unknown Session",
          phase: sessionData.phase || "Unknown",
          status: sessionData.status || "IN_PROGRESS",
          participants: presence.participants || [],
          connectedCount: Array.isArray(presence.participants) ? presence.participants.length : 0
        };
      })
    );

    return c.json({ sessions });
  });

  app.post("/logs", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    let logs = await logService.getServerLogs();
    if (body?.filter?.level) logs = logs.filter((log: any) => log.level === body.filter.level);
    if (body?.filter?.source) logs = logs.filter((log: any) => log.source === body.filter.source);
    return c.json({ logs });
  });

  app.post("/clear-logs", async (c) => {
    const body = await parseJson(c);
    const denied = await requireAuth(c, body);
    if (denied) return denied;
    await logService.clearServerLogs();
    await logService.addServerLog("info", "server", "Server logs cleared by admin");
    return c.json({ success: true });
  });

  return app;
};

export { createSuperAdminRoutes };
