import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function resolveHostname(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOST || "127.0.0.1";
}

export function loadEnv(dotenvPath?: string): void {
  if (process.env.FOOTING_SKIP_DOTENV === "1") {
    return;
  }
  const target = dotenvPath ?? resolve(process.cwd(), ".env");
  if (!existsSync(target)) {
    return;
  }
  try {
    process.loadEnvFile(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return;
    }
    throw err;
  }
}
