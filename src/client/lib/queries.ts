// Data hooks for the signed-in patient's own data ("me"). Caretaker views reuse these with a patientId later.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferRequestType } from "hono/client";
import { api, ok } from "./api";
import { IMPORT_BATCH, type VitalType } from "../../shared/vitals";
import type { ImportedReading } from "../../shared/csv-import";

const p = api.patients[":patientId"];
const me = { patientId: "me" } as const;

export const keys = {
  profile: ["profile", "me"] as const,
  vitals: (type?: VitalType) => ["vitals", "me", type ?? "all"] as const,
  latest: ["vitals", "me", "latest"] as const,
  medications: ["medications", "me"] as const,
  symptoms: ["symptoms", "me"] as const,
};

/** Medicines drive today's doses and adherence, so refresh all three together. */
function invalidateMedicines(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: keys.medications });
  void qc.invalidateQueries({ queryKey: ["doses", "me"] });
  void qc.invalidateQueries({ queryKey: ["adherence", "me"] });
}

// --- Profile ---------------------------------------------------------------
export function useProfile() {
  return useQuery({ queryKey: keys.profile, queryFn: async () => (await ok(await p.profile.$get({ param: me }))).profile });
}

export type ProfileUpdate = InferRequestType<typeof p.profile.$put>["json"];
export function useSaveProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: ProfileUpdate) => (await ok(await p.profile.$put({ param: me, json }))).profile,
    onSuccess: (profile) => {
      qc.setQueryData(keys.profile, profile);
      void qc.invalidateQueries({ queryKey: ["doses", "me"] });
    },
  });
}

// --- Vitals ----------------------------------------------------------------
export function useVitals(type?: VitalType, limit = 100) {
  return useQuery({
    queryKey: [...keys.vitals(type), limit],
    queryFn: async () => (await ok(await p.vitals.$get({ param: me, query: { type, limit } }))).items,
  });
}

export function useLatestVitals() {
  return useQuery({ queryKey: keys.latest, queryFn: async () => (await ok(await p.vitals.latest.$get({ param: me }))).latest });
}

export type VitalNew = InferRequestType<typeof p.vitals.$post>["json"];
export function useAddVital() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: VitalNew) => (await ok(await p.vitals.$post({ param: me, json }))).vital,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vitals", "me"] }),
  });
}

export function useDeleteVital() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.vitals[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vitals", "me"] }),
  });
}

// --- Medications -----------------------------------------------------------
export function useMedications(includeInactive = false) {
  return useQuery({
    queryKey: [...keys.medications, includeInactive],
    queryFn: async () => (await ok(await p.medications.$get({ param: me, query: includeInactive ? { all: "1" } : {} }))).items,
  });
}

export type MedicationNew = InferRequestType<typeof p.medications.$post>["json"];
export function useAddMedication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: MedicationNew) => (await ok(await p.medications.$post({ param: me, json }))).medication,
    onSuccess: () => invalidateMedicines(qc),
  });
}

export function useSetMedicationActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) =>
      (await ok(await p.medications[":id"].$patch({ param: { ...me, id }, json: { active } }))).medication,
    onSuccess: () => invalidateMedicines(qc),
  });
}

export function useDeleteMedication() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.medications[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => invalidateMedicines(qc),
  });
}

// --- Symptoms --------------------------------------------------------------
const fetchSymptoms = async () => ok(await p.symptoms.$get({ param: me }));

export function useSymptoms() {
  return useQuery({ queryKey: keys.symptoms, queryFn: fetchSymptoms, select: (d) => d.items });
}

/** Server-side count of symptoms in the last 7 days; shares the symptoms query, so it refreshes with it. */
export function useSymptomsLast7Days() {
  return useQuery({ queryKey: keys.symptoms, queryFn: fetchSymptoms, select: (d) => d.last7Days });
}

export type SymptomNew = InferRequestType<typeof p.symptoms.$post>["json"];
export function useAddSymptom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: SymptomNew) => ok(await p.symptoms.$post({ param: me, json })),
    // Not awaited: the form is free for the next entry as soon as the save lands, while the list refreshes.
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.symptoms });
    },
  });
}

export function useDeleteSymptom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.symptoms[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.symptoms }),
  });
}

// --- Reports ---------------------------------------------------------------
export const reportKeys = { list: ["reports", "me"] as const, shares: ["shares", "me"] as const };

export function useReports() {
  return useQuery({ queryKey: reportKeys.list, queryFn: async () => (await ok(await p.reports.$get({ param: me }))).items });
}

export type Report = NonNullable<ReturnType<typeof useReports>["data"]>[number];

export const reportFileUrl = (id: string, download = false) =>
  `/api/v1/patients/me/reports/${encodeURIComponent(id)}/file${download ? "?download=1" : ""}`;

/** UTF-8 safe base64url for the X-Report-Meta header. */
function toBase64Url(json: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type ReportUpload = {
  file: File;
  meta: { title: string; type: string; reportDate?: string; doctor?: string; facility?: string; note?: string };
};

export function useUploadReport() {
  const qc = useQueryClient();
  return useMutation({
    // Raw file body (not multipart): the Worker streams it to R2 with minimal CPU.
    mutationFn: async ({ file, meta }: ReportUpload) =>
      ok<{ report: Report }>(
        await fetch("/api/v1/patients/me/reports", {
          method: "POST",
          headers: { "content-type": file.type || "application/octet-stream", "x-report-meta": toBase64Url(meta) },
          body: file,
        }),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: reportKeys.list }),
  });
}

export function useDeleteReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.reports[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: reportKeys.list });
      void qc.invalidateQueries({ queryKey: reportKeys.shares });
    },
  });
}

// --- Share links -------------------------------------------------------------
export function useShares() {
  return useQuery({ queryKey: reportKeys.shares, queryFn: async () => (await ok(await p.shares.$get({ param: me }))).items });
}

export type ShareNew = InferRequestType<typeof p.shares.$post>["json"];
export function useCreateShare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: ShareNew) => ok(await p.shares.$post({ param: me, json })),
    onSuccess: () => qc.invalidateQueries({ queryKey: reportKeys.shares }),
  });
}

export function useRevokeShare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.shares[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: reportKeys.shares }),
  });
}

// --- Doses, adherence and reminders ----------------------------------------
export const doseKeys = {
  day: (date?: string) => ["doses", "me", date ?? "today"] as const,
  adherence: (days: number) => ["adherence", "me", days] as const,
  push: ["push", "status"] as const,
};

export function useDoses(date?: string) {
  return useQuery({
    queryKey: doseKeys.day(date),
    queryFn: async () => ok(await p.doses.$get({ param: me, query: { date } })),
    refetchInterval: 5 * 60_000, // statuses move to "missed" as time passes
  });
}

export type DoseMark = InferRequestType<typeof p.doses.$post>["json"];
export function useMarkDose() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: DoseMark) => ok(await p.doses.$post({ param: me, json })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["doses", "me"] });
      void qc.invalidateQueries({ queryKey: ["adherence", "me"] });
    },
  });
}

export function useAdherence(days = 7) {
  return useQuery({ queryKey: doseKeys.adherence(days), queryFn: async () => ok(await p.adherence.$get({ param: me, query: { days } })) });
}

export function usePushStatus() {
  return useQuery({ queryKey: doseKeys.push, queryFn: async () => ok(await api.push.status.$get()) });
}

// --- Values read from a report ----------------------------------------------
const findingsKey = (reportId: string) => ["reports", "me", reportId, "findings"] as const;

export function useFindings(reportId: string | null) {
  return useQuery({
    queryKey: findingsKey(reportId ?? "none"),
    enabled: Boolean(reportId),
    queryFn: async () => (await ok(await p.reports[":id"].findings.$get({ param: { ...me, id: reportId! } }))).items,
  });
}
export type Finding = NonNullable<ReturnType<typeof useFindings>["data"]>[number];

export type ReadOutcome = "ok" | "consent" | "quota" | "unavailable" | "unreadable" | "model";

/** Ask the assistant to read the values printed on a report. Resolves with what happened, never throws for expected refusals. */
export function useReadReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string): Promise<ReadOutcome> => {
      const res = await p.reports[":id"].read.$post({ param: { ...me, id } });
      const body = (await res.json().catch(() => ({}))) as { kind?: string };
      const kind = body.kind;
      if (kind === "ok" || kind === "consent" || kind === "quota" || kind === "unreadable" || kind === "model") return kind;
      return "unavailable";
    },
    onSettled: (_r, _e, id) => {
      void qc.invalidateQueries({ queryKey: reportKeys.list });
      void qc.invalidateQueries({ queryKey: findingsKey(id) });
      void qc.invalidateQueries({ queryKey: ["reports", "me", "out-of-range"] });
      void qc.invalidateQueries({ queryKey: ["assistant", "status"] });
    },
  });
}

export type FindingEdit = InferRequestType<(typeof p.reports.findings)[":findingId"]["$put"]>["json"];
export function useSaveFinding(reportId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, json }: { id: string; json: FindingEdit }) => ok(await p.reports.findings[":findingId"].$put({ param: { ...me, findingId: id }, json })),
    onSuccess: () => qc.invalidateQueries({ queryKey: findingsKey(reportId) }),
  });
}

export function useDeleteFinding(reportId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.reports.findings[":findingId"].$delete({ param: { ...me, findingId: id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: findingsKey(reportId) }),
  });
}

/** Report results outside the range printed on the report (for the visit summary). */
export function useOutOfRange() {
  return useQuery({ queryKey: ["reports", "me", "out-of-range"], queryFn: async () => (await ok(await p.reports["out-of-range"].$get({ param: me }))).items });
}

/** Early signs worked out from the patient's own report values by fixed rules (no AI). */
export function useEarlySigns() {
  return useQuery({
    queryKey: ["reports", "me", "early-signs"],
    queryFn: async () => (await ok(await p.reports["early-signs"].$get({ param: me }))).items,
  });
}

// --- Things worth a look (found by the daily review of the record) ----------
const insightsKey = ["alerts", "me"] as const;

export function useMyAlerts() {
  return useQuery({ queryKey: insightsKey, queryFn: async () => (await ok(await p.alerts.$get({ param: me }))).items });
}

export function useDismissAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (alertId: string) => ok(await p.alerts[":alertId"].ack.$post({ param: { ...me, alertId } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: insightsKey }),
  });
}

// --- Appointments and reminders ----------------------------------------------
const remindersKey = ["reminders", "me"] as const;

export function useReminders() {
  return useQuery({ queryKey: remindersKey, queryFn: async () => (await ok(await p.reminders.$get({ param: me }))).items });
}

export function useAddReminder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (json: { kind: "appointment" | "custom"; title: string; dueAt: string }) =>
      ok(await fetch("/api/v1/patients/me/reminders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) })),
    onSuccess: () => qc.invalidateQueries({ queryKey: remindersKey }),
  });
}

export function useDeleteReminder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => ok(await p.reminders[":id"].$delete({ param: { ...me, id } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: remindersKey }),
  });
}

// --- Import readings from a file ---------------------------------------------

/** Sends the readings in batches; resolves with the totals. */
export function useImportVitals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (readings: ImportedReading[]) => {
      const total = { added: 0, duplicates: 0 };
      for (let i = 0; i < readings.length; i += IMPORT_BATCH) {
        const items = readings.slice(i, i + IMPORT_BATCH).map((r) => ({ ...r, measuredAt: r.measuredAt.toISOString() }));
        const res = await ok<{ added: number; duplicates: number }>(
          await fetch("/api/v1/patients/me/vitals/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) }),
        );
        total.added += res.added;
        total.duplicates += res.duplicates;
      }
      return total;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["vitals", "me"] }),
  });
}
