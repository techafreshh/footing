import { serve } from "@hono/node-server";
import { loadEnv, resolveHostname } from "./env.js";
import { loadConfig } from "./config.js";
import { loadAllowlist } from "./allowlist.js";
import { openDatabase } from "./db/database.js";
import { createApp } from "./http/app.js";

loadEnv();

const config = loadConfig();
try {
  loadAllowlist(config.chain.allowlist);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
const store = openDatabase();
const app = createApp({ config, store });

const rawPort = process.env.PORT;
const port = rawPort !== undefined && rawPort !== "" ? Number(rawPort) : 3000;
const hostname = resolveHostname();

serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`footing listening on http://${hostname}:${port}`);
});
