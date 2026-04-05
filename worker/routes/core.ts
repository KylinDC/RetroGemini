import { Hono } from "hono";

const createCoreRoutes = ({ versionService }: { versionService: any }) => {
  const app = new Hono();

  app.get("/health", (c) => c.text("OK", 200));
  app.get("/ready", (c) => c.text("READY", 200));
  app.get("/version", async (c) => c.json(await versionService.getVersionInfo()));

  return app;
};

export { createCoreRoutes };
