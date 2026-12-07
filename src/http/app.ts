import { Hono } from "hono";
import type { FootingConfig } from "../config.js";
import { ENGINE_VERSION } from "../version.js";

export type AppDeps = {
  config: FootingConfig;
};

export function createApp(deps: AppDeps): Hono {
  const { config } = deps;
  const app = new Hono();

  app.get("/health", (c) => {
    return c.json({
      status: "degraded",
      engine_version: ENGINE_VERSION,
      thresholds: config.rules,
      warnings: ["no_runs_yet"],
    });
  });

  app.get("/report", (c) => {
    return c.html(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>FOOTING report</title></head>
<body>
<h1>FOOTING</h1>
<p>no_runs_yet: the watcher has not recorded a run, so there is nothing to report.</p>
</body>
</html>`);
  });

  app.notFound((c) => {
    return c.json(
      {
        error: {
          code: "not_found",
          message: `No route matches '${c.req.path}'.`,
        },
      },
      404,
    );
  });

  return app;
}
