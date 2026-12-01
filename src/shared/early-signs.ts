// Early signs worked out from the values read from the patient's own uploaded reports. These are
// plain, fixed rules in code, never the AI model. Each sign is "raise it with your doctor", not a
// diagnosis. Only the value from the most recent report that has a given test is used.

export const EARLY_SIGNS_HEADING = "Early signs to raise with your doctor";
export const EARLY_SIGNS_DISCLAIMER = "These are not a diagnosis. Raise them with your doctor.";
export const EARLY_SIGNS_NONE = "Nothing in your reports stands out.";

export type EarlySignInput = {
  test: string;
  value: string;
  /** Title of the report the value was read from. */
  report: string;
  /** The report's date as stored (YYYY-MM-DD), or null if it has none. */
  reportDate: string | null;
  /** When the finding row was created, used to break ties on the same report date. */
  createdAt?: Date | number | string | null;
  /** When the report was created, a second tie-break. */
  reportCreatedAt?: Date | number | string | null;
};

export type EarlySign = { sentence: string; from: string };

const num = (value: string): number | null => {
  const m = value.replace(/,/g, "").match(/^\s*[<>≤≥]?\s*(-?\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-20" -> "20 Nov 2026". Falls back to the text as given. */
export function formatReportDate(date: string | null | undefined): string | null {
  if (!date) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date.trim());
  if (!m) return date.trim() || null;
  const [, y, mo, d] = m;
  const month = MONTHS[Number(mo) - 1];
  if (!month) return date.trim();
  return `${Number(d)} ${month} ${y}`;
}

const time = (v: EarlySignInput["createdAt"]): number => {
  if (v == null) return 0;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
};

type TestKey = "hba1c" | "ldl" | "egfr";

const testOf = (test: string): TestKey | null => {
  const t = test.trim().toLowerCase().replace(/\s+/g, " ");
  if (t === "hba1c" || t === "hb a1c") return "hba1c";
  if (t.includes("ldl")) return "ldl";
  if (t === "egfr" || t.includes("egfr")) return "egfr";
  return null;
};

const sentenceFor = (key: TestKey, value: number, raw: string): string | null => {
  if (key === "hba1c") {
    if (value >= 6.5) return `HbA1c of ${raw} % is in the range doctors use for diabetes.`;
    if (value >= 5.7) return `HbA1c of ${raw} % is in the range doctors call prediabetes.`;
    return null;
  }
  if (key === "ldl") return value >= 160 ? `LDL cholesterol of ${raw} mg/dL is high.` : null;
  return value < 60 ? `eGFR of ${raw} is below 60, which can be an early sign of reduced kidney function.` : null;
};

/**
 * Pick the early signs from the patient's report values. For each test only the value from the
 * most recent report that has it is considered. Returns an empty list when nothing matches.
 */
export function findEarlySigns(findings: readonly EarlySignInput[]): EarlySign[] {
  const latest = new Map<TestKey, { finding: EarlySignInput; at: number }>();
  for (const f of findings) {
    const key = testOf(f.test);
    if (!key) continue;
    // Sort newest report first, then newest finding, then newest report row.
    const at = time(f.reportDate ? new Date(`${f.reportDate}T00:00:00Z`) : null) * 1e6 + time(f.reportCreatedAt) * 1e3 + time(f.createdAt);
    const current = latest.get(key);
    if (!current || at > current.at) latest.set(key, { finding: f, at });
  }

  const out: EarlySign[] = [];
  for (const f of findings) {
    const key = testOf(f.test);
    if (!key || latest.get(key)?.finding !== f) continue;
    const n = num(f.value);
    if (n === null) continue;
    const raw = f.value.replace(/,/g, "").match(/^\s*[<>≤≥]?\s*(-?\d+(?:\.\d+)?)/)?.[1] ?? f.value.trim();
    const sentence = sentenceFor(key, n, raw);
    if (!sentence) continue;
    const date = formatReportDate(f.reportDate);
    out.push({ sentence, from: `From "${f.report}"${date ? `, ${date}` : ""}` });
  }
  return out;
}
