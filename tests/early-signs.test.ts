import { describe, expect, it } from "vitest";
import { findEarlySigns, formatReportDate, type EarlySignInput } from "../src/shared/early-signs";

const f = (over: Partial<EarlySignInput> & Pick<EarlySignInput, "test" | "value">): EarlySignInput => ({
  report: "Annual blood test",
  reportDate: "2026-11-20",
  ...over,
});

const seed: EarlySignInput[] = [
  f({ test: "HbA1c", value: "6.1", report: "Annual blood test", reportDate: "2026-11-20" }),
  f({ test: "LDL Cholesterol", value: "172", report: "Annual blood test", reportDate: "2026-11-20" }),
  f({ test: "eGFR", value: "52", report: "Annual blood test", reportDate: "2026-11-20" }),
  f({ test: "Haemoglobin", value: "13.8", report: "Annual blood test", reportDate: "2026-11-20" }),
  f({ test: "HbA1c", value: "6.8", report: "Spring blood test", reportDate: "2026-05-10" }),
  f({ test: "LDL Cholesterol", value: "118", report: "Spring blood test", reportDate: "2026-05-10" }),
];

describe("early sign rules", () => {
  it("finds the three seed signs, each with its report and date", () => {
    const signs = findEarlySigns(seed);
    expect(signs.map((s) => s.sentence)).toEqual([
      "HbA1c of 6.1 % is in the range doctors call prediabetes.",
      "LDL cholesterol of 172 mg/dL is high.",
      "eGFR of 52 is below 60, which can be an early sign of reduced kidney function.",
    ]);
    expect(signs.every((s) => s.from === 'From "Annual blood test", 20 Nov 2026')).toBe(true);
  });

  it("uses only the value from the most recent report that has a test", () => {
    const signs = findEarlySigns(seed);
    const text = signs.map((s) => s.sentence).join(" ");
    expect(text).toContain("HbA1c of 6.1 %");
    expect(text).not.toContain("6.8");
    expect(text).not.toContain("118");
  });

  it("reports an HbA1c of 6.5 or more in the diabetes range", () => {
    const signs = findEarlySigns([f({ test: "HbA1c", value: "6.8", report: "Spring blood test", reportDate: "2026-05-10" })]);
    expect(signs[0]!.sentence).toBe("HbA1c of 6.8 % is in the range doctors use for diabetes.");
    expect(signs[0]!.from).toBe('From "Spring blood test", 10 May 2026');
  });

  it("matches test names case-insensitively", () => {
    expect(findEarlySigns([f({ test: "ldl cholesterol", value: "170" })])[0]!.sentence).toBe("LDL cholesterol of 170 mg/dL is high.");
  });

  it("says nothing when there are no reports", () => {
    expect(findEarlySigns([])).toEqual([]);
  });

  it("says nothing when no rule matches", () => {
    expect(findEarlySigns([f({ test: "HbA1c", value: "5.2" }), f({ test: "LDL Cholesterol", value: "90" }), f({ test: "eGFR", value: "88" })])).toEqual([]);
  });

  it("skips values that are not numbers", () => {
    expect(findEarlySigns([f({ test: "HbA1c", value: "not read" }), f({ test: "eGFR", value: "pending" })])).toEqual([]);
  });

  it("formats report dates as day month year", () => {
    expect(formatReportDate("2026-11-20")).toBe("20 Nov 2026");
    expect(formatReportDate(null)).toBeNull();
  });
});
