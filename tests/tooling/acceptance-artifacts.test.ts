import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";
import { canonicalize } from "../../src/domain/canonical.js";
import { getHealth } from "../../src/services/health-service.js";

// Static guards for the issue-8 judging artifacts: deploy units, README
// contract strings, health-body secret absence, and the dependency ban.
// Runtime behavior is proven by scripts/acceptance.sh; this file keeps the
// artifacts honest inside `npm test`.

const DEPLOY_FILES = [
  "deploy/footing.service",
  "deploy/footing-watch.service",
  "deploy/footing-watch.timer",
  "deploy/Caddyfile.example",
];

const REQUIRED_README_STRINGS = [
  "FOOTING compares arithmetic",
  "not affiliated with Coingecko",
  "chaperone",
  "kintsugi",
  "gatekeep",
  "no code reused",
  "npm run seed:fixtures",
  "GET /verdict/",
];

const FORBIDDEN_DEP = /openai|anthropic|typeorm|prisma|react|vue|chart/;

describe("deploy artifacts", () => {
  it("ships the systemd units, timer, and Caddy example", () => {
    for (const file of DEPLOY_FILES) {
      expect(existsSync(join(process.cwd(), file)), file).toBe(true);
    }
  });

  it("runs the watcher on a 6-hour systemd schedule", () => {
    const timer = readFileSync(
      join(process.cwd(), "deploy/footing-watch.timer"),
      "utf-8",
    );
    expect(timer).toContain("OnCalendar");
    expect(timer).toContain("00/6:00:00");
    expect(timer).toContain("Persistent=true");
    expect(timer).toContain("WantedBy=timers.target");
  });

  it("documents the footing service user, workdir, env file, and restart policy", () => {
    const service = readFileSync(
      join(process.cwd(), "deploy/footing.service"),
      "utf-8",
    );
    expect(service).toContain("User=footing");
    expect(service).toContain("WorkingDirectory=/var/lib/footing");
    expect(service).toContain("ExecStart=/usr/bin/node /opt/footing/dist/index.js");
    expect(service).toContain("EnvironmentFile=/etc/footing/footing.env");
    expect(service).toContain("Restart=always");
  });

  it("proxies to the loopback API in the Caddy example", () => {
    const caddy = readFileSync(
      join(process.cwd(), "deploy/Caddyfile.example"),
      "utf-8",
    );
    expect(caddy).toContain("reverse_proxy 127.0.0.1:3000");
  });
});

describe("README judging contract", () => {
  it("contains every required grep string", () => {
    const readme = readFileSync(join(process.cwd(), "README.md"), "utf-8");
    for (const needle of REQUIRED_README_STRINGS) {
      expect(readme, needle).toContain(needle);
    }
  });
});

describe("secret and dependency hygiene", () => {
  it("canonical /health body carries no key material", () => {
    const body = canonicalize(
      getHealth(undefined, loadConfig("config/footing.config.json")),
    );
    expect(body).not.toContain("x-cg-pro-api-key");
    expect(body).not.toContain("api_key");
  });

  it("package.json bans LLM/ORM/UI/chart dependencies", () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf-8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name, name).not.toMatch(FORBIDDEN_DEP);
    }
  });
});
