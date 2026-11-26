import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIELD_DEFINITIONS } from "./fields.js";

const fixture = fileURLToPath(
  new URL("../../../docs/take-home-assignment/fixtures/expected-fields.json", import.meta.url),
);

describe("FIELD_DEFINITIONS", () => {
  it("matches the brief's expected-fields.json exactly", () => {
    expect(FIELD_DEFINITIONS).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
  });
});
