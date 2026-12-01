import { describe, expect, it } from "vitest";
import { earlySigns, numericValue, type EarlySignFinding } from "../src/shared/early-signs";
import { buildPatientContext } from "../src/worker/ai/context";
import { call, db, metaHeader, pdfBytes, signIn, userId } from "./helpers";

const finding = (test: string, value: string, over: Partial<EarlySignFinding> = {}): EarlySignFinding => ({
  test,
  value,
  report: "Annual blood test",
  reportDate: "2026-11-20",
  order: { reportDate: "2026-11-20", createdAt: 1 },
  ...over,
});

describe("early-signs rules", () => {
  it("reads the first number out of a value", () => {
    expect(numericValue("6.1")).toBe(6.1);
    expect(numericValue("< 5")).toBe(5);
    expect(numericValue("1,250")).toBe(1250);
    expect(numericValue("Negative")).toBeNull();
  });

  it("uses the exact wording the app must show", () => {
    const signs = earlySigns([
      finding("HbA1c", "6.1"),
      finding("LDL Cholesterol", "172"),
      finding("eGFR", "52"),
    ]);
    expect(signs.map((s) => s.text)).toEqual([
      "HbA1c of 6.1 % is in the range doctors call prediabetes.",
      "LDL cholesterol of 172 mg/dL is high.",
      "eGFR of 52 is below 60, which can be an early sign of reduced kidney function.",
    ]);
    expect(signs[0]).toMatchObject({ report: "Annual blood test", reportDate: "2026-11-20" });
  });

  it("treats HbA1c of 6.5 or more as diabetes range and ignores values below 5.7", () => {
    expect(earlySigns([finding("HbA1c", "6.5")])[0]!.text).toBe("HbA1c of 6.5 % is in the range doctors use for diabetes.");
    expect(earlySigns([finding("HbA1c", "6.4")])[0]!.key).toBe("hba1c-prediabetes");
    expect(earlySigns([finding("HbA1c", "5.6")])).toEqual([]);
  });

  it("only flags LDL at 160 or above", () => {
    expect(earlySigns([finding("LDL", "160")])).toHaveLength(1);
    expect(earlySigns([finding("LDL", "159.9")])).toEqual([]);
  });

  it("only flags eGFR below 60", () => {
    expect(earlySigns([finding("eGFR", "59")])).toHaveLength(1);
    expect(earlySigns([finding("eGFR", "60")])).toEqual([]);
  });

  it("uses only the value from the most recent report that has the test", () => {
    const signs = earlySigns([
      finding("HbA1c", "6.1", { order: { reportDate: "2026-11-20", createdAt: 2 } }),
      finding("HbA1c", "6.8", { report: "Spring blood test", reportDate: "2026-05-10", order: { reportDate: "2026-05-10", createdAt: 1 } }),
    ]);
    expect(signs).toHaveLength(1);
    expect(signs[0]!.text).toBe("HbA1c of 6.1 % is in the range doctors call prediabetes.");
    expect(signs[0]!.report).toBe("Annual blood test");
  });

  it("returns nothing when nothing matches", () => {
    expect(earlySigns([finding("Haemoglobin", "13.8"), finding("TSH", "2.1")])).toEqual([]);
    expect(earlySigns([])).toEqual([]);
  });
});

describe("early signs API", () => {
  const consent = (cookie: string) => call("/api/v1/account/consents", { cookie, body: { kinds: ["ai_processing"] } });

  async function upload(cookie: string, body: string, title: string, reportDate: string) {
    const res = await call("/api/v1/patients/me/reports", {
      cookie,
      raw: pdfBytes(body),
      headers: { "content-type": "application/pdf", "x-report-meta": metaHeader({ title, type: "Laboratory", reportDate }) },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { report: { id: string } }).report.id;
  }

  it("returns only the signed-in patient's own signs, from the latest report per test", async () => {
    const cookie = await signIn("early-a@example.com", "198.51.100.180");
    await consent(cookie);
    const older = await upload(cookie, "HbA1c: 6.8 % (4.0-5.6)\nLDL cholesterol: 172 mg/dL (0-130)", "Spring blood test", "2026-05-10");
    const newer = await upload(cookie, "HbA1c: 6.1 % (4.0-5.6)\neGFR: 52  (60-100)", "Annual blood test", "2026-11-20");
    for (const id of [older, newer]) expect((await call(`/api/v1/patients/me/reports/${id}/read`, { cookie, method: "POST" })).status).toBe(200);

    const res = await call("/api/v1/patients/me/reports/early-signs", { cookie });
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { key: string; text: string; report: string; reportDate: string }[] };
    expect(items).toEqual([
      expect.objectContaining({ key: "hba1c-prediabetes", text: "HbA1c of 6.1 % is in the range doctors call prediabetes.", report: "Annual blood test", reportDate: "2026-11-20" }),
      expect.objectContaining({ key: "egfr-low", report: "Annual blood test" }),
      expect.objectContaining({ key: "ldl-high", text: "LDL cholesterol of 172 mg/dL is high.", report: "Spring blood test" }),
    ]);

    // Another patient sees none of these.
    const other = await signIn("early-b@example.com", "198.51.100.181");
    const empty = (await (await call("/api/v1/patients/me/reports/early-signs", { cookie: other })).json()) as { items: unknown[] };
    expect(empty.items).toEqual([]);

    // The assistant's record now states the early signs too.
    const ctx = await buildPatientContext(db, { userId: await userId(cookie) });
    expect(ctx.text).toContain("Early signs from reports:");
    expect(ctx.text).toContain('From "Annual blood test", 2026-11-20');
  });
});
