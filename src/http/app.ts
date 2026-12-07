import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { FootingConfig } from "../config.js";
import {
  registerEntityRoutes,
  registerHealthRoute,
  registerVerdictRoutes,
} from "./routes.js";

export type AppDeps = {
  config: FootingConfig;
  store?: DatabaseSync;
};

export function createApp(deps: AppDeps): Hono {
  const { config, store } = deps;
  const app = new Hono();

  registerHealthRoute(app, { config, store });
  registerEntityRoutes(app, { config, store });
  registerVerdictRoutes(app, { config, store });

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
