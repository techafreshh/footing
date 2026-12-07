import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnv } from "../../src/env.js";

const touched = new Set<string>();
let previous: Map<string, string | undefined> = new Map();

function track(key: string): void {
  if (!touched.has(key)) {
    touched.add(key);
    previous.set(key, process.env[key]);
  }
}

afterEach(() => {
  for (const key of touched) {
    const value = previous.get(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  touched.clear();
  previous = new Map();
});

function probeKey(): string {
  return `FOOTING_ENV_PROBE_${process.pid}`;
}

describe("loadEnv", () => {
  it("picks up variables from a dotenv file", () => {
    const key = probeKey();
    track(key);
    delete process.env[key];
    const dir = mkdtempSync(join(tmpdir(), "footing-env-"));
    try {
      const dotenvPath = join(dir, ".env");
      writeFileSync(dotenvPath, `${key}=probe-value\n`, "utf-8");
      loadEnv(dotenvPath);
      expect(process.env[key]).toBe("probe-value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not overwrite existing environment variables", () => {
    const key = probeKey();
    track(key);
    process.env[key] = "preset";
    const dir = mkdtempSync(join(tmpdir(), "footing-env-"));
    try {
      const dotenvPath = join(dir, ".env");
      writeFileSync(dotenvPath, `${key}=from-file\n`, "utf-8");
      loadEnv(dotenvPath);
      expect(process.env[key]).toBe("preset");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is a no-op when the file does not exist", () => {
    const key = probeKey();
    track(key);
    delete process.env[key];
    const missing = join(
      tmpdir(),
      `footing-env-missing-${process.pid}-${Date.now()}.env`,
    );
    expect(() => loadEnv(missing)).not.toThrow();
    expect(process.env[key]).toBeUndefined();
  });
});
