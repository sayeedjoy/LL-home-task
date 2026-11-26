import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const textDir = new URL("../../test/fixtures/text/", import.meta.url);
const pdfDir = new URL("../../../../docs/take-home-assignment/fixtures/documents/", import.meta.url);

export const FIXTURE_NAMES = [
  "invoice-001",
  "invoice-001.v2",
  "lease-excerpt-001",
  "market-report-excerpt-001",
] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

/** Raw unpdf output captured from the fixture PDFs (see test/fixtures/text). */
export function fixtureText(name: FixtureName): string {
  return readFileSync(fileURLToPath(new URL(`${name}.txt`, textDir)), "utf8");
}

export function fixturePdfPath(name: FixtureName): string {
  return fileURLToPath(new URL(`${name}.pdf`, pdfDir));
}

export function fixturePdf(name: FixtureName): Buffer {
  return readFileSync(fixturePdfPath(name));
}
