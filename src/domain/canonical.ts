import { createHash } from "node:crypto";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSerializable(value: unknown): void {
  if (value === undefined) {
    throw new TypeError("canonicalize: undefined is not supported");
  }
  if (typeof value === "function") {
    throw new TypeError("canonicalize: function is not supported");
  }
  if (typeof value === "symbol") {
    throw new TypeError("canonicalize: symbol is not supported");
  }
  if (typeof value === "bigint") {
    throw new TypeError("canonicalize: bigint is not supported");
  }
}

export function canonicalize(value: unknown): string {
  assertSerializable(value);
  if (value === null) {
    return "null";
  }
  const t = typeof value;
  if (t === "boolean") {
    return value === true ? "true" : "false";
  }
  if (t === "number") {
    const n = value as number;
    if (!Number.isFinite(n)) {
      throw new TypeError("canonicalize: non-finite number is not supported");
    }
    const normalized = Object.is(n, -0) ? 0 : n;
    return JSON.stringify(normalized) as string;
  }
  if (t === "string") {
    return JSON.stringify(value) as string;
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      parts.push(canonicalize(item));
    }
    return `[${parts.join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const v = (value as Record<string, unknown>)[key];
      assertSerializable(v);
      parts.push(`${JSON.stringify(key)}:${canonicalize(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new TypeError("canonicalize: unsupported value type");
}

export function sha256Hex(text: string): string {
  const hex = createHash("sha256").update(text, "utf8").digest("hex");
  return `sha256:${hex}`;
}

export function canonicalHash(value: unknown): string {
  if (typeof value === "string") {
    return sha256Hex(value);
  }
  return sha256Hex(canonicalize(value));
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

export function roundUsd(n: number): number {
  return normalizeZero(Math.round(n * 100) / 100);
}

export function roundSol(n: number): number {
  return normalizeZero(Math.round(n * 1e9) / 1e9);
}

export function roundRatio(n: number): number {
  return normalizeZero(Math.round(n * 1e4) / 1e4);
}
