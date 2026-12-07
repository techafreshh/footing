import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/http/app.js";

const app = createApp({ config: loadConfig("config/footing.config.json") });

describe("/health", () => {
  it("returns 200 JSON with engine version, thresholds, and status", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const text = await res.text();
    expect(text).toContain('"engine_version":"1.0.0"');
    const body = JSON.parse(text) as {
      status: string;
      thresholds: Record<string, unknown>;
    };
    expect(["ok", "degraded"]).toContain(body.status);
    for (const key of ["r1_balance_tolerance", "r2_price_band", "freshness_days"]) {
      expect(body.thresholds).toHaveProperty(key);
    }
  });
});

describe("/report", () => {
  it("returns placeholder HTML", async () => {
    const res = await app.request("/report");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const text = await res.text();
    expect(text).toContain("FOOTING");
    expect(text).toContain("no_runs_yet");
  });
});

describe("unknown routes", () => {
  it("returns 404 JSON error shape", async () => {
    const res = await app.request("/nonexistent-xyz");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error).toBeDefined();
    expect(typeof body.error.code).toBe("string");
  });
});
