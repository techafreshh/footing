import { readFileSync } from "node:fs";
import { z } from "zod";

const entityExcludeSchema = z.object({
  id: z.string().min(1),
  reason: z.string().min(1),
});

export const configSchema = z.object({
  coin: z.literal("solana"),
  entities: z.object({
    include: z.array(z.string()),
    exclude: z.array(entityExcludeSchema),
  }),
  rules: z.object({
    r1_balance_tolerance: z.number().nonnegative(),
    r2_price_band: z.number().nonnegative(),
    r3_cost_basis_tolerance: z.number().nonnegative(),
    r3_cost_basis_floor_usd: z.number().nonnegative(),
    r5_chain_tolerance_sol: z.number().nonnegative(),
    freshness_days: z.number().int().positive(),
  }),
  ingest: z.object({
    per_page: z.number().int().positive(),
    max_pages: z.number().int().positive(),
    max_price_lookups_per_run: z.number().int().positive(),
  }),
  coingecko: z.object({
    min_interval_ms: z.number().int().nonnegative(),
    max_attempts: z.number().int().positive(),
  }),
  watcher: z.object({
    interval_hours: z.number().positive(),
  }),
  chain: z.object({
    commitment: z.literal("finalized"),
    allowlist: z.string().min(1),
  }),
});

export type FootingConfig = z.infer<typeof configSchema>;

const DEFAULT_CONFIG_PATH = "./config/footing.config.json";

export function resolveConfigPath(): string {
  const value = process.env.FOOTING_CONFIG_PATH;
  return value !== undefined && value !== "" ? value : DEFAULT_CONFIG_PATH;
}

export function loadConfig(path: string = resolveConfigPath()): FootingConfig {
  const raw = readFileSync(path, "utf-8");
  const parsed: unknown = JSON.parse(raw);
  return configSchema.parse(parsed);
}
