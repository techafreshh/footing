import { createInterface } from "node:readline";
import { loadConfig } from "../config.js";
import { loadEnv } from "../env.js";
import { closeDatabase, openDatabase } from "../db/database.js";
import { handleMcpBody } from "./server.js";

loadEnv();
const config = loadConfig();
const store = openDatabase();

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line: string) => {
  if (line.trim() === "") {
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(line) as unknown;
  } catch {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } })}\n`,
    );
    return;
  }
  try {
    const { json } = handleMcpBody(body, { config, store });
    if (json !== null) {
      process.stdout.write(`${JSON.stringify(json)}\n`);
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: (err as Error).message } })}\n`,
    );
  }
});

rl.on("close", () => {
  closeDatabase(store);
});
