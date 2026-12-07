// Read-only Solana chain reader over raw JSON-RPC. No SDK dependency: two
// POST methods only, each at finalized commitment, with an injectable fetch
// for deterministic tests. Any transport, shape, owner, or withdrawer
// anomaly throws ChainReadError so callers fail closed.

export const STAKE_PROGRAM_ID =
  "Stake11111111111111111111111111111111111111";

export const SOLANA_COMMITMENT = "finalized" as const;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const BASE58_MAP = new Map<string, number>();
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  const ch = BASE58_ALPHABET[i] as string;
  BASE58_MAP.set(ch, i);
}

export class ChainReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainReadError";
  }
}

export function decodeBase58(input: string): Uint8Array {
  if (typeof input !== "string" || input.length === 0) {
    throw new ChainReadError("solana: base58 input is empty");
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === "1") {
    zeros += 1;
  }
  const size = ((input.length - zeros) * 733) / 1000 + 1;
  const digits = new Uint8Array(Math.ceil(size));
  let length = 0;
  for (let i = zeros; i < input.length; i += 1) {
    const ch = input[i] as string;
    const value = BASE58_MAP.get(ch);
    if (value === undefined) {
      throw new ChainReadError("solana: invalid base58 character");
    }
    let carry = value;
    let j = 0;
    for (
      let k = digits.length - 1;
      (carry !== 0 || j < length) && k >= 0;
      k -= 1, j += 1
    ) {
      carry += 58 * (digits[k] as number);
      digits[k] = carry % 256;
      carry = Math.floor(carry / 256);
    }
    length = j;
  }
  let start = digits.length - length;
  while (start < digits.length && digits[start] === 0) {
    start += 1;
  }
  const out = new Uint8Array(zeros + (digits.length - start));
  out.fill(0, 0, zeros);
  out.set(digits.slice(start), zeros);
  return out;
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return "";
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1;
  }
  const size = ((bytes.length - zeros) * 138) / 100 + 1;
  const digits = new Uint8Array(Math.ceil(size));
  let length = 0;
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i] as number;
    let j = 0;
    for (
      let k = digits.length - 1;
      (carry !== 0 || j < length) && k >= 0;
      k -= 1, j += 1
    ) {
      carry += 256 * (digits[k] as number);
      digits[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let start = digits.length - length;
  while (start < digits.length && digits[start] === 0) {
    start += 1;
  }
  let out = "1".repeat(zeros);
  for (let i = start; i < digits.length; i += 1) {
    out += BASE58_ALPHABET[digits[i] as number] as string;
  }
  return out;
}

export function decodeBase5832(input: string): Uint8Array {
  const bytes = decodeBase58(input);
  if (bytes.length !== 32) {
    throw new ChainReadError("solana: base58 address must decode to 32 bytes");
  }
  return bytes;
}

// Stake account data is exactly 200 bytes; the withdraw authority occupies
// bytes [44, 76). The caller supplies the expected program owner so the
// check stays explicit at the call site.
export function parseStakeWithdrawAuthority(
  dataBase64: string,
  owner: string,
  expectedWithdrawer: string,
): string {
  if (owner !== STAKE_PROGRAM_ID) {
    throw new ChainReadError("solana: stake account owner mismatch");
  }
  let raw: Buffer;
  try {
    raw = Buffer.from(dataBase64, "base64");
  } catch {
    throw new ChainReadError("solana: stake account data is not base64");
  }
  if (raw.length !== 200) {
    throw new ChainReadError("solana: stake account data must be 200 bytes");
  }
  const withdrawerBytes = new Uint8Array(raw.subarray(44, 76));
  const withdrawer = encodeBase58(withdrawerBytes);
  if (withdrawer !== expectedWithdrawer) {
    throw new ChainReadError("solana: stake withdraw authority mismatch");
  }
  return withdrawer;
}

export interface ChainReadResult {
  totalLamports: string;
  slot: number | null;
}

export interface SolanaChainReader {
  readEntity(
    address: string,
    stakeAccounts: string[],
  ): Promise<ChainReadResult>;
}

export interface CreateSolanaChainReaderOptions {
  endpoint: string;
  commitment?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const READER_TIMEOUT_MS = 15000;
let rpcId = 0;

function normalizeSlot(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : null;
}

function extractSlot(body: unknown): number | null {
  if (body !== null && typeof body === "object") {
    const result = (body as Record<string, unknown>)["result"];
    if (result !== null && typeof result === "object") {
      const context = (result as Record<string, unknown>)["context"];
      if (context !== null && typeof context === "object") {
        return normalizeSlot((context as Record<string, unknown>)["slot"]);
      }
    }
  }
  return null;
}

export function resolveSolanaRpcUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const raw = env.SOLANA_RPC_URL;
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function createSolanaChainReader(
  options: CreateSolanaChainReaderOptions,
): SolanaChainReader {
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const commitment = options.commitment ?? SOLANA_COMMITMENT;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? READER_TIMEOUT_MS;
  if (endpoint === "") {
    throw new ChainReadError("solana: endpoint is empty");
  }

  async function post(method: string, params: unknown[]): Promise<unknown> {
    rpcId += 1;
    const id = rpcId;
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ChainReadError(
        `solana: ${method} transport failed: ${(err as Error).message}`,
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ChainReadError(
        `solana: ${method} returned HTTP ${response.status}`,
      );
    }
    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      throw new ChainReadError(
        `solana: ${method} unreadable body: ${(err as Error).message}`,
      );
    }
    let body: unknown;
    try {
      body = text === "" ? null : (JSON.parse(text) as unknown);
    } catch {
      throw new ChainReadError(`solana: ${method} returned non-JSON body`);
    }
    if (body !== null && typeof body === "object") {
      const record = body as Record<string, unknown>;
      if (record["error"] !== undefined && record["error"] !== null) {
        const detail =
          typeof record["error"] === "object"
            ? JSON.stringify(record["error"])
            : String(record["error"]);
        throw new ChainReadError(`solana: ${method} error: ${detail}`);
      }
    }
    return body;
  }

  return {
    async readEntity(
      address: string,
      stakeAccounts: string[],
    ): Promise<ChainReadResult> {
      decodeBase5832(address);
      for (const stake of stakeAccounts) {
        decodeBase5832(stake);
      }
      const balanceBody = await post("getBalance", [
        address,
        { commitment },
      ]);
      if (
        balanceBody === null ||
        typeof balanceBody !== "object" ||
        Array.isArray(balanceBody)
      ) {
        throw new ChainReadError("solana: getBalance malformed response");
      }
      const balanceResult = (balanceBody as Record<string, unknown>)["result"];
      if (
        balanceResult === null ||
        typeof balanceResult !== "object" ||
        Array.isArray(balanceResult)
      ) {
        throw new ChainReadError("solana: getBalance malformed result");
      }
      const balanceValue = (balanceResult as Record<string, unknown>)["value"];
      if (
        typeof balanceValue !== "number" ||
        !Number.isFinite(balanceValue) ||
        !Number.isInteger(balanceValue) ||
        balanceValue < 0
      ) {
        throw new ChainReadError("solana: getBalance malformed value");
      }
      let slot = extractSlot(balanceBody);
      let total = BigInt(balanceValue);
      for (const stake of stakeAccounts) {
        const infoBody = await post("getAccountInfo", [
          stake,
          { encoding: "base64", commitment },
        ]);
        if (
          infoBody === null ||
          typeof infoBody !== "object" ||
          Array.isArray(infoBody)
        ) {
          throw new ChainReadError("solana: getAccountInfo malformed response");
        }
        const infoResult = (infoBody as Record<string, unknown>)["result"];
        if (
          infoResult === null ||
          typeof infoResult !== "object" ||
          Array.isArray(infoResult)
        ) {
          throw new ChainReadError("solana: getAccountInfo malformed result");
        }
        const accountValue = (infoResult as Record<string, unknown>)["value"];
        if (accountValue === null || accountValue === undefined) {
          throw new ChainReadError("solana: stake account not found");
        }
        if (typeof accountValue !== "object" || Array.isArray(accountValue)) {
          throw new ChainReadError("solana: getAccountInfo malformed value");
        }
        const record = accountValue as Record<string, unknown>;
        const owner = record["owner"];
        if (typeof owner !== "string") {
          throw new ChainReadError("solana: getAccountInfo malformed owner");
        }
        const lamports = record["lamports"];
        if (
          typeof lamports !== "number" ||
          !Number.isFinite(lamports) ||
          !Number.isInteger(lamports) ||
          lamports < 0
        ) {
          throw new ChainReadError("solana: getAccountInfo malformed lamports");
        }
        const data = record["data"];
        if (!Array.isArray(data) || data.length < 1) {
          throw new ChainReadError("solana: getAccountInfo malformed data");
        }
        const [encoded, encoding] = data as unknown[];
        if (encoding !== "base64" || typeof encoded !== "string") {
          throw new ChainReadError("solana: getAccountInfo unexpected encoding");
        }
        parseStakeWithdrawAuthority(encoded, owner, address);
        total += BigInt(lamports);
        const stakeSlot = extractSlot(infoBody);
        if (slot === null && stakeSlot !== null) {
          slot = stakeSlot;
        }
      }
      return { totalLamports: total.toString(), slot };
    },
  };
}
