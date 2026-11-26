import { describe, expect, it } from "vitest";
import { parsePdf, PdfParseError } from "./pdf.js";
import { FIXTURE_NAMES, fixturePdf, fixtureText } from "./testing/fixtures.js";

describe("parsePdf", () => {
  it("produces the captured fixture text (guards against parser drift)", async () => {
    for (const name of FIXTURE_NAMES) {
      expect(await parsePdf(fixturePdf(name))).toBe(fixtureText(name));
    }
  });
  it("throws PdfParseError on garbage", async () => {
    await expect(parsePdf(Buffer.from("%PDF-1.4 not really"))).rejects.toBeInstanceOf(PdfParseError);
  });
});
