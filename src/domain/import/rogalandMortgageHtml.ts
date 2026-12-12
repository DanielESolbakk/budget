import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterTypes,
  type TreeAdapter,
} from "parse5";
import type {
  MortgageHtmlParseLimits,
  MortgageHtmlParseResult,
  MortgagePayoffConsistency,
  MortgageDetailFieldEvidence,
  MortgageDocumentIdentityEvidence,
  MortgageDocumentPairingResult,
  MortgageSchedulePeriod,
  MortgageScheduleRowEvidence,
  MortgageScheduleSourceExcerpt,
  MortgageScheduleValidationIssue,
  MortgageScheduleOpeningBalanceEvidence,
  MortgageScheduleValidationResult,
  MortgageScheduleHeaderMapping,
  MortgageScheduleMappingCandidate,
  MortgageSourceRole,
  MortgageEvidenceDocumentVersion,
} from "../../shared/mortgageBankEvidence.js";
import { parseDecimalMinorUnits } from "../money/minorUnits.js";
import { isIsoCalendarDate } from "../date/calendarDate.js";
import type { MortgageIdentityFingerprinter } from "./mortgageIdentityFingerprint.js";

export { createMortgageIdentityFingerprinter } from "./mortgageIdentityFingerprint.js";

export const ROGALAND_MORTGAGE_PARSER_VERSION = "5" as const;

const NORWEGIAN_AMOUNT_PATTERN = /^(-?)(\d{1,3}([ .])\d{3}(?:\3\d{3})*|\d+)(?:,(\d{1,2}))?$/;
const IGNORED_TAGS = new Set(["aside", "footer", "header", "iframe", "nav", "noscript", "script", "style", "template"]);
const HEADER_ALIASES = {
  period: new Set(["termin", "periode", "maned"]),
  principal: new Set(["avdrag"]),
  interest: new Set(["renter"]),
  fee: new Set(["gebyr", "termingebyr"]),
  payment: new Set(["terminbelop", "sum terminbelop", "betalingsbelop", "du betaler"]),
  closingBalance: new Set([
    "restgjeld",
    "gjenstaende restgjeld",
    "saldo etter termin",
    "resterende lan",
  ]),
};
const ORIGINAL_PRINCIPAL_LABELS = new Set([
  "opprinnelig lanebelop",
  "opprinnelig hovedstol",
  "originalt lanebelop",
]);
const REMAINING_PRINCIPAL_LABELS = new Set([
  "restgjeld",
  "gjenstaende gjeld",
  "gjenstaende restgjeld",
]);
const NOMINAL_RATE_LABELS = new Set(["nominell rente", "nominell arlig rente"]);
const EFFECTIVE_RATE_LABELS = new Set(["effektiv rente", "effektiv arlig rente"]);
const PAYMENT_AMOUNT_LABELS = new Set(["terminbelop"]);
const PAYMENT_DAY_LABELS = new Set(["trekkdato"]);
const PAYOFF_DATE_LABELS = new Set(["nedbetalt dato"]);
const SCHEDULE_DUE_DATE_LABELS = new Set(["forfallsdato"]);
const UNSUPPORTED_PRODUCT_TYPE_LABELS = new Set([
  "lanetype",
  "kredittype",
  "loan type",
  "product type",
  "loan product type",
]);
const SOURCE_AS_OF_DATE_LABELS = new Set([
  "utskriftsdato",
  "beregningsdato",
  "dato for beregning",
  "source date",
  "statement date",
  "as of date",
]);
const LOAN_REFERENCE_LABELS = new Set([
  "lanenummer",
  "lanekontonummer",
  "loan number",
  "loan reference",
]);
const LOAN_PART_REFERENCE_LABELS = new Set([
  "lanedel",
  "lanedelsnummer",
  "loan part",
  "loan-part",
  "part reference",
]);
const CURRENCY_LABELS = new Set(["lanevaluta", "valuta", "currency"]);
const OPENING_BALANCE_LABELS = new Set([
  "inngangende saldo",
  "inngaende saldo",
  "inngangssaldo",
  "saldo for perioden",
  "saldo for forste termin",
  "opening balance",
]);
const NORWEGIAN_MONTHS = new Map([
  ["januar", 1], ["jan", 1],
  ["februar", 2], ["feb", 2],
  ["mars", 3],
  ["april", 4], ["apr", 4],
  ["mai", 5],
  ["juni", 6], ["jun", 6],
  ["juli", 7], ["jul", 7],
  ["august", 8], ["aug", 8],
  ["september", 9], ["sep", 9],
  ["oktober", 10], ["okt", 10],
  ["november", 11], ["nov", 11],
  ["desember", 12], ["des", 12],
]);

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlTreeAdapter = DefaultTreeAdapterTypes.DefaultTreeAdapterMap;

interface ScheduleColumns {
  period: number;
  principal: number;
  interest: number;
  fee: number | null;
  payment: number;
  closingBalance: number;
}

function normalizedHeaderProfile(headers: readonly string[]): string[] {
  return headers.map(normalizeLabel).sort();
}

function sameHeaderProfile(left: readonly string[], right: readonly string[]): boolean {
  const normalizedLeft = normalizedHeaderProfile(left);
  const normalizedRight = normalizedHeaderProfile(right);
  return normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((header, index) => header !== "" && header === normalizedRight[index]);
}

export function validateMortgageScheduleHeaderMapping(
  value: unknown
): MortgageScheduleHeaderMapping {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Mortgage schedule mapping must be an object.");
  }
  const record = value as Record<string, unknown>;
  const periodGrouping = record["periodGrouping"];
  if (
    record["role"] !== "schedule" ||
    (periodGrouping !== "verified-year-groups" &&
      periodGrouping !== "year-in-each-period" &&
      periodGrouping !== "not-detected")
  ) {
    throw new Error("Mortgage schedule mapping role or period grouping is unsupported.");
  }
  const sourceHeaders = record["sourceHeaders"];
  const fieldHeaders = record["fieldHeaders"];
  if (
    !Array.isArray(sourceHeaders) ||
    sourceHeaders.length < 5 ||
    sourceHeaders.length > 100 ||
    sourceHeaders.some((header) => typeof header !== "string" || header.trim() === "") ||
    typeof fieldHeaders !== "object" ||
    fieldHeaders === null ||
    Array.isArray(fieldHeaders)
  ) {
    throw new Error("Mortgage schedule mapping headers are invalid.");
  }
  const fields = fieldHeaders as Record<string, unknown>;
  const assignedHeaders = [
    fields["period"],
    fields["principal"],
    fields["interest"],
    fields["fee"],
    fields["payment"],
    fields["closingBalance"],
  ];
  if (
    assignedHeaders.slice(0, 3).some((header) =>
      typeof header !== "string" || header.trim() === ""
    ) ||
    (fields["fee"] !== undefined && fields["fee"] !== null &&
      (typeof fields["fee"] !== "string" || fields["fee"].trim() === "")) ||
    assignedHeaders.slice(4).some((header) =>
      typeof header !== "string" || header.trim() === ""
    ) ||
    assignedHeaders.some((header) => header !== undefined && header !== null &&
      (typeof header !== "string" ||
        sourceHeaders.filter((candidate) =>
          typeof candidate === "string" &&
          normalizeLabel(candidate) === normalizeLabel(header)
        ).length !== 1)
    )
  ) {
    throw new Error("Mortgage schedule mapping must assign each field to one unique source header.");
  }
  const mappedHeaders = assignedHeaders.filter(
    (header): header is string => typeof header === "string"
  );
  if (new Set(mappedHeaders.map(normalizeLabel)).size !== mappedHeaders.length) {
    throw new Error("Mortgage schedule mapping cannot assign one header to multiple fields.");
  }

  const validatedFields = {
    period: fields["period"] as string,
    principal: fields["principal"] as string,
    interest: fields["interest"] as string,
    ...(fields["fee"] === undefined
      ? {}
      : { fee: fields["fee"] as string | null }),
    payment: fields["payment"] as string,
    closingBalance: fields["closingBalance"] as string,
  };
  return {
    role: "schedule",
    periodGrouping,
    sourceHeaders: [...sourceHeaders] as string[],
    fieldHeaders: validatedFields,
  };
}

function isElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node;
}

function childNodes(node: HtmlNode): readonly HtmlNode[] {
  return "childNodes" in node ? node.childNodes : [];
}

function collectElements(root: HtmlNode, matches: (element: HtmlElement) => boolean): HtmlElement[] {
  const found: HtmlElement[] = [];

  function visit(node: HtmlNode): void {
    if (isElement(node)) {
      if (IGNORED_TAGS.has(node.tagName)) return;
      if (matches(node)) found.push(node);
    }
    for (const child of childNodes(node)) visit(child);
  }

  visit(root);
  return found;
}

function collectTableRows(table: HtmlElement): HtmlElement[] {
  const rows: HtmlElement[] = [];

  function visit(node: HtmlNode): void {
    if (isElement(node)) {
      if (node !== table && (node.tagName === "table" || IGNORED_TAGS.has(node.tagName))) return;
      if (node.tagName === "tr") rows.push(node);
    }
    for (const child of childNodes(node)) visit(child);
  }

  for (const child of childNodes(table)) visit(child);
  return rows;
}

function assertWithinStructuralLimits(
  root: HtmlNode,
  limits: MortgageHtmlParseLimits
): void {
  let elementCount = 0;

  function visit(node: HtmlNode, depth: number): void {
    let childDepth = depth;
    if (isElement(node)) {
      elementCount += 1;
      childDepth += 1;
      if (elementCount > limits.maxElements) {
        throw new RangeError("Mortgage HTML exceeds the configured element limit.");
      }
      if (childDepth > limits.maxDepth) {
        throw new RangeError("Mortgage HTML exceeds the configured nesting limit.");
      }
    }
    for (const child of childNodes(node)) visit(child, childDepth);
  }

  visit(root, 0);
}

function createBoundedTreeAdapter(limits: MortgageHtmlParseLimits): TreeAdapter<HtmlTreeAdapter> {
  let elementCount = 0;
  return {
    ...defaultTreeAdapter,
    onElementCreated(_element, context) {
      elementCount += 1;
      if (elementCount > limits.maxElements) {
        throw new RangeError("Mortgage HTML exceeds the configured element limit.");
      }

      let depth = 1;
      let parent: HtmlTreeAdapter["parentNode"] | null = context.intendedParent;
      while (parent !== null && isElement(parent)) {
        depth += 1;
        parent = parent.parentNode;
      }
      if (depth > limits.maxDepth) {
        throw new RangeError("Mortgage HTML exceeds the configured nesting limit.");
      }
    },
  };
}

function isCell(node: HtmlNode): node is HtmlElement {
  return isElement(node) && (node.tagName === "th" || node.tagName === "td");
}

function textContent(node: HtmlNode): string {
  if ("value" in node) return node.value;
  if (isElement(node) && IGNORED_TAGS.has(node.tagName)) return "";
  return childNodes(node).map(textContent).join("");
}

function detailValueText(node: HtmlNode): string {
  if ("value" in node) return node.value;
  if (isElement(node) && (node.tagName === "button" || IGNORED_TAGS.has(node.tagName))) return "";
  return childNodes(node).map(detailValueText).join("");
}

function normalizeLabel(value: string): string {
  return value
    .replace(/\u200d/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae")
    .replace(/\s+/g, " ")
    .trim();
}

function parsePeriod(value: string, groupedYear?: number): MortgageSchedulePeriod {
  const normalized = normalizeLabel(value);
  const annualMatch = /^(\d{4})$/.exec(normalized);
  if (annualMatch !== null) {
    return { granularity: "annual", year: Number(annualMatch[1]) };
  }

  const monthlyMatch = /^([a-z]+)(?:\s+(\d{4}))?$/.exec(normalized);
  if (monthlyMatch === null) return { granularity: "unknown" };
  const month = NORWEGIAN_MONTHS.get(monthlyMatch[1] ?? "");
  const year = monthlyMatch[2] === undefined ? groupedYear : Number(monthlyMatch[2]);
  if (month === undefined || year === undefined) return { granularity: "unknown" };
  return { granularity: "monthly", year, month };
}

function verifiedYearGroup(
  cells: readonly HtmlElement[],
  expectedColumnCount: number
): { readonly year: number; readonly sourceLabel: string } | undefined {
  if (cells.length !== 1 || cells[0]?.tagName !== "th") return undefined;
  const cell = cells[0];
  const sourceLabel = textContent(cell).trim();
  const yearMatch = /^(\d{4})$/.exec(normalizeLabel(sourceLabel));
  if (yearMatch === null) return undefined;

  const scope = cell.attrs.find((attribute) => attribute.name === "scope")?.value.toLowerCase();
  const colspanValue = cell.attrs.find((attribute) => attribute.name === "colspan")?.value;
  const colspan = colspanValue === undefined ? 1 : Number(colspanValue);
  const isVerifiedGroup = scope === "rowgroup" ||
    (Number.isSafeInteger(colspan) && colspan >= expectedColumnCount);
  return isVerifiedGroup
    ? { year: Number(yearMatch[1]), sourceLabel }
    : undefined;
}

function annualSummaryYear(
  row: HtmlElement,
  cells: readonly HtmlElement[],
  expectedColumnCount: number
): number | undefined {
  const classNames = row.attrs
    .find((attribute) => attribute.name === "class")
    ?.value.split(/\s+/u) ?? [];
  if (!classNames.includes("table-header-row") || cells.length !== expectedColumnCount) {
    return undefined;
  }
  const periodCell = cells[0];
  if (periodCell === undefined || periodCell.tagName !== "td") return undefined;
  const yearMatch = /^(\d{4})$/.exec(normalizeLabel(textContent(periodCell)));
  return yearMatch === null ? undefined : Number(yearMatch[1]);
}

function classifyRole(document: HtmlNode): MortgageSourceRole {
  const headings = collectElements(document, (element) =>
    /^h[1-6]$/.test(element.tagName) || element.tagName === "title"
  )
    .map((heading) => normalizeLabel(textContent(heading)));
  const hasScheduleHeading = headings.some((heading) =>
    /\b(nedbetalingsplan|betalingsplan|terminliste)\b/u.test(heading)
  );
  const hasDetailsHeading = headings.some((heading) =>
    /\b(lanedetaljer|lanopplysninger|detaljer om lan)\b/u.test(heading)
  );

  if (hasScheduleHeading === hasDetailsHeading) return "unknown";
  return hasScheduleHeading ? "schedule" : "details";
}

function findHeaderIndex(headers: readonly string[], aliases: ReadonlySet<string>): number | null | undefined {
  const matches = headers
    .map((header, index) => aliases.has(normalizeLabel(header)) ? index : -1)
    .filter((index) => index >= 0);
  if (matches.length > 1) return null;
  return matches[0];
}

function mapScheduleColumns(
  headers: readonly string[],
  mapping?: Pick<MortgageScheduleHeaderMapping, "sourceHeaders" | "fieldHeaders">
): ScheduleColumns | null {
  if (mapping !== undefined) {
    if (!sameHeaderProfile(mapping.sourceHeaders, headers)) {
      return null;
    }

    const assignedHeaders = [
      mapping.fieldHeaders.period,
      mapping.fieldHeaders.principal,
      mapping.fieldHeaders.interest,
      mapping.fieldHeaders.fee ?? null,
      mapping.fieldHeaders.payment,
      mapping.fieldHeaders.closingBalance,
    ];
    const normalizedHeaders = assignedHeaders.map((header) =>
      header === null ? null : normalizeLabel(header)
    );
    const requiredHeaders = normalizedHeaders.filter(
      (header): header is string => header !== null
    );
    if (
      requiredHeaders.some((header) => header === "") ||
      new Set(requiredHeaders).size !== requiredHeaders.length
    ) {
      return null;
    }

    const indexes = normalizedHeaders.map((header) => {
      if (header === null) return null;
      const matches = headers
        .map((candidate, index) => normalizeLabel(candidate) === header ? index : -1)
        .filter((index) => index >= 0);
      return matches.length === 1 ? matches[0] : null;
    });
    if (indexes.some((index, fieldIndex) =>
      fieldIndex !== 3 && index === null
    )) {
      return null;
    }
    return {
      period: indexes[0]!,
      principal: indexes[1]!,
      interest: indexes[2]!,
      fee: indexes[3] ?? null,
      payment: indexes[4]!,
      closingBalance: indexes[5]!,
    };
  }

  const period = findHeaderIndex(headers, HEADER_ALIASES.period);
  const principal = findHeaderIndex(headers, HEADER_ALIASES.principal);
  const interest = findHeaderIndex(headers, HEADER_ALIASES.interest);
  const fee = findHeaderIndex(headers, HEADER_ALIASES.fee);
  const payment = findHeaderIndex(headers, HEADER_ALIASES.payment);
  const closingBalance = findHeaderIndex(headers, HEADER_ALIASES.closingBalance);

  if (period == null || principal == null || interest == null ||
      fee === null || payment == null || closingBalance == null) return null;

  return { period, principal, interest, fee: fee ?? null, payment, closingBalance };
}

export function getMortgageScheduleDueDate(
  row: Pick<MortgageScheduleRowEvidence, "sourceHeaders" | "sourceValues">
): string | null {
  const index = findHeaderIndex(row.sourceHeaders, SCHEDULE_DUE_DATE_LABELS);
  return index == null ? null : parseRogalandMortgageSourceDate(row.sourceValues[index] ?? "");
}

export function buildMortgageScheduleSourceExcerpt(
  row: Pick<
    MortgageScheduleRowEvidence,
    "sourceHeaders" | "sourceValues" | "sourceYearGroupLabel" | "sourceFieldHeaderMapping"
  >
): MortgageScheduleSourceExcerpt {
  const columns = row.sourceFieldHeaderMapping === undefined
    ? mapScheduleColumns(row.sourceHeaders)
    : mapScheduleColumns(row.sourceHeaders, {
        sourceHeaders: row.sourceHeaders,
        fieldHeaders: row.sourceFieldHeaderMapping,
      });
  const yearGroupLabel = row.sourceYearGroupLabel ?? null;
  if (columns === null) {
    return { yearGroupLabel, cells: [] };
  }

  const dueDateIndex = findHeaderIndex(row.sourceHeaders, SCHEDULE_DUE_DATE_LABELS);
  const validDueDateIndex = getMortgageScheduleDueDate(row) === null ? null : dueDateIndex ?? null;
  const indexes = [...new Set([
    columns.period,
    columns.principal,
    columns.interest,
    columns.fee,
    columns.payment,
    columns.closingBalance,
    validDueDateIndex,
  ].filter((index): index is number => index !== null))]
    .sort((left, right) => left - right);

  return {
    yearGroupLabel,
    cells: indexes.map((index) => ({
      sourceLabel: row.sourceHeaders[index] ?? "",
      sourceValue: row.sourceValues[index] ?? "",
    })),
  };
}

export function maskMortgageIdentifier(value: string): string {
  const compact = value.replace(/\s+/g, "");
  return compact.length <= 4 ? "****" : `****${compact.slice(-4)}`;
}

export function redactMortgageEvidenceText(
  value: string,
  references: readonly string[]
): string {
  let redacted = value;
  for (const reference of references) {
    const compact = reference.replace(/\s+/g, "");
    if (compact === "") continue;
    const pattern = compact
      .split("")
      .map((character) => character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s*");
    redacted = redacted.replace(new RegExp(pattern, "gi"), maskMortgageIdentifier(reference));
  }
  return redacted;
}

export function sanitizeMortgageEvidenceDocuments(
  documents: readonly MortgageEvidenceDocumentVersion[],
  fingerprinter: MortgageIdentityFingerprinter
): MortgageEvidenceDocumentVersion[] {
  return documents.map((document) => {
    const parsedDocument = document.parsedDocument;
    const loanReferences = [
      ...parsedDocument.identityEvidence.loanReferenceValues,
      ...(parsedDocument.identityEvidence.loanReference === null
        ? []
        : [parsedDocument.identityEvidence.loanReference]),
    ];
    const loanPartReferences = [
      ...(parsedDocument.identityEvidence.loanPartReferenceValues ?? []),
      ...(parsedDocument.identityEvidence.loanPartReference === undefined ||
          parsedDocument.identityEvidence.loanPartReference === null
        ? []
        : [parsedDocument.identityEvidence.loanPartReference]),
    ];
    const redact = (value: string): string =>
      redactMortgageEvidenceText(value, [...loanReferences, ...loanPartReferences]);
    const identityFingerprints = document.identityFingerprint?.keyId === fingerprinter.keyId
      ? [
          ...document.identityFingerprint.references,
          ...loanReferences.map(fingerprinter.fingerprint),
        ]
      : document.identityFingerprint?.references ??
        loanReferences.map(fingerprinter.fingerprint);
    const partFingerprints = document.identityFingerprint === undefined
      ? loanPartReferences.map(fingerprinter.fingerprint)
      : document.identityFingerprint.keyId === fingerprinter.keyId
        ? [
          ...(document.identityFingerprint.partReferences ?? []),
          ...loanPartReferences.map(fingerprinter.fingerprint),
        ]
        : document.identityFingerprint.partReferences ?? [];
    const identityFingerprint = identityFingerprints.length === 0 && partFingerprints.length === 0
      ? undefined
      : {
          keyId: document.identityFingerprint?.keyId ?? fingerprinter.keyId,
          references: [...new Set(identityFingerprints)].sort(),
          ...(partFingerprints.length === 0
            ? {}
            : { partReferences: [...new Set(partFingerprints)].sort() }),
        };

    return {
      ...document,
      ...(identityFingerprint === undefined ? {} : { identityFingerprint }),
      parsedDocument: {
        ...parsedDocument,
        sourceDateEvidence: {
          ...parsedDocument.sourceDateEvidence,
          sourceLabels: parsedDocument.sourceDateEvidence.sourceLabels.map(redact),
          sourceValues: parsedDocument.sourceDateEvidence.sourceValues.map(redact),
        },
        detailsFields: parsedDocument.detailsFields.map((field) => ({
          ...field,
          sourceLabel: redact(field.sourceLabel),
          sourceValue: redact(field.sourceValue),
        })),
        identityEvidence: {
          ...parsedDocument.identityEvidence,
          loanReference: null,
          loanReferenceValues: [],
          loanPartReference: null,
          loanPartReferenceValues: [],
          currencyValues: parsedDocument.identityEvidence.currencyValues.map(redact),
        },
        openingBalanceEvidence: parsedDocument.openingBalanceEvidence === null
          ? null
          : {
              ...parsedDocument.openingBalanceEvidence,
              sourceLabel: redact(parsedDocument.openingBalanceEvidence.sourceLabel),
              sourceValue: redact(parsedDocument.openingBalanceEvidence.sourceValue),
            },
        scheduleRows: parsedDocument.scheduleRows.map((row) => {
          const sourceExcerpt = buildMortgageScheduleSourceExcerpt(row);
          return {
            ...row,
            periodLabel: redact(row.periodLabel),
            sourceHeaders: sourceExcerpt.cells.map((cell) => cell.sourceLabel),
            sourceValues: sourceExcerpt.cells.map((cell) => redact(cell.sourceValue)),
            sourceYearGroupLabel: sourceExcerpt.yearGroupLabel === null
              ? null
              : redact(sourceExcerpt.yearGroupLabel),
          };
        }),
      },
    };
  });
}

function parseAmountCell(value: string): number | null {
  if (value.trim() === "") return null;
  const amount = parseRogalandMortgageMinorUnits(value);
  if (amount === null) throw new RangeError("Rogaland mortgage schedule contains an invalid amount.");
  return amount;
}

function parseScheduleTable(
  table: HtmlElement,
  mapping?: MortgageScheduleHeaderMapping
): MortgageScheduleRowEvidence[] | null {
  const rows = collectTableRows(table);
  const headerRowIndex = rows.findIndex((row) => childNodes(row).some((cell) =>
    isCell(cell) && cell.tagName === "th"
  ));
  if (headerRowIndex < 0) return null;

  const headers = childNodes(rows[headerRowIndex]!)
    .filter(isCell)
    .map((cell) => textContent(cell).trim());
  const columns = mapScheduleColumns(headers, mapping);
  if (columns === null) return null;

  const scheduleRows: MortgageScheduleRowEvidence[] = [];
  let groupedYear: number | undefined;
  let groupedYearLabel: string | null = null;
  for (const row of rows.slice(headerRowIndex + 1)) {
    const cells = childNodes(row).filter(isCell);
    const sourceValues = cells.map((cell) => textContent(cell).trim());
    if (sourceValues.every((value) => value === "")) continue;
    const yearGroup = verifiedYearGroup(cells, headers.length);
    if (yearGroup !== undefined) {
      groupedYear = yearGroup.year;
      groupedYearLabel = yearGroup.sourceLabel;
      continue;
    }
    const summaryYear = annualSummaryYear(row, cells, headers.length);
    if (summaryYear !== undefined) {
      groupedYear = summaryYear;
      groupedYearLabel = sourceValues[columns.period] ?? String(summaryYear);
    }
    const getValue = (column: number | null): string =>
      column === null ? "" : sourceValues[column] ?? "";
    const periodLabel = getValue(columns.period);
    scheduleRows.push({
      periodLabel,
      period: parsePeriod(periodLabel, groupedYear),
      principalMinor: parseAmountCell(getValue(columns.principal)),
      interestMinor: parseAmountCell(getValue(columns.interest)),
      feeMinor: parseAmountCell(getValue(columns.fee)),
      paymentMinor: parseAmountCell(getValue(columns.payment)),
      projectedClosingBalanceMinor: parseAmountCell(getValue(columns.closingBalance)),
      sourceHeaders: headers,
      sourceValues,
      sourceYearGroupLabel: groupedYearLabel,
      ...(mapping === undefined ? {} : { sourceFieldHeaderMapping: mapping.fieldHeaders }),
    });
  }
  return scheduleRows;
}

export function discoverMortgageScheduleMappingCandidates(
  source: string,
  limits: MortgageHtmlParseLimits
): MortgageScheduleMappingCandidate[] {
  if ([limits.maxSourceCharacters, limits.maxElements, limits.maxDepth]
    .some((limit) => !Number.isSafeInteger(limit) || limit <= 0)) {
    throw new RangeError("Mortgage HTML limits must be positive safe integers.");
  }
  if (source.length > limits.maxSourceCharacters) {
    throw new RangeError("Mortgage HTML exceeds the configured character limit.");
  }

  const document = parse(source, { treeAdapter: createBoundedTreeAdapter(limits) });
  assertWithinStructuralLimits(document, limits);
  const tables = collectElements(document, (element) => element.tagName === "table");
  return tables.flatMap((table, tableIndex) => {
    const rows = collectTableRows(table);
    const headerRowIndex = rows.findIndex((row) => childNodes(row).some((cell) =>
      isCell(cell) && cell.tagName === "th"
    ));
    if (headerRowIndex < 0) return [];
    const headers = childNodes(rows[headerRowIndex]!)
      .filter(isCell)
      .map((cell) => textContent(cell).trim());
    if (headers.length < 5 || headers.some((header) => header === "")) return [];

    let hasVerifiedYearGroups = false;
    let periodIncludesYear = false;
    const sampleRows: string[][] = [];
    let recordCount = 0;
    for (const row of rows.slice(headerRowIndex + 1)) {
      const cells = childNodes(row).filter(isCell);
      const values = cells.map((cell) => textContent(cell).trim());
      if (values.every((value) => value === "")) continue;
      if (verifiedYearGroup(cells, headers.length) !== undefined) {
        hasVerifiedYearGroups = true;
        continue;
      }
      if (annualSummaryYear(row, cells, headers.length) !== undefined) continue;
      if (cells.length !== headers.length) continue;
      recordCount += 1;
      if (values.some((value) => parsePeriod(value).granularity !== "unknown")) {
        periodIncludesYear = true;
      }
      if (sampleRows.length < 2) sampleRows.push(values);
    }
    if (recordCount === 0) return [];

    return [{
      tableIndex,
      sourceHeaders: headers,
      sampleRows,
      recordCount,
      periodGrouping: hasVerifiedYearGroups
        ? "verified-year-groups"
        : periodIncludesYear
          ? "year-in-each-period"
          : "not-detected",
    }];
  });
}

function detailFieldForLabel(label: string): MortgageDetailFieldEvidence["field"] | null {
  const normalized = normalizeLabel(label);
  if (ORIGINAL_PRINCIPAL_LABELS.has(normalized)) {
    return "originalPrincipalMinor";
  }
  if (REMAINING_PRINCIPAL_LABELS.has(normalized)) {
    return "remainingPrincipalMinor";
  }
  if (NOMINAL_RATE_LABELS.has(normalized)) return "nominalAnnualRateBasisPoints";
  if (EFFECTIVE_RATE_LABELS.has(normalized)) return "effectiveAnnualRateBasisPoints";
  if (PAYMENT_AMOUNT_LABELS.has(normalized)) return "paymentAmountMinor";
  if (PAYMENT_DAY_LABELS.has(normalized)) return "paymentDayOfMonth";
  if (PAYOFF_DATE_LABELS.has(normalized)) return "payoffDate";
  if (UNSUPPORTED_PRODUCT_TYPE_LABELS.has(normalized)) return "unsupportedProductType";
  return null;
}

function parseRateBasisPoints(value: string): number | null {
  const percentMatch = /^(.+?)\s*%$/.exec(value.trim());
  const rate = percentMatch?.[1]?.trim().replace(/\u2212/g, "-");
  return rate === undefined || !/^-?\d+(?:[.,]\d{1,2})?$/.test(rate)
    ? null
    : parseRogalandMortgageMinorUnits(rate.replace(".", ","));
}

export function parseRogalandMortgagePaymentDay(value: string): number | null {
  const match = /^den\s+(\d{1,2})\.\s+hver\s+måned$/iu.exec(value.trim());
  const day = match === null ? null : Number(match[1]);
  return day !== null && day >= 1 && day <= 31 ? day : null;
}

function collectDetailsPairs(document: HtmlNode): { sourceLabel: string; sourceValue: string }[] {
  const pairs: { sourceLabel: string; sourceValue: string }[] = [];
  for (const table of collectElements(document, (element) => element.tagName === "table")) {
    for (const row of collectTableRows(table)) {
      const cells = childNodes(row).filter(isCell);
      if (cells.length < 2) continue;
      pairs.push({
        sourceLabel: textContent(cells[0]!).trim(),
        sourceValue: textContent(cells[1]!).trim(),
      });
    }
  }

  for (const list of collectElements(document, (element) => element.tagName === "dl")) {
    const children = childNodes(list).flatMap((child) =>
      isElement(child) && child.tagName === "div" ? childNodes(child) : [child]
    );
    for (let index = 0; index < children.length; index += 1) {
      const term = children[index];
      if (term === undefined || !isElement(term) || term.tagName !== "dt") continue;
      let definitionIndex = index + 1;
      while (definitionIndex < children.length) {
        const candidate = children[definitionIndex];
        if (candidate === undefined || isElement(candidate) || textContent(candidate).trim() !== "") break;
        definitionIndex += 1;
      }
      const definition = children[definitionIndex];
      if (definition !== undefined && isElement(definition) && definition.tagName === "dd") {
        pairs.push({
          sourceLabel: textContent(term).trim(),
          sourceValue: detailValueText(definition).trim(),
        });
      }
    }
  }

  for (const row of collectElements(document, (element) => element.tagName === "div")) {
    const spans = childNodes(row).filter(isElement);
    for (const [index, label] of spans.entries()) {
      if (label.tagName !== "span") continue;
      const sourceLabel = textContent(label).trim();
      const normalized = normalizeLabel(sourceLabel);
      if (!NOMINAL_RATE_LABELS.has(normalized) && !EFFECTIVE_RATE_LABELS.has(normalized)) continue;
      const value = spans[index + 1];
      if (value?.tagName !== "span") continue;
      pairs.push({ sourceLabel, sourceValue: textContent(value).trim() });
    }
  }
  for (const label of collectElements(document, (element) =>
    element.tagName === "span" &&
    element.attrs.some((attribute) => attribute.name === "class" &&
      attribute.value.split(/\s+/u).includes("loan-details-interest__label--small"))
  )) {
    const directText = childNodes(label)
      .filter((child) => "value" in child)
      .map(textContent).join("").trim();
    const match = /^(Effektiv rente)\s+(.+)$/iu.exec(directText);
    if (match !== null) pairs.push({ sourceLabel: match[1]!, sourceValue: match[2]! });
  }
  return pairs;
}

export function parseRogalandMortgageSourceDate(value: string): string | null {
  const normalized = value.replace(/[\u00a0\u202f]/g, " ").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  const norwegian = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(normalized);
  const dateIso = iso !== null
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : norwegian === null
      ? null
      : `${norwegian[3]}-${(norwegian[2] ?? "").padStart(2, "0")}-${(norwegian[1] ?? "").padStart(2, "0")}`;
  return dateIso !== null && isIsoCalendarDate(dateIso) ? dateIso : null;
}

function parseSourceDateEvidence(pairs: readonly { sourceLabel: string; sourceValue: string }[]): MortgageHtmlParseResult["sourceDateEvidence"] {
  const candidates = pairs
    .filter(({ sourceLabel }) => SOURCE_AS_OF_DATE_LABELS.has(normalizeLabel(sourceLabel)));
  const dates = candidates.map(({ sourceValue }) => parseRogalandMortgageSourceDate(sourceValue));
  const distinctDates = new Set(dates.filter((date): date is string => date !== null));
  const conflict = dates.some((date) => date === null) || distinctDates.size > 1;
  return {
    dateIso: !conflict && distinctDates.size === 1 ? [...distinctDates][0] ?? null : null,
    sourceLabels: candidates.map(({ sourceLabel }) => sourceLabel),
    sourceValues: candidates.map(({ sourceValue }) => sourceValue),
    conflict,
  };
}

function normalizeLoanReference(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

function parseIdentityEvidence(pairs: readonly { sourceLabel: string; sourceValue: string }[]): MortgageDocumentIdentityEvidence {
  const loanReferenceValues: string[] = [];
  const loanPartReferenceValues: string[] = [];
  const currencyValues: string[] = [];
  for (const { sourceLabel, sourceValue } of pairs) {
    const normalizedLabel = normalizeLabel(sourceLabel);
    if (LOAN_REFERENCE_LABELS.has(normalizedLabel) && sourceValue.trim() !== "") {
      loanReferenceValues.push(sourceValue.trim());
    } else if (LOAN_PART_REFERENCE_LABELS.has(normalizedLabel) && sourceValue.trim() !== "") {
      loanPartReferenceValues.push(sourceValue.trim());
    } else if (CURRENCY_LABELS.has(normalizedLabel) && sourceValue.trim() !== "") {
      currencyValues.push(sourceValue.trim());
    }
  }

  const distinctReferences = new Set(loanReferenceValues.map(normalizeLoanReference));
  const distinctPartReferences = new Set(
    loanPartReferenceValues.map(normalizeLoanReference)
  );
  const distinctCurrencies = new Set(currencyValues.map((value) => value.trim().toUpperCase()));
  const conflicts: MortgageDocumentIdentityEvidence["conflicts"][number][] = [];
  if (distinctReferences.size > 1) conflicts.push("loan-reference-mismatch");
  if (distinctPartReferences.size > 1) conflicts.push("loan-part-mismatch");
  if (distinctCurrencies.size > 1) conflicts.push("currency-mismatch");

  return {
    loanReference: distinctReferences.size === 1 ? loanReferenceValues[0] ?? null : null,
    currencyCode: distinctCurrencies.size === 1 ? currencyValues[0] ?? null : null,
    loanReferenceValues,
    currencyValues,
    conflicts,
    ...(loanPartReferenceValues.length === 0
      ? {}
      : {
          loanPartReference: distinctPartReferences.size === 1
            ? loanPartReferenceValues[0] ?? null
            : null,
          loanPartReferenceValues,
        }),
  };
}

function parseDetails(
  pairs: readonly { sourceLabel: string; sourceValue: string }[],
  identityEvidence: MortgageDocumentIdentityEvidence,
  sourceDateEvidence: MortgageHtmlParseResult["sourceDateEvidence"]
): MortgageHtmlParseResult {
  const detailsFields: MortgageDetailFieldEvidence[] = [];
  for (const { sourceLabel, sourceValue } of pairs) {
    const field = detailFieldForLabel(sourceLabel);
    if (field === null) continue;
    if (field === "payoffDate") {
      if (sourceValue.trim() !== "") {
        detailsFields.push({
          field,
          dateIso: parseRogalandMortgageSourceDate(sourceValue),
          sourceLabel,
          sourceValue,
        });
      }
      continue;
    }
    if (field === "paymentDayOfMonth") {
      detailsFields.push({
        field,
        dayOfMonth: parseRogalandMortgagePaymentDay(sourceValue),
        sourceLabel,
        sourceValue,
      });
      continue;
    }
    if (field === "unsupportedProductType") {
      detailsFields.push({ field, sourceLabel, sourceValue });
      continue;
    }
    if (field === "nominalAnnualRateBasisPoints" || field === "effectiveAnnualRateBasisPoints") {
      detailsFields.push({
        field,
        valueBasisPoints: parseRateBasisPoints(sourceValue),
        sourceLabel,
        sourceValue,
      });
    } else if (field === "paymentAmountMinor") {
      detailsFields.push({
        field,
        amountMinor: parseRogalandMortgageMinorUnits(sourceValue),
        sourceLabel,
        sourceValue,
      });
    } else {
      detailsFields.push({
        field,
        amountMinor: parseAmountCell(sourceValue),
        sourceLabel,
        sourceValue,
      });
    }
  }

  if (detailsFields.length === 0) {
    return {
      parseStatus: "unsupported",
      role: "details",
      sourceDateEvidence,
      detailsFields,
      identityEvidence,
      openingBalanceEvidence: null,
      scheduleRows: [],
    };
  }

  const seenFields = new Set<MortgageDetailFieldEvidence["field"]>();
  const hasDuplicateField = detailsFields.some(({ field }) => {
    if (seenFields.has(field)) return true;
    seenFields.add(field);
    return false;
  });
  const hasUnknownValue = detailsFields.some((field) => {
    if (field.field === "unsupportedProductType") return true;
    if (field.field === "payoffDate") return field.dateIso === null;
    if (field.field === "paymentDayOfMonth") return field.dayOfMonth === null;
    return "amountMinor" in field ? field.amountMinor === null : field.valueBasisPoints === null;
  });
  const parseStatus = hasDuplicateField || hasUnknownValue || identityEvidence.conflicts.length > 0 ||
      sourceDateEvidence.conflict
    ? "partial"
    : "parsed";
  return {
    parseStatus,
    role: "details",
    sourceDateEvidence,
    detailsFields,
    identityEvidence,
    openingBalanceEvidence: null,
    scheduleRows: [],
  };
}

export function parseRogalandMortgageDetailsPairs(
  pairs: readonly { sourceLabel: string; sourceValue: string }[]
): MortgageHtmlParseResult {
  return parseDetails(pairs, parseIdentityEvidence(pairs), parseSourceDateEvidence(pairs));
}

function parseOpeningBalanceEvidence(
  document: HtmlNode,
  firstPeriod: MortgageSchedulePeriod | undefined
): { evidence: MortgageScheduleOpeningBalanceEvidence | null; partial: boolean } {
  const candidates = collectDetailsPairs(document)
    .filter(({ sourceLabel }) => OPENING_BALANCE_LABELS.has(normalizeLabel(sourceLabel)));
  if (candidates.length === 0) return { evidence: null, partial: false };
  if (candidates.length !== 1 || firstPeriod === undefined || firstPeriod.granularity === "unknown") {
    return { evidence: null, partial: true };
  }

  const candidate = candidates[0]!;
  const amountMinor = parseRogalandMortgageMinorUnits(candidate.sourceValue);
  if (amountMinor === null || amountMinor < 0) return { evidence: null, partial: true };
  return {
    evidence: {
      amountMinor,
      beforePeriod: firstPeriod,
      sourceKind: "lender-opening-balance",
      sourceLabel: candidate.sourceLabel,
      sourceValue: candidate.sourceValue,
    },
    partial: false,
  };
}

export function parseRogalandMortgageHtml(
  source: string,
  limits: MortgageHtmlParseLimits,
  mapping?: MortgageScheduleHeaderMapping
): MortgageHtmlParseResult {
  let scheduleMapping: MortgageScheduleHeaderMapping | undefined;
  let mappingInvalid = false;
  if (mapping !== undefined) {
    try {
      scheduleMapping = validateMortgageScheduleHeaderMapping(mapping);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      mappingInvalid = true;
    }
  }
  if ([limits.maxSourceCharacters, limits.maxElements, limits.maxDepth]
    .some((limit) => !Number.isSafeInteger(limit) || limit <= 0)) {
    throw new RangeError("Mortgage HTML limits must be positive safe integers.");
  }
  if (source.length > limits.maxSourceCharacters) {
    throw new RangeError("Mortgage HTML exceeds the configured character limit.");
  }

  const document = parse(source, { treeAdapter: createBoundedTreeAdapter(limits) });
  assertWithinStructuralLimits(document, limits);
  const role = scheduleMapping?.role ?? classifyRole(document);
  const pairs = collectDetailsPairs(document);
  const identityEvidence = parseIdentityEvidence(pairs);
  const sourceDateEvidence = parseSourceDateEvidence(pairs);
  if (mappingInvalid) {
    return {
      parseStatus: "unsupported",
      role,
      sourceDateEvidence,
      detailsFields: [],
      identityEvidence,
      openingBalanceEvidence: null,
      scheduleRows: [],
    };
  }
  if (role === "details") return parseDetails(pairs, identityEvidence, sourceDateEvidence);
  if (role !== "schedule") {
    return {
      parseStatus: "unsupported",
      role,
      sourceDateEvidence,
      detailsFields: [],
      identityEvidence,
      openingBalanceEvidence: null,
      scheduleRows: [],
    };
  }
  if (scheduleMapping !== undefined) {
    const applicableCandidates = discoverMortgageScheduleMappingCandidates(source, limits)
      .filter((candidate) =>
        sameHeaderProfile(candidate.sourceHeaders, scheduleMapping.sourceHeaders)
      );
    if (
      applicableCandidates.length !== 1 ||
      applicableCandidates[0]?.periodGrouping !== scheduleMapping.periodGrouping
    ) {
      return {
        parseStatus: "unsupported",
        role,
        sourceDateEvidence,
        detailsFields: [],
        identityEvidence,
        openingBalanceEvidence: null,
        scheduleRows: [],
      };
    }
  }

  const tables = collectElements(document, (element) => element.tagName === "table");
  const scheduleTables = tables.flatMap((table) => {
    const rows = parseScheduleTable(table, scheduleMapping);
    return rows === null ? [] : [rows];
  });
  const scheduleRows = scheduleMapping !== undefined && scheduleTables.length !== 1
    ? []
    : scheduleTables.flat();
  if (scheduleRows.length === 0) {
    return {
      parseStatus: "unsupported",
      role,
      sourceDateEvidence,
      detailsFields: [],
      identityEvidence,
      openingBalanceEvidence: null,
      scheduleRows: [],
    };
  }

  const openingBalance = parseOpeningBalanceEvidence(document, scheduleRows[0]?.period);
  const parseStatus = openingBalance.partial ||
    identityEvidence.conflicts.length > 0 ||
    sourceDateEvidence.conflict ||
    scheduleRows.some((row) =>
    row.periodLabel === "" ||
    row.period.granularity === "unknown" ||
    row.principalMinor === null ||
    row.interestMinor === null ||
    row.feeMinor === null ||
    row.paymentMinor === null ||
    row.projectedClosingBalanceMinor === null
  ) ? "partial" : "parsed";
  return {
    parseStatus,
    role,
    sourceDateEvidence,
    detailsFields: [],
    identityEvidence,
    openingBalanceEvidence: openingBalance.evidence,
    scheduleRows,
  };
}

export function assessMortgageDocumentPairing(
  details: MortgageDocumentIdentityEvidence,
  schedule: MortgageDocumentIdentityEvidence,
  explicitlyConfirmed: boolean
): MortgageDocumentPairingResult {
  if (details.conflicts.includes("loan-reference-mismatch") ||
      schedule.conflicts.includes("loan-reference-mismatch")) {
    return { status: "conflict", reason: "loan-reference-mismatch" };
  }
  if (details.conflicts.includes("loan-part-mismatch") ||
      schedule.conflicts.includes("loan-part-mismatch")) {
    return { status: "conflict", reason: "loan-part-mismatch" };
  }
  if (details.conflicts.includes("currency-mismatch") ||
      schedule.conflicts.includes("currency-mismatch")) {
    return { status: "conflict", reason: "currency-mismatch" };
  }
  const normalizeReference = (value: string | null): string | null => {
    const normalized = value === null ? "" : normalizeLoanReference(value);
    return normalized === "" ? null : normalized;
  };
  const normalizeCurrency = (value: string | null): string | null | "invalid" => {
    const normalized = value?.trim().toUpperCase() ?? "";
    if (normalized === "") return null;
    return /^[A-Z]{3}$/.test(normalized) ? normalized : "invalid";
  };

  const detailsReference = normalizeReference(details.loanReference);
  const scheduleReference = normalizeReference(schedule.loanReference);
  const detailsPartReference = normalizeReference(details.loanPartReference ?? null);
  const schedulePartReference = normalizeReference(schedule.loanPartReference ?? null);
  const detailsCurrency = normalizeCurrency(details.currencyCode);
  const scheduleCurrency = normalizeCurrency(schedule.currencyCode);

  if (detailsCurrency === "invalid" || scheduleCurrency === "invalid") {
    return { status: "conflict", reason: "invalid-currency" };
  }
  if (detailsReference !== null && scheduleReference !== null &&
      detailsReference !== scheduleReference) {
    return { status: "conflict", reason: "loan-reference-mismatch" };
  }
  if (detailsPartReference !== null && schedulePartReference !== null &&
      detailsPartReference !== schedulePartReference) {
    return { status: "conflict", reason: "loan-part-mismatch" };
  }
  if (detailsCurrency !== null && scheduleCurrency !== null &&
      detailsCurrency !== scheduleCurrency) {
    return { status: "conflict", reason: "currency-mismatch" };
  }
  if (detailsReference !== null && scheduleReference !== null &&
      detailsCurrency !== null && scheduleCurrency !== null &&
      ((detailsPartReference === null && schedulePartReference === null) ||
        (detailsPartReference !== null && schedulePartReference !== null))) {
    return { status: "verified", verification: "matching-identifiers" };
  }
  return explicitlyConfirmed
    ? { status: "confirmed", verification: "explicit-user-attachment" }
    : { status: "confirmation-required" };
}

export function parseRogalandMortgageMinorUnits(_source: string): number | null {
  const normalized = _source
    .replace(/\u200d/g, "")
    .replace(/[\u00a0\u202f]/g, " ")
    .trim()
    .replace(/\u2212/g, "-")
    .replace(/\s+k\s*r$/iu, "");
  const match = NORWEGIAN_AMOUNT_PATTERN.exec(normalized);
  if (match === null) return null;

  const sign = match[1] ?? "";
  const whole = match[2]?.replace(/[ .]/g, "");
  if (whole === undefined) return null;
  const fraction = match[4] ?? "";
  const decimalAmount = `${sign}${whole}${fraction === "" ? "" : `.${fraction}`}`;
  return parseDecimalMinorUnits(decimalAmount);
}

function periodIndex(period: Exclude<MortgageSchedulePeriod, { granularity: "unknown" }>): number {
  return period.granularity === "monthly"
    ? period.year * 12 + period.month
    : period.year;
}

export function assessMortgagePayoffConsistency(
  details: MortgageHtmlParseResult,
  schedule: MortgageHtmlParseResult
): MortgagePayoffConsistency {
  const dates = details.detailsFields.filter((field) => field.field === "payoffDate");
  if (details.role !== "details" || schedule.role !== "schedule" ||
      dates.length === 0 || dates.some((field) => field.dateIso === null)) {
    return { status: "unverified" };
  }
  const values = new Set(dates.map((field) => field.dateIso));
  const payoffDate = dates[0]?.dateIso;
  if (values.size !== 1 || payoffDate === null || payoffDate === undefined) {
    return { status: "unverified" };
  }
  const year = Number(payoffDate.slice(0, 4));
  const month = Number(payoffDate.slice(5, 7));
  const rows = schedule.scheduleRows.flatMap((row, rowIndex) =>
    row.period.granularity === "monthly" && row.period.year === year && row.period.month === month
      ? [{ row, rowIndex }]
      : []
  );
  const match = rows[0];
  if (rows.length !== 1 || match === undefined ||
      match.row.projectedClosingBalanceMinor === null ||
      schedule.scheduleRows.some((row) =>
        row.period.granularity === "annual" && row.period.year === year
      )) {
    return { status: "unverified" };
  }
  return match.row.projectedClosingBalanceMinor === 0
    ? { status: "consistent" }
    : { status: "mismatch", rowIndex: match.rowIndex };
}

export function validateRogalandMortgageSchedule(
  document: MortgageHtmlParseResult
): MortgageScheduleValidationResult {
  if (document.role !== "schedule" || document.scheduleRows.length === 0 ||
      document.parseStatus === "unsupported") {
    throw new RangeError("A supported mortgage schedule is required for validation.");
  }
  const rows = document.scheduleRows;
  const issues: MortgageScheduleValidationIssue[] = [];
  let hasInvalidIssue = false;
  let previousMonthly: { period: Extract<MortgageSchedulePeriod, { granularity: "monthly" }>; balanceMinor: number | null } | null = null;
  let previousAnnual: { period: Extract<MortgageSchedulePeriod, { granularity: "annual" }>; balanceMinor: number | null } | null = null;

  function addIssue(
    code: MortgageScheduleValidationIssue["code"],
    rowIndex: number,
    invalid = false
  ): void {
    issues.push({ code, rowIndex });
    hasInvalidIssue ||= invalid;
  }

  const openingEvidence = document.openingBalanceEvidence;
  const firstPeriod = rows[0]?.period;
  let openingBalance: number | undefined;
  if (openingEvidence !== null) {
    if (!Number.isSafeInteger(openingEvidence.amountMinor) || openingEvidence.amountMinor < 0) {
      throw new RangeError("The opening mortgage balance must be a non-negative safe integer.");
    }
    const sourceLabel = normalizeLabel(openingEvidence.sourceLabel);
    if (openingEvidence.sourceKind !== "lender-opening-balance" ||
        !OPENING_BALANCE_LABELS.has(sourceLabel) ||
        parseRogalandMortgageMinorUnits(openingEvidence.sourceValue) !== openingEvidence.amountMinor) {
      addIssue("opening-balance-unsupported-source", 0);
    } else if (firstPeriod === undefined ||
        firstPeriod.granularity === "unknown" ||
        firstPeriod.granularity !== openingEvidence.beforePeriod.granularity ||
        periodIndex(firstPeriod) !== periodIndex(openingEvidence.beforePeriod)) {
      addIssue("opening-balance-period-mismatch", 0, true);
    } else {
      openingBalance = openingEvidence.amountMinor;
    }
  }

  for (const [rowIndex, row] of rows.entries()) {
    const principal = row.principalMinor;
    const interest = row.interestMinor;
    const fee = row.feeMinor;
    const payment = row.paymentMinor;
    const closingBalance = row.projectedClosingBalanceMinor;
    const amounts = [principal, interest, fee, payment, closingBalance];
    if (amounts.some((amount) => amount !== null && !Number.isSafeInteger(amount))) {
      throw new RangeError("Mortgage schedule amounts must be safe integer minor units.");
    }

    if (row.period.granularity === "unknown" || row.periodLabel === "" ||
        amounts.some((amount) => amount === null)) {
      addIssue("incomplete-row", rowIndex);
    }
    if (amounts.some((amount) => amount !== null && amount < 0)) {
      addIssue("unsupported-sign", rowIndex);
    }

    if (principal !== null && interest !== null && fee !== null && payment !== null) {
      const expectedPayment = BigInt(principal) + BigInt(interest) + BigInt(fee);
      if (expectedPayment !== BigInt(payment)) addIssue("payment-total-mismatch", rowIndex, true);
    }

    if (row.period.granularity === "unknown") continue;
    let openingBalanceForRow: number | null | undefined;
    const previousPeriod = row.period.granularity === "monthly"
      ? previousMonthly
      : previousAnnual;
    if (previousPeriod === null) {
      if (rowIndex === 0 && openingBalance !== undefined) {
        openingBalanceForRow = openingBalance;
      } else if (rowIndex !== 0 || openingEvidence === null) {
        addIssue("opening-balance-unknown", rowIndex);
      }
    } else {
      const previousIndex = periodIndex(previousPeriod.period);
      const currentIndex = periodIndex(row.period);
      if (currentIndex === previousIndex) {
        addIssue("duplicate-period", rowIndex, true);
      } else if (currentIndex < previousIndex) {
        addIssue("out-of-order-period", rowIndex, true);
      } else if (currentIndex > previousIndex + 1) {
        addIssue("period-gap", rowIndex);
      } else {
        openingBalanceForRow = previousPeriod.balanceMinor;
      }
    }

    if (openingBalanceForRow !== null && openingBalanceForRow !== undefined &&
        principal !== null && closingBalance !== null) {
      const expectedClosingBalance = BigInt(openingBalanceForRow) - BigInt(principal);
      const actualClosingBalance = BigInt(closingBalance);
      if (actualClosingBalance > BigInt(openingBalanceForRow)) {
        addIssue("unreconciled-balance-increase", rowIndex);
      } else if (actualClosingBalance !== expectedClosingBalance) {
        addIssue("closing-balance-mismatch", rowIndex, true);
      }
    }

    if (row.period.granularity === "monthly") {
      previousMonthly = { period: row.period, balanceMinor: closingBalance };
    } else {
      previousAnnual = { period: row.period, balanceMinor: closingBalance };
    }
  }

  return {
    status: hasInvalidIssue ? "invalid" : issues.length > 0 ? "partial" : "valid",
    issues,
  };
}
