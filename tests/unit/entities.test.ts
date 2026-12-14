import { describe, expect, it } from "vitest";
import {
  ENTITIES_MAX_PAGES,
  ENTITIES_PER_PAGE,
  extractEntityRows,
} from "../../src/clients/entities.js";

describe("entities paging constants", () => {
  it("keeps the live entities/list paging contract", () => {
    expect(ENTITIES_PER_PAGE).toBe(250);
    expect(ENTITIES_MAX_PAGES).toBe(10);
  });
});

describe("extractEntityRows", () => {
  it("returns bare-array object rows and drops scalar items", () => {
    const body = [
      { id: "a", name: "Alpha" },
      "nope",
      42,
      null,
      ["nested"],
      { slug: "b" },
    ];
    expect(extractEntityRows(body)).toEqual([
      { id: "a", name: "Alpha" },
      { slug: "b" },
    ]);
  });

  it("returns rows from the first array-valued property of an enveloped object", () => {
    const body = { companies: [{ id: "c" }, "junk", 7] };
    expect(extractEntityRows(body)).toEqual([{ id: "c" }]);
  });

  it("returns [] for scalar and null bodies", () => {
    expect(extractEntityRows("text")).toEqual([]);
    expect(extractEntityRows(42)).toEqual([]);
    expect(extractEntityRows(null)).toEqual([]);
  });

  it("returns [] for objects with no array-valued property", () => {
    expect(extractEntityRows({})).toEqual([]);
    expect(extractEntityRows({ ok: true, total: 3 })).toEqual([]);
  });
});
