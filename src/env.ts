import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(dotenvPath?: string): void {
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
