import { afterEach, describe, expect, it } from "vitest";
import { resolveHostname } from "../../src/env.js";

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

describe("resolveHostname", () => {
  it("defaults to 127.0.0.1 when HOST is unset", () => {
    track("HOST");
    delete process.env.HOST;
    expect(resolveHostname()).toBe("127.0.0.1");
  });

  it("defaults to 127.0.0.1 when HOST is empty", () => {
    track("HOST");
    process.env.HOST = "";
    expect(resolveHostname()).toBe("127.0.0.1");
  });

  it("passes through HOST=0.0.0.0", () => {
    track("HOST");
    process.env.HOST = "0.0.0.0";
    expect(resolveHostname()).toBe("0.0.0.0");
  });

  it("passes through a custom address", () => {
    track("HOST");
    process.env.HOST = "192.168.1.10";
    expect(resolveHostname()).toBe("192.168.1.10");
  });
});
