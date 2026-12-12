import { parseRogalandMortgageDetailsPairs } from "./rogalandMortgageHtml.js";
import type { MortgageHtmlParseLimits, MortgageHtmlParseResult } from "../../shared/mortgageBankEvidence.js";

const LABELS = [
  { label: "Opprinnelig lånebeløp", value: /^[−+-]?\d[\d .]*(?:,\d{1,2})?(?:\s+k\s*r)?$/iu },
  { label: "Restgjeld", value: /^[−+-]?\d[\d .]*(?:,\d{1,2})?(?:\s+k\s*r)?$/iu },
  { label: "Nominell rente", value: /^[+-]?\d+(?:[.,]\d{1,2})?\s*%$/u },
  { label: "Effektiv rente", value: /^[+-]?\d+(?:[.,]\d{1,2})?\s*%$/u },
  { label: "Nedbetalt dato", value: /^(?:[a-zæøå]+\s+\d{4}|\d{1,4}[./-]\d{1,2}[./-]\d{1,4})$/iu },
] as const;

export function parseRogalandMortgageDetailsPdfText(
  text: string,
  limits: MortgageHtmlParseLimits
): MortgageHtmlParseResult {
  if (!Number.isSafeInteger(limits.maxSourceCharacters) || limits.maxSourceCharacters <= 0) {
    throw new RangeError("Mortgage PDF text limit must be a positive safe integer.");
  }
  if (text.length > limits.maxSourceCharacters) {
    throw new RangeError("Mortgage PDF text exceeds the configured character limit.");
  }
  if (!/\bRogaland\s+Sparebank\b/iu.test(text) || !/\bLånedetaljer\b/iu.test(text)) {
    return {
      ...parseRogalandMortgageDetailsPairs([]),
      role: "unknown",
    };
  }
  const lines = text.split(/\r?\n/u).map((line) =>
    line.replace(/[\u00a0\u202f]/gu, " ").trim()
  );
  const pairs: { sourceLabel: string; sourceValue: string }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    for (const { label, value } of LABELS) {
      if (!line.toLocaleLowerCase("nb-NO").startsWith(label.toLocaleLowerCase("nb-NO"))) continue;
      const remainder = line.slice(label.length).replace(/^\s*:?\s*/u, "").trim();
      const candidate = remainder === "" ? lines[index + 1] ?? "" : remainder;
      pairs.push({ sourceLabel: label, sourceValue: value.test(candidate) ? candidate : "" });
      break;
    }
  }
  return parseRogalandMortgageDetailsPairs(pairs);
}
