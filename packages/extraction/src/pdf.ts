import { extractText, getDocumentProxy } from "unpdf";

export class PdfParseError extends Error {
  override name = "PdfParseError";
}

/** Extract plain text from PDF bytes. Throws PdfParseError on unreadable or text-less PDFs. */
export async function parsePdf(bytes: Uint8Array): Promise<string> {
  let text: string;
  try {
    // unpdf may transfer/detach the buffer; give it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    ({ text } = await extractText(pdf, { mergePages: true }));
  } catch (error) {
    throw new PdfParseError(`could not parse PDF: ${(error as Error).message}`);
  }
  if (text.trim().length === 0) throw new PdfParseError("PDF contains no extractable text");
  return text;
}
