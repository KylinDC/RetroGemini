import { Hono } from "hono";

const createTeamRoutes = ({
  dataStore,
  teamService,
  tokenService,
  mailerService,
  logService,
  escapeHtml
}: {
  dataStore: any;
  teamService: any;
  tokenService: any;
  mailerService: any;
  logService: any;
  escapeHtml: (value?: string) => string;
}) => {
  const app = new Hono();
  const { sanitizeTeamForClient, authenticateTeam, atomicUpdateTeam } = teamService;

  app.post("/login", async (c) => {
    const { teamName, password } = await c.req.json();
    if (!teamName || !password) return c.json({ error: "missing_credentials" }, 400);

    const index = await dataStore.loadTeamIndex();
    const teamId = index.get(String(teamName).toLowerCase());
    if (!teamId) return c.json({ error: "team_not_found" }, 401);

    const team = await dataStore.loadTeam(teamId);
    if (!team) return c.json({ error: "team_not_found" }, 401);
    if (team.passwordHash !== password) return c.json({ error: "invalid_password" }, 401);

    const sessionToken = await tokenService.createSessionToken(team.id, null);
    return c.json({ team: sanitizeTeamForClient(team), sessionToken });
  });

  app.post("/restore-session", async (c) => {
    const { sessionToken } = await c.req.json();
    if (!sessionToken) return c.json({ error: "missing_token" }, 400);
    const session = await tokenService.validateSessionToken(sessionToken);
    if (!session) return c.json({ error: "invalid_or_expired_token" }, 401);

    const team = await dataStore.loadTeam(session.teamId);
    if (!team) {
      await tokenService.invalidateSessionToken(sessionToken);
      return c.json({ error: "team_not_found" }, 404);
    }
    return c.json({ team: sanitizeTeamForClient(team), password: team.passwordHash });
  });

  app.post("/create", async (c) => {
    const { name, password, facilitatorEmail } = await c.req.json();
    if (!name || !password) return c.json({ error: "missing_fields" }, 400);
    if (password.length < 4) return c.json({ error: "password_too_short" }, 400);

    const newTeam = {
      id: crypto.randomUUID().slice(0, 9),
      name,
      passwordHash: password,
      facilitatorEmail: facilitatorEmail || undefined,
      members: [{ id: `admin-${crypto.randomUUID().slice(0, 5)}`, name: "Facilitator", color: "bg-indigo-500", role: "facilitator" }],
      archivedMembers: [],
      customTemplates: [],
      retrospectives: [],
      healthChecks: [],
      customHealthCheckTemplates: [],
      globalActions: [],
      teamFeedbacks: []
    };

    const nameKey = String(name).toLowerCase();
    try {
      await dataStore.atomicTeamIndexUpdate((index: Map<string, string>) => {
        if (index.has(nameKey)) return null;
        index.set(nameKey, newTeam.id);
        return index;
      });
      const currentIndex = await dataStore.loadTeamIndex();
      if (currentIndex.get(nameKey) !== newTeam.id) return c.json({ error: "team_name_exists" }, 409);
    } catch {
      return c.json({ error: "team_name_exists" }, 409);
    }

    await dataStore.saveTeam(newTeam.id, newTeam);

    if (mailerService.smtpEnabled) {
      try {
        const settings = await dataStore.loadGlobalSettings();
        if (settings.notifyNewTeam && settings.adminEmail) {
          const safeTeamName = escapeHtml(newTeam.name);
          const createdAt = new Date().toLocaleString();
          await mailerService.sendMail({
            to: settings.adminEmail,
            subject: `New team created: ${newTeam.name}`,
            text: `New team created:\n\nTeam name: ${newTeam.name}\nTeam ID: ${newTeam.id}\nCreated at: ${createdAt}`,
            html: `<div><h2>New Team Created</h2><p><strong>Team name:</strong> ${safeTeamName}</p><p><strong>Team ID:</strong> ${newTeam.id}</p><p><strong>Created at:</strong> ${createdAt}</p></div>`
          });
          await logService.addServerLog("info", "email", `New team notification sent to ${settings.adminEmail} for team: ${newTeam.name}`);
        }
      } catch {
        // Keep create team flow resilient.
      }
    }

    return c.json({ team: sanitizeTeamForClient(newTeam) }, 201);
  });

  app.get("/list", async (c) => {
    try {
      const teams = await dataStore.loadAllTeams();
      const teamList = teams
        .map((team: any) => ({
          id: team.id,
          name: team.name,
          memberCount: Array.isArray(team.members) ? team.members.length : 0,
          lastConnectionDate: team.lastConnectionDate
        }))
        .sort((a: any, b: any) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
      return c.json({ teams: teamList });
    } catch {
      return c.json({ error: "failed_to_list" }, 500);
    }
  });

  app.post("/:teamId", async (c) => {
    const teamId = c.req.param("teamId");
    const { password } = await c.req.json();
    const { team, error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    return c.json({ team: sanitizeTeamForClient(team) });
  });

  app.post("/:teamId/update", async (c) => {
    const teamId = c.req.param("teamId");
    const { password, updates } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!updates || typeof updates !== "object") return c.json({ error: "invalid_updates" }, 400);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      const { passwordHash, id, ...safeUpdates } = updates;
      return { ...currentTeam, ...safeUpdates, id: currentTeam.id, passwordHash: currentTeam.passwordHash };
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ team: sanitizeTeamForClient(result.team) });
  });

  app.post("/:teamId/retrospective/:retroId", async (c) => {
    const teamId = c.req.param("teamId");
    const retroId = c.req.param("retroId");
    const { password, retrospective } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!retrospective) return c.json({ error: "missing_retrospective" }, 400);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      if (!currentTeam.retrospectives) currentTeam.retrospectives = [];
      const idx = currentTeam.retrospectives.findIndex((r: any) => r.id === retroId);
      if (idx !== -1) currentTeam.retrospectives[idx] = { ...retrospective, id: retroId, teamId };
      else currentTeam.retrospectives.unshift({ ...retrospective, id: retroId, teamId });
      return currentTeam;
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ success: true });
  });

  app.post("/:teamId/healthcheck/:hcId", async (c) => {
    const teamId = c.req.param("teamId");
    const hcId = c.req.param("hcId");
    const { password, healthCheck } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!healthCheck) return c.json({ error: "missing_healthcheck" }, 400);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      if (!currentTeam.healthChecks) currentTeam.healthChecks = [];
      const idx = currentTeam.healthChecks.findIndex((h: any) => h.id === hcId);
      if (idx !== -1) currentTeam.healthChecks[idx] = { ...healthCheck, id: hcId, teamId };
      else currentTeam.healthChecks.unshift({ ...healthCheck, id: hcId, teamId });
      return currentTeam;
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ success: true });
  });

  app.post("/:teamId/action", async (c) => {
    const teamId = c.req.param("teamId");
    const { password, action, retroId, healthCheckId } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!action || !action.id) return c.json({ error: "missing_action" }, 400);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      if (!currentTeam.globalActions) currentTeam.globalActions = [];
      const globalIdx = currentTeam.globalActions.findIndex((a: any) => a.id === action.id);
      if (globalIdx !== -1) {
        currentTeam.globalActions[globalIdx] = { ...action };
        return currentTeam;
      }
      if (retroId && currentTeam.retrospectives) {
        const retro = currentTeam.retrospectives.find((r: any) => r.id === retroId);
        if (retro?.actions) {
          const idx = retro.actions.findIndex((a: any) => a.id === action.id);
          if (idx !== -1) {
            retro.actions[idx] = { ...action };
            return currentTeam;
          }
        }
      }
      if (healthCheckId && currentTeam.healthChecks) {
        const hc = currentTeam.healthChecks.find((h: any) => h.id === healthCheckId);
        if (hc?.actions) {
          const idx = hc.actions.findIndex((a: any) => a.id === action.id);
          if (idx !== -1) {
            hc.actions[idx] = { ...action };
            return currentTeam;
          }
        }
      }
      currentTeam.globalActions.unshift(action);
      return currentTeam;
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ success: true });
  });

  app.post("/:teamId/members", async (c) => {
    const teamId = c.req.param("teamId");
    const { password, members, archivedMembers } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      if (members !== undefined) currentTeam.members = members;
      if (archivedMembers !== undefined) currentTeam.archivedMembers = archivedMembers;
      return currentTeam;
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ team: sanitizeTeamForClient(result.team) });
  });

  app.post("/:teamId/password", async (c) => {
    const teamId = c.req.param("teamId");
    const { password, newPassword } = await c.req.json();
    const { error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);
    if (!newPassword || newPassword.length < 4) return c.json({ error: "password_too_short" }, 400);

    const result = await atomicUpdateTeam(teamId, (currentTeam: any) => {
      currentTeam.passwordHash = newPassword;
      return currentTeam;
    });
    if (!result.success) return c.json({ error: result.error }, 500);
    return c.json({ success: true });
  });

  app.post("/:teamId/delete", async (c) => {
    const teamId = c.req.param("teamId");
    const { password } = await c.req.json();
    const { team, error } = await authenticateTeam(teamId, password);
    if (error) return c.json({ error }, 401);

    if (team.teamFeedbacks?.length) {
      const feedbacksToPreserve = team.teamFeedbacks.map((f: any) => ({
        ...f,
        teamId: f.teamId || team.id,
        teamName: f.teamName || team.name
      }));
      await dataStore.atomicMetaUpdate((meta: any) => {
        if (!Array.isArray(meta.orphanedFeedbacks)) meta.orphanedFeedbacks = [];
        meta.orphanedFeedbacks.push(...feedbacksToPreserve);
        return meta;
      });
    }

    await dataStore.deleteTeamRecord(teamId);
    await dataStore.atomicTeamIndexUpdate((index: Map<string, string>) => {
      for (const [key, value] of index.entries()) {
        if (value === teamId) {
          index.delete(key);
          break;
        }
      }
      return index;
    });
    return c.json({ success: true });
  });

  app.get("/exists/:teamName", async (c) => {
    const teamName = decodeURIComponent(c.req.param("teamName"));
    const index = await dataStore.loadTeamIndex();
    return c.json({ exists: index.has(teamName.toLowerCase()) });
  });

  return app;
};

export { createTeamRoutes };
