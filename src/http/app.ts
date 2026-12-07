import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import type { FootingConfig } from "../config.js";
import { getHealth } from "../services/health-service.js";
import {
  ReplayMismatchError,
  UnknownVerdictError,
  replayVerdict,
} from "../services/verdict-service.js";

export type AppDeps = {
  config: FootingConfig;
  store?: DatabaseSync;
};

export function createApp(deps: AppDeps): Hono {
  const { config, store } = deps;
  const app = new Hono();

  app.get("/health", (c) => {
    return c.json(getHealth(store, config));
  });

  app.get("/verdict/:hash", (c) => {
    const hash = c.req.param("hash");
    if (store === undefined) {
      return c.json(
        {
          error: {
            code: "unknown_verdict",
            message: `No verdict stored for '${hash}'.`,
          },
        },
        404,
      );
    }
    try {
      const bytes = replayVerdict(store, hash);
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (err) {
      if (err instanceof ReplayMismatchError) {
        return c.json(
          {
            error: {
              code: "replay_mismatch",
              message: err.message,
            },
          },
          500,
        );
      }
      if (err instanceof UnknownVerdictError) {
        return c.json(
          {
            error: {
              code: "unknown_verdict",
              message: err.message,
            },
          },
          404,
        );
      }
      throw err;
    }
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
