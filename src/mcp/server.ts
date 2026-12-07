import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { z } from "zod";
import type { FootingConfig } from "../config.js";
import { ENTITY_ID_RE } from "../http/errors.js";
import {
  NoVerdictError,
  UnknownEntityError,
  getLatestVerdictByEntity,
} from "../services/entity-service.js";
import { ENGINE_VERSION } from "../version.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export const CHECK_TREASURY_TOOL = {
  name: "check_treasury",
  description:
    "Return the deterministic reconciliation verdict for a tracked Solana treasury entity. Verdicts cite the filing rows behind them and replay byte-identically. 'unverifiable' means the published trail cannot support a reconciliation; it is never a clean result.",
  inputSchema: {
    type: "object",
    properties: {
      entity: {
        type: "string",
        description: "Entity ID from GET /entities, e.g. 'defi-development-corp'.",
      },
    },
    required: ["entity"],
    additionalProperties: false,
  },
} as const;

export interface McpDeps {
  config: FootingConfig;
  store?: DatabaseSync;
}

const ToolCallParamsSchema = z.object({
  name: z.string(),
  arguments: z.object({ entity: z.string() }).catchall(z.unknown()),
});

type JsonObject = Record<string, unknown>;

function toolErrorResult(message: string): JsonObject {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

function dispatchOne(request: unknown, deps: McpDeps): JsonObject | null {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request: expected an object" },
    };
  }
  const req = request as JsonObject;
  const method = req["method"];
  const hasId = req["id"] !== undefined;
  const id = hasId ? req["id"] : undefined;
  if (typeof method !== "string") {
    if (!hasId) {
      return null;
    }
    return {
      jsonrpc: "2.0",
      id: (id ?? null) as unknown,
      error: { code: -32600, message: "Invalid Request: missing method" },
    };
  }
  if (!hasId) {
    return null;
  }
  const params = req["params"];

  if (method === "initialize") {
    let protocolVersion = MCP_PROTOCOL_VERSION;
    if (
      params !== null &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof (params as JsonObject)["protocolVersion"] === "string"
    ) {
      protocolVersion = (params as JsonObject)["protocolVersion"] as string;
    }
    return {
      jsonrpc: "2.0",
      id: id as unknown,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "footing", version: ENGINE_VERSION },
      },
    };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: id as unknown,
      result: { tools: [CHECK_TREASURY_TOOL] },
    };
  }

  if (method === "tools/call") {
    const parsed = ToolCallParamsSchema.safeParse(params);
    if (!parsed.success) {
      return {
        jsonrpc: "2.0",
        id: id as unknown,
        result: toolErrorResult(
          "invalid_arguments: tools/call needs {name, arguments.entity} with a string entity id",
        ),
      };
    }
    const { name, arguments: args } = parsed.data;
    if (name !== "check_treasury") {
      return {
        jsonrpc: "2.0",
        id: id as unknown,
        result: toolErrorResult(`unknown_tool: no tool '${name}'`),
      };
    }
    const entity = args.entity;
    if (!ENTITY_ID_RE.test(entity)) {
      return {
        jsonrpc: "2.0",
        id: id as unknown,
        result: toolErrorResult(
          `invalid_entity_id: Invalid entity id '${entity}': expected 1-64 lowercase alphanumerics and hyphens.`,
        ),
      };
    }
    if (deps.store === undefined) {
      return {
        jsonrpc: "2.0",
        id: id as unknown,
        result: toolErrorResult(`unknown_entity: no entity '${entity}'`),
      };
    }
    try {
      const { verdictJson } = getLatestVerdictByEntity(deps.store, entity);
      let structured: unknown = null;
      try {
        structured = JSON.parse(verdictJson) as unknown;
      } catch {
        structured = null;
      }
      return {
        jsonrpc: "2.0",
        id: id as unknown,
        result: {
          content: [{ type: "text", text: verdictJson }],
          structuredContent: structured,
          isError: false,
        },
      };
    } catch (err) {
      if (err instanceof UnknownEntityError || err instanceof NoVerdictError) {
        return {
          jsonrpc: "2.0",
          id: id as unknown,
          result: toolErrorResult((err as Error).message),
        };
      }
      throw err;
    }
  }

  return {
    jsonrpc: "2.0",
    id: id as unknown,
    error: { code: -32601, message: `Method not found: '${method}'` },
  };
}

export function handleMcpBody(
  body: unknown,
  deps: McpDeps,
): { status: number; json: unknown } {
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty batch" },
        },
      };
    }
    const out: JsonObject[] = [];
    for (const item of body) {
      const single = dispatchOne(item, deps);
      if (single !== null) {
        out.push(single);
      }
    }
    if (out.length === 0) {
      return { status: 202, json: null };
    }
    return { status: 200, json: out };
  }
  const single = dispatchOne(body, deps);
  if (single === null) {
    return { status: 202, json: null };
  }
  return { status: 200, json: single };
}

function methodNotAllowed(c: {
  header: (name: string, value: string) => void;
  json: (obj: unknown, status: number) => Response;
}): Response {
  c.header("Allow", "POST");
  return c.json(
    {
      error: {
        code: "method_not_allowed",
        message: "GET /mcp is not supported; use POST /mcp.",
      },
    },
    405,
  );
}

export function registerMcpRoutes(app: Hono, deps: McpDeps): void {
  app.post("/mcp", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON" },
        },
        400,
      );
    }
    const { status, json } = handleMcpBody(body, deps);
    if (status === 202 || json === null) {
      return c.body(null, 202);
    }
    return c.json(json, 200);
  });
  app.get("/mcp", (c) => methodNotAllowed(c));
  app.put("/mcp", (c) => methodNotAllowed(c));
  app.delete("/mcp", (c) => methodNotAllowed(c));
  app.patch("/mcp", (c) => methodNotAllowed(c));
}
