import { Hono } from "hono";
import { SessionRoom } from "./durable-objects/SessionRoom";
import { createDataStore } from "./services/dataStore";
import { createVersionService } from "./services/versionService";
import { createTeamService } from "./services/teamService";
import { createTokenService } from "./services/sessionTokens";
import { createBackupService } from "./services/backupService";
import { createMailerService } from "./services/mailerService";
import { createLogService } from "./services/logService";
import { createCoreRoutes } from "./routes/core";
import { createPublicRoutes } from "./routes/public";
import { createTeamRoutes } from "./routes/team";
import { createFeedbackRoutes } from "./routes/feedback";
import { createPasswordResetRoutes } from "./routes/passwordReset";
import { createSuperAdminRoutes } from "./routes/superAdmin";
import { escapeHtml, hashSha256Hex, pruneResetTokens, sanitizeEmailLink } from "./services/security";
import type { WorkerEnv } from "./types";

export { SessionRoom };

const createApp = (env: WorkerEnv) => {
  const app = new Hono<{ Bindings: WorkerEnv }>();
  const dataStore = createDataStore(env);
  const versionService = createVersionService({ assets: env.ASSETS });
  const teamService = createTeamService({ dataStore });
  const tokenService = createTokenService({
    dataStore,
    superAdminPassword: env.SUPER_ADMIN_PASSWORD
  });
  const mailerService = createMailerService({
    apiKey: env.EMAIL_API_KEY,
    fromEmail: env.EMAIL_FROM
  });
  const logService = createLogService({ logsNamespace: env.LOGS });
  const backupService = createBackupService({ dataStore, env });

  app.route("/", createCoreRoutes({ versionService }));
  app.route(
    "/api",
    createPublicRoutes({
      dataStore,
      mailerService,
      escapeHtml,
      sanitizeEmailLink
    })
  );
  app.route("/api/team", createTeamRoutes({ dataStore, teamService, tokenService, mailerService, logService, escapeHtml }));
  app.route("/api/feedbacks", createFeedbackRoutes({ dataStore, teamService }));
  app.route(
    "/api",
    createPasswordResetRoutes({
      dataStore,
      mailerService,
      escapeHtml,
      sanitizeEmailLink,
      hashSha256Hex,
      pruneResetTokens
    })
  );
  app.route(
    "/api/super-admin",
    createSuperAdminRoutes({
      dataStore,
      tokenService,
      mailerService,
      backupService,
      logService,
      escapeHtml,
      superAdminPassword: env.SUPER_ADMIN_PASSWORD
    })
  );

  app.get("/ws/session/:sessionId", async (c) => {
    const sessionId = c.req.param("sessionId");
    const id = c.env.SESSION_ROOM.idFromName(sessionId);
    const stub = c.env.SESSION_ROOM.get(id);
    return stub.fetch(c.req.raw);
  });

  app.notFound(async (c) => {
    return c.env.ASSETS.fetch(c.req.raw);
  });

  return { app, backupService };
};

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext) {
    const { app } = createApp(env);
    return app.fetch(request, env, ctx);
  },
  async scheduled(_event: ScheduledEvent, env: WorkerEnv, ctx: ExecutionContext) {
    const { backupService } = createApp(env);
    ctx.waitUntil(backupService.createBackup("auto"));
  }
};
