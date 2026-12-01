// Early signs worked out from the values read from the patient's uploaded reports.
// These are fixed rules in code (never the AI model): each test uses only the value from the
// most recent report that has that test, and the matching rule decides the wording.

export type EarlySignKey = "hba1c-prediabetes" | "hba1c-diabetes" | "ldl-high" | "egfr-low";

export type EarlySignFinding = {
  test: string;
  value: string;
  report: string;
  reportDate: string | null;
  /** Later reports win; reports without a date sort before dated ones. */
  order: { reportDate: string | null; createdAt: number };
};

export type EarlySign = {
  key: EarlySignKey;
  text: string;
  report: string;
  reportDate: string | null;
};

export const EARLY_SIGNS_DISCLAIMER = "These are not a diagnosis. Raise them with your doctor.";
export const EARLY_SIGNS_EMPTY = "Nothing in your reports stands out.";

/** First number printed in a value, tolerating thousands separators and a leading <, >, ≤, ≥. */
export function numericValue(value: string): number | null {
  const m = value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

const normalised = (test: string) => test.toLowerCase().replace(/[^a-z0-9]/g, "");

type Rule = {
  key: EarlySignKey;
  test: (t: string) => boolean;
  matches: (n: number) => boolean;
  text: (value: string) => string;
};

const RULES: Rule[] = [
  {
    key: "hba1c-prediabetes",
    test: (t) => t === "hba1c" || t === "glycatedhaemoglobin" || t === "glycatedhemoglobin" || t === "haemoglobina1c" || t === "hemoglobina1c",
    matches: (n) => n >= 5.7 && n <= 6.4,
    text: (v) => `HbA1c of ${v} % is in the range doctors call prediabetes.`,
  },
  {
    key: "hba1c-diabetes",
    test: (t) => t === "hba1c" || t === "glycatedhaemoglobin" || t === "glycatedhemoglobin" || t === "haemoglobina1c" || t === "hemoglobina1c",
    matches: (n) => n >= 6.5,
    text: (v) => `HbA1c of ${v} % is in the range doctors use for diabetes.`,
  },
  {
    key: "ldl-high",
    test: (t) => t.includes("ldl"),
    matches: (n) => n >= 160,
    text: (v) => `LDL cholesterol of ${v} mg/dL is high.`,
  },
  {
    key: "egfr-low",
    test: (t) => t === "egfr",
    matches: (n) => n < 60,
    text: (v) => `eGFR of ${v} is below 60, which can be an early sign of reduced kidney function.`,
  },
];

/** The most recent report's value for each test; later reports win, then later-created ones. */
export function latestByTest(findings: EarlySignFinding[]): EarlySignFinding[] {
  const latest = new Map<string, EarlySignFinding>();
  for (const f of findings) {
    const key = normalised(f.test);
    const current = latest.get(key);
    if (!current || newer(f.order, current.order)) latest.set(key, f);
  }
  return [...latest.values()];
}

function newer(a: EarlySignFinding["order"], b: EarlySignFinding["order"]): boolean {
  const da = a.reportDate ?? "";
  const db = b.reportDate ?? "";
  if (da !== db) return da > db;
  return a.createdAt > b.createdAt;
}

/** Apply the fixed rules to the latest value of each test. */
export function earlySigns(findings: EarlySignFinding[]): EarlySign[] {
  const signs: EarlySign[] = [];
  for (const finding of latestByTest(findings)) {
    const n = numericValue(finding.value);
    if (n === null) continue;
    const rule = RULES.find((r) => r.test(normalised(finding.test)) && r.matches(n));
    if (!rule) continue;
    signs.push({ key: rule.key, text: rule.text(finding.value.trim()), report: finding.report, reportDate: finding.reportDate });
  }
  return signs;
}
