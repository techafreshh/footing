import { describe, expect, it } from "vitest";
import {
  canonicalHash,
  canonicalize,
  roundRatio,
  roundSol,
  roundUsd,
  sha256Hex,
} from "../../src/domain/canonical.js";

describe("canonicalize/hash", () => {
  it("is invariant under key order", () => {
    const a = canonicalize({ b: 2, a: 1 });
    const b = canonicalize({ a: 1, b: 2 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":1,"b":2}');
  });

  it("sorts nested keys and keeps arrays in order", () => {
    const one = canonicalize({ z: [{ b: 2, a: 1 }, 3] });
    const two = canonicalize({ z: [{ a: 1, b: 2 }, 3] });
    expect(one).toBe(two);
    expect(canonicalize([1, 2])).not.toBe(canonicalize([2, 1]));
  });

  it("normalizes -0 to 0", () => {
    expect(canonicalize(-0)).toBe("0");
    expect(canonicalize(0)).toBe("0");
    expect(canonicalize(-0)).toBe(canonicalize(0));
    expect(canonicalize({ a: -0 })).toBe(canonicalize({ a: 0 }));
  });

  it("throws on non-finite numbers", () => {
    expect(() => canonicalize(NaN)).toThrow(TypeError);
    expect(() => canonicalize(Infinity)).toThrow(TypeError);
    expect(() => canonicalize(-Infinity)).toThrow(TypeError);
    expect(() => canonicalize({ a: NaN })).toThrow(TypeError);
    expect(() => canonicalize([Infinity])).toThrow(TypeError);
  });

  it("throws on undefined/function/symbol/bigint", () => {
    expect(() => canonicalize(undefined)).toThrow(TypeError);
    expect(() => canonicalize({ a: undefined })).toThrow(TypeError);
    expect(() => canonicalize([undefined])).toThrow(TypeError);
    expect(() => canonicalize(() => 1)).toThrow(TypeError);
    expect(() => canonicalize(Symbol("s"))).toThrow(TypeError);
    expect(() => canonicalize(10n)).toThrow(TypeError);
  });

  it("matches known vector for string test", () => {
    expect(sha256Hex("test")).toBe(
      "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    );
    expect(canonicalHash("test")).toBe(
      "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    );
  });

  it("hashes canonical form for objects independent of key order", () => {
    expect(canonicalHash({ b: 2, a: 1 })).toBe(canonicalHash({ a: 1, b: 2 }));
  });

  it("rounds for display only", () => {
    expect(roundUsd(1.125)).toBe(1.13);
    expect(roundUsd(1.124)).toBe(1.12);
    expect(roundSol(1.1234567899)).toBe(1.12345679);
    expect(roundRatio(0.12345)).toBe(0.1235);
    expect(roundRatio(0.25)).toBe(0.25);
  });
});
