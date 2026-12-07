import { canonicalize } from "../domain/canonical.js";

export const ENTITY_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const HASH_RE = /^sha256:[0-9a-f]{64}$/;

export function isHashParam(param: string): boolean {
  return param.startsWith("sha256:");
}

export function isValidEntityId(id: string): boolean {
  return ENTITY_ID_RE.test(id);
}

export function isValidHash(hash: string): boolean {
  return HASH_RE.test(hash);
}

function errorBody(code: string, message: string): string {
  return canonicalize({ error: { code, message } });
}

export function errorResponse(
  status: 400 | 404 | 500,
  code: string,
  message: string,
): Response {
  return new Response(errorBody(code, message), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function entityError(
  status: 400 | 404 | 500,
  code: string,
  message: string,
): Response {
  return errorResponse(status, code, message);
}
