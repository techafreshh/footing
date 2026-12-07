import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import type { FootingConfig } from "../config.js";
import { canonicalize } from "../domain/canonical.js";
import { ENTITY_ID_RE, HASH_RE, errorResponse, isHashParam } from "./errors.js";
import {
  NoVerdictError,
  UnknownEntityError,
  getLatestVerdictByEntity,
  listEntitiesWithVerdicts,
} from "../services/entity-service.js";
import { getDenominators, getHealth } from "../services/health-service.js";
import {
  ReplayMismatchError,
  UnknownVerdictError,
  replayVerdict,
} from "../services/verdict-service.js";

export type RouteDeps = {
  config: FootingConfig;
  store?: DatabaseSync;
};

const JSON_UTF8 = "application/json; charset=utf-8";

function jsonBytes(body: string, status: number, cacheControl: string): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": JSON_UTF8,
      "cache-control": cacheControl,
    },
  });
}

export function registerEntityRoutes(app: Hono, deps: RouteDeps): void {
  const { config, store } = deps;
  app.get("/entities", (c) => {
    const denominators = getDenominators(store, config);
    const entities =
      store === undefined ? [] : listEntitiesWithVerdicts(store);
    const body = canonicalize({
      coin: config.coin,
      denominators,
      entities,
    });
    return jsonBytes(body, 200, "no-store");
  });
}

export function registerVerdictRoutes(app: Hono, deps: RouteDeps): void {
  const { store } = deps;
  app.get("/verdict/:param", (c) => {
    const param = c.req.param("param");
    if (isHashParam(param)) {
      if (!HASH_RE.test(param)) {
        return errorResponse(
          400,
          "invalid_hash",
          `Invalid hash '${param}': expected sha256: plus 64 lowercase hex.`,
        );
      }
      if (store === undefined) {
        return errorResponse(
          404,
          "unknown_hash",
          `No stored verdict for '${param}'.`,
        );
      }
      try {
        const bytes = replayVerdict(store, param);
        return jsonBytes(bytes, 200, "public, max-age=31536000, immutable");
      } catch (err) {
        if (err instanceof ReplayMismatchError) {
          return errorResponse(500, err.code, err.message);
        }
        if (err instanceof UnknownVerdictError) {
          return errorResponse(404, err.code, err.message);
        }
        throw err;
      }
    }
    if (!ENTITY_ID_RE.test(param)) {
      return errorResponse(
        400,
        "invalid_entity_id",
        `Invalid entity id '${param}': expected 1-64 lowercase alphanumerics and hyphens.`,
      );
    }
    if (store === undefined) {
      return errorResponse(404, "unknown_entity", `No entity '${param}'.`);
    }
    try {
      const { verdictJson } = getLatestVerdictByEntity(store, param);
      return jsonBytes(verdictJson, 200, "no-store");
    } catch (err) {
      if (err instanceof UnknownEntityError) {
        return errorResponse(404, err.code, err.message);
      }
      if (err instanceof NoVerdictError) {
        return errorResponse(404, err.code, err.message);
      }
      throw err;
    }
  });
}

export function registerHealthRoute(app: Hono, deps: RouteDeps): void {
  const { config, store } = deps;
  app.get("/health", (c) => {
    void c;
    const body = canonicalize(getHealth(store, config));
    return jsonBytes(body, 200, "no-store");
  });
}
