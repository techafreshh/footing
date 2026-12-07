import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { FootingConfig } from "../config.js";
import { registerMcpRoutes } from "../mcp/server.js";
import { registerReportRoute } from "./report.js";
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
  registerReportRoute(app, { config, store });
  registerMcpRoutes(app, { config, store });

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
