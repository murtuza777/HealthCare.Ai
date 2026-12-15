# Healthcare.AI architecture

How the app is built, what each component does, how requests move through it, and a proposed design for retrieval-augmented generation (RAG) with Cloudflare Vectorize.

> **Status legend.** Everything in sections 1 to 7 is **built**, tested and deployed. Section 8 (RAG with Vectorize) is a **proposed design**: it is not in the code yet. The two are kept separate on purpose, so nothing here claims more than exists.

**Contents:** [1. Overview](#1-overview) · [2. System diagram](#2-system-diagram) · [3. Components](#3-components) · [4. Data model](#4-data-model) · [5. Request flows](#5-request-flows) · [6. Security, privacy and clinical safety](#6-security-privacy-and-clinical-safety) · [7. Design decisions and trade-offs](#7-design-decisions-and-trade-offs) · [8. Proposed: RAG with Cloudflare Vectorize](#8-proposed-rag-with-cloudflare-vectorize) · [9. Limits and next steps](#9-limits-and-next-steps)

---

## 1. Overview

Healthcare.AI is a shared heart-health record for people living with a heart condition and the family members who look after them. Patients log readings, medicines and symptoms; caretakers see only what the patient shares and are alerted when something needs attention; doctors get an expiring, read-only link.

The whole product is **one TypeScript codebase and one Cloudflare deploy**:

| | |
|---|---|
| Runtime | One Cloudflare Worker serves the web app, the API and the scheduled jobs |
| Storage | D1 (SQLite) for records, R2 for uploaded report files |
| AI | Workers AI: Llama 3.3 70B for answers, a vision model and document-to-text for reading reports |
| Jobs | One cron trigger, every minute |
| Cost | $0 on Cloudflare's free plan until there are real users |
| Size | About 11,800 lines of TypeScript, 26 tables, 237 tests |

**The one principle to remember:** AI explains, rules decide. Emergencies, out-of-range lab values, trend alerts and what gets saved are all plain, tested code. The model never makes a safety decision.

---

## 2. System diagram

```mermaid
flowchart LR
  subgraph Clients
    P["Patient or caretaker<br/>React SPA, installable PWA"]
    D["Doctor, no account<br/>expiring link or QR"]
    PH["Phones<br/>push notifications"]
  end

  subgraph W["Cloudflare Worker (one deploy)"]
    A["Static assets<br/>the built web app"]
    API["Hono API /api/v1<br/>session check"]
    R["Routes<br/>patients, assistant, care, account, public"]
    DAL["Data access layer<br/>authorises every query"]
    RULES["Shared clinical rules<br/>src/shared"]
    AIL["AI layer<br/>context, prompt, model, reader"]
    J["Jobs<br/>doses, reminders, daily review, outbox"]
  end

  D1[("D1 (SQLite)<br/>26 tables")]
  R2[("R2<br/>report files")]
  WAI["Workers AI"]
  CRON(["Cron trigger<br/>every minute"])
  OUT["Web Push and email"]

  P -- "loads app" --> A
  P -- "HTTPS + session cookie" --> API
  D -- "share token" --> R
  API --> R
  R --> RULES
  R --> DAL
  R --> AIL
  AIL --> DAL
  AIL -- "prompt" --> WAI
  DAL -- "SQL via Drizzle" --> D1
  DAL -- "files" --> R2
  CRON --> J
  J --> DAL
  J -- "queued sends" --> OUT
  OUT --> PH
```

Two things to notice:

1. **Every path to storage goes through the data access layer (DAL).** D1 has no row-level security, so the DAL is where access is enforced, and a lint rule stops any other module from importing the database.
2. **The shared rules run in two places.** The browser bundles `src/shared` to warn as the patient types; the server runs the same code as the source of truth.

---

## 3. Components

### 3.1 Browser app (`src/client`)

| | |
|---|---|
| Built with | React 19, Vite, React Router, TanStack Query, Tailwind CSS, Recharts |
| Responsibility | Every screen: overview, readings, assistant, medicines, symptoms, reports, history, caretaker views, visit summary, profile |
| Key parts | `routes/` (one file per screen), `components/` (shared UI such as `CriticalBanner`, `ReportValues`, `ActionOffers`), `lib/queries.ts` (data hooks), `lib/api.ts` (typed client) |

- **Typed end to end.** `lib/api.ts` uses Hono's client with the Worker's route types, so a renamed field breaks the build instead of production.
- **Server state lives in TanStack Query.** After each change the related queries are invalidated, so the overview, history and assistant stay in step.
- **Installable PWA.** A service worker receives Web Push, shows the reminder, and handles the "Taken" button inside the notification. The emergency button works offline.
- **Design system "Quiet record"** (`DESIGN.md`): serif headings, near-black ink, red reserved for alerts, large type for older patients, WCAG AA contrast and keyboard support.

### 3.2 Shared rules (`src/shared`)

Plain functions and Zod schemas used by **both** the browser and the Worker.

| File | What it decides |
|---|---|
| `vitals.ts` | Validates readings (plausible ranges, diastolic below systolic, not in the future) and classifies them: normal, borderline, high, low or emergency range |
| `symptoms.ts` | Red-flag combinations, such as chest pain with breathlessness or one-sided weakness |
| `assistant.ts` | Emergency detection in free text, including negations ("I don't have chest pain") and questions ("what causes chest pain?") |
| `insights.ts` | Daily trend rules: blood pressure rising week on week, a high week, fast resting pulse, missed doses, sudden weight gain, no readings |
| `findings.ts` | Low, normal or high for a lab value against the range printed on the report |
| `actions.ts` | Readings and symptoms stated in an assistant message, offered as a Save button |
| `csv-import.ts` | Parses a home monitor's CSV export in the browser |
| `doses.ts` | Turns a medicine schedule into dose times in the patient's own time zone |
| `risk.ts`, `emergency.ts`, `reminders.ts`, `care.ts`, `profile.ts` | Risk factors, emergency number by country, reminder timing, caretaker permissions and quiet hours, profile validation |

Because these are pure functions, they carry most of the test suite and are the files a clinician would review.

### 3.3 Worker entry and API (`src/worker/index.ts`, `src/worker/routes`)

- **Hono** app mounted at `/api`, with security headers and `Cache-Control: no-store` on every response.
- `wrangler.jsonc` runs the Worker first for `/api/*`; every other path serves the single-page app.
- Routes, all under `/api/v1` behind a session check except `public`:

| Route file | Covers |
|---|---|
| `patients.ts` | `/patients/:id/...`: profile, readings and import, medicines, doses, adherence, symptoms, reports and their values, share links, reminders, alerts, the timeline. `:id` may be `me`; caretaker access is decided by the DAL |
| `assistant.ts` | Chat (streamed), conversations, ratings, visit questions, status (consent, quota) |
| `care.ts` | Invitations, accepting, the caretaker's view of a patient, quiet hours, acknowledging alerts |
| `account.ts` | Consents, data export, account deletion, "who looked at my record" |
| `push.ts` | Registering a device for Web Push, the "Taken" action from a notification |
| `public.ts` | Account-free access through a share token (the doctor's view and its files) |

- **Errors** map to plain JSON (`AccessDenied` to 403, validation to 400 with field messages). Request bodies are never logged, because they may contain health data.

### 3.4 Authentication (`src/worker/auth.ts`, `src/worker/password.ts`)

- **Better Auth** with email and password, email verification and password reset by code, optional Google sign-in and Cloudflare Turnstile.
- **The password never reaches the server.** The browser stretches it with PBKDF2-SHA256 (600,000 rounds, salted with the email). The server stores a salted HMAC of that with a secret pepper, which costs about 0.1 ms of CPU and fits the Worker's limits.
- **Sessions:** an httpOnly, revocable session cookie stored in D1, a 5-minute signed cookie cache, and 15-minute EdDSA access tokens (`/api/auth/token`, public keys at `/api/auth/jwks`).

### 3.5 Data access layer (`src/worker/dal`)

The only code that touches the database. One file per area: `vitals`, `symptoms`, `medications`, `doses`, `reports`, `shares`, `care`, `alerts`, `assistant`, `reminders`, `timeline`, `monitor`, `account`, `push`, `profile`.

```ts
// src/worker/dal/authz.ts (simplified)
type Need = "owner" | "any" | "vitals" | "meds" | "reports" | "alerts";

async function assertAccess(db, actor, patientId, need) {
  if (actor.userId === patientId) return;            // the patient themself
  if (need === "owner") throw new AccessDenied();    // all writes are owner-only
  const link = await activeCareLink(db, patientId, actor.userId);
  if (!link || (need !== "any" && !link.permissions.includes(need))) throw new AccessDenied();
}
```

Every DAL function starts with `assertAccess`. Writes are owner-only; caretakers can only read what they were granted. Tests try to read another person's data and expect 403 or 404.

### 3.6 Storage

| Store | Holds | Notes |
|---|---|---|
| **D1** (SQLite) | All records: profile, readings, medicines and doses, symptoms, reports metadata and values, shares, care links, alerts, conversations, reminders, consents, audit log, outbox | Drizzle ORM, schema in `src/worker/db/schema.ts`, migrations in `drizzle/`. Times stored in UTC; dose times computed in each patient's time zone |
| **R2** | Uploaded report files | Private bucket, key `users/<id>/reports/<reportId>`. The real file type is checked from its first bytes; files are served only through access-checked routes |

### 3.7 AI layer (`src/worker/ai`)

| File | Does |
|---|---|
| `context.ts` | Builds the patient summary the model answers from, **on the server, through the DAL**: profile, latest readings with status, blood pressure and pulse trends, medicines, 7-day adherence, recent symptoms, out-of-range report values, upcoming appointments |
| `prompt.ts` | Safety rules for the model. The app itself states whether any reading is in the emergency range, so the model never has to judge it |
| `model.ts` | Workers AI wrapper: streams replies as plain text, returns token counts, and has a fake mode for tests |
| `reader.ts` | Report reader: PDF to text (`toMarkdown`) or photo to text (vision model), then the model copies out test, value, unit and printed range as JSON. Low or high is computed by `shared/findings.ts`, not the model |

**Order of checks for every assistant message** (`routes/assistant.ts`):

1. Emergency check in plain code. "I have chest pain" gets a fixed, human-written reply, and the model is never called.
2. Consent to AI processing.
3. Model available.
4. Daily quota (25 per person).
5. Save the question, build context, stream the reply, save the answer.
6. If the model fails, the question is withdrawn and the quota refunded.

### 3.8 Background jobs (`src/worker/jobs`)

One cron trigger (`* * * * *`) calls `runScheduled`, which runs each job in its own try/catch. Every job is idempotent and works in small batches.

| Job | When | Does |
|---|---|---|
| Generate doses | :00 and :30 | Creates today's and tomorrow's dose rows in each patient's time zone |
| Dose reminders | every minute | Sends due reminders (30-minute window), grouped per patient, with a "Taken" action |
| Missed doses | every 5 minutes | Marks doses missed 2 hours after their time; tells caretakers, unless the dose is over 6 hours old (after an outage) |
| Appointment reminders | every minute | The day before and 2 hours before; stale ones are closed silently |
| Daily review | 9am in each patient's time zone | Runs the trend rules in `shared/insights.ts`; a finding is not repeated for 6 days |
| Outbox | every minute | Sends queued pushes and emails, retries failures |

### 3.9 Notifications (`src/worker/notifications`)

- **Web Push** implemented directly on Web Crypto (VAPID and RFC 8291 encryption), so no Node library is needed.
- **Email** through Resend, used for verification codes, invitations and critical alerts.
- **Outbox pattern:** requests and jobs write to the `outbox` table; the outbox job delivers. A slow push service never delays a request, and failed sends retry.
- **Caretaker preferences:** channels and quiet hours. During quiet hours only emergencies notify; everything else waits on their dashboard.

### 3.10 Tests (`tests/`)

- **Vitest inside Cloudflare's runtime** (`@cloudflare/vitest-plugin`) against a real local D1 with all migrations applied.
- Tests call the real HTTP routes with real sign-up, sessions and SQL; only the AI model is replaced (`AI_MODE=fake`) so results are deterministic.
- 237 tests across rules (emergency phrases, trends, flags, CSV parsing), permissions, jobs at simulated times, and each API area.

---

## 4. Data model

26 tables in D1, grouped by purpose:

| Group | Tables |
|---|---|
| Auth | `user`, `session`, `account`, `verification`, `jwks`, `rate_limit` |
| Health record | `profiles`, `vitals`, `symptoms`, `medications`, `dose_events`, `reminders` |
| Reports and sharing | `reports`, `report_findings`, `shares`, `share_items`, `share_access_log` |
| Care team and alerts | `care_links`, `alerts`, `outbox`, `push_subscriptions` |
| Assistant | `conversations`, `messages`, `ai_usage` |
| Compliance | `consents`, `audit_log` |

Conventions: text UUID ids, UTC timestamps in milliseconds, JSON stored as text, `ON DELETE CASCADE` from `user` so deleting an account removes every row.

---

## 5. Request flows

### 5.1 Logging an emergency-range reading

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as Worker API
  participant DAL as Data access layer
  participant DB as D1
  participant O as Outbox job
  participant C as Caretaker's phone
  B->>B: shared rules classify 185/121 as emergency range, warning shown
  B->>API: POST /patients/me/vitals
  API->>API: Zod validation
  API->>DAL: addVital(actor, patient)
  DAL->>DB: owner check, insert with classification
  API->>DAL: raiseAlert (fixed rule, no AI)
  DAL->>DB: alert + outbox rows for caretakers with "alerts"
  API-->>B: 201, browser shows emergency banner and call button
  O->>C: push and email, quiet hours never hold an emergency
```

### 5.2 Asking the assistant

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as Assistant route
  participant DAL as Data access layer
  participant AI as Workers AI
  B->>API: POST /assistant/chat
  API->>API: emergency check in code
  alt emergency
    API-->>B: fixed reply with emergency number, model not called
  else not an emergency
    API->>API: consent, availability, daily quota
    API->>DAL: build context from the patient's own record
    API->>AI: system prompt + context + recent turns
    AI-->>B: streamed reply
    API->>DAL: save reply, count tokens
  end
```

### 5.3 Reading an uploaded report

1. Upload: file type checked from its bytes, stored in R2, metadata in D1.
2. On request: PDF to text, or photo to text with the vision model.
3. The model copies out `{test, value, unit, refLow, refHigh}` as JSON; invalid rows are dropped.
4. `shared/findings.ts` flags each value against its printed range.
5. The patient can correct any value; corrections survive a re-read.
6. Out-of-range values reach the assistant's context, the visit summary and the doctor's share view.

### 5.4 Doctor's share link

1. The patient picks reports, an expiry (1 hour, 24 hours or 7 days) and whether to include latest readings.
2. A random 32-byte token is returned once; only its SHA-256 hash is stored.
3. `/share/:token` re-checks expiry and revocation on every request, logs each opening, and returns only the shared reports, their out-of-range values and, if chosen, latest readings.

---

## 6. Security, privacy and clinical safety

**Access**
- One authorisation layer; writes owner-only; caretakers read only what they were granted; removal ends access immediately.
- Every caretaker view is written to the audit log, which the patient can see.
- Share tokens are random, stored hashed, expire and can be revoked.

**Data handling**
- Consent recorded before any record is sent to the AI model.
- Full export (JSON) and account deletion that removes every row and file.
- No health data or email addresses in URLs; request bodies never logged; IPs stored as salted hashes.
- Secrets in Cloudflare's secret store, never in the repository.

**Clinical safety**
- Emergency detection, red flags, lab flags and trend alerts are deterministic and tested, and run without AI.
- The assistant never tells anyone to start, stop or change a medicine.
- Imported historical readings never trigger family alerts.
- Thresholds are documented and still need clinician review before real use.

**Compliance position:** designed toward HIPAA, GDPR and India's DPDP Act principles (least access, audit, consent, access and deletion rights). It is **not** certified; production use would need business associate agreements with each vendor, a risk assessment and operational policies.

---

## 7. Design decisions and trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| Everything on Cloudflare's free plan | $0 until real users, one deploy, global edge | D1 has no row-level security; Worker CPU limits; vendor lock-in |
| One data access layer, enforced by lint | The only safe answer to "no row-level security" | More code per query; the guarantee depends on reviewing one module well |
| Safety rules in code, AI for language only | Deterministic, testable, works when the model is down | Rules miss nuance; thresholds need clinical review |
| Shared validation in browser and server | Instant feedback and one definition of truth | Rule changes ship with the app (one deploy here anyway) |
| Outbox for notifications | Requests stay fast; failed sends retry | Up to a minute of delay |
| Password stretched in the browser | Fits the CPU limit; the server never sees passwords | Slower sign-in on old phones; the pepper can never change |
| Server builds the AI context | The model only sees the signed-in patient's record | Larger prompts than a client-chosen context |
| Real database in tests, fake AI | Catches SQL and permission bugs mocks would hide | Slower suite; real model behaviour checked by hand |

---

## 8. Proposed: RAG with Cloudflare Vectorize

> **Not built yet.** This section is a design for the next step of the assistant. It follows the same rules as the rest of the system: the DAL decides access, rules decide safety, and AI only explains.

### 8.1 What problem RAG solves here

Today the assistant's context is a **compact summary**: report titles, out-of-range values, latest readings and trends. That leaves two gaps:

| Gap | Example question | Why the summary can't answer it |
|---|---|---|
| **The full text of the patient's own reports** | "What did my echo report say about my ejection fraction?" "Did my discharge letter mention a follow-up?" | Narrative findings, impressions and doctors' notes aren't numbers, so `report_findings` doesn't hold them, and whole reports don't fit in every prompt |
| **Trusted general explanations** | "What is atrial fibrillation?" "Why does amlodipine cause ankle swelling?" | The model answers from its training, with no source and no way to keep wording consistent with approved patient education |

RAG fixes both: store reports and approved reference material as searchable chunks, retrieve only the few that match the question, and put them in the prompt **with a citation**.

### 8.2 Where RAG must NOT be used

| Decision | Stays as |
|---|---|
| Is this an emergency? | `shared/assistant.ts` rules, before any retrieval or model call |
| Is a lab value low or high? | `shared/findings.ts` against the printed range |
| Trend alerts, dose status, permissions | Plain code and the DAL |

Retrieval changes **what the model can explain**, never **what the app decides**.

### 8.3 Two indexes, kept apart

| Index | Holds | Contains health data? | Filtered by |
|---|---|---|---|
| `hc-reports` | Chunks of each patient's own uploaded reports | **Yes** | `userId` metadata index (required on every query) |
| `hc-knowledge` | Curated, clinician-reviewed patient education (conditions, medicines, lifestyle), licensed for this use | No | `topic`, `language` |

Keeping them as separate indexes means a bug in one query path can never return another patient's report while searching general knowledge, and the knowledge index can be rebuilt freely.

**Why a metadata filter and not namespaces for patients:** Vectorize allows 1,000 namespaces per index on the free plan and 50,000 on Workers Paid, which would cap the number of patients. A `userId` metadata index (string, the first 64 bytes are indexed; our ids are 32 characters) has no such cap.

### 8.4 Architecture

```mermaid
flowchart TB
  subgraph Ingest["Ingestion (when a report is read)"]
    U["Report in R2"] --> T["Text: toMarkdown or vision model<br/>(reader.ts, already built)"]
    T --> C["Chunk: about 800 characters,<br/>split on headings and paragraphs"]
    C --> S1[("D1: report_chunks<br/>id, reportId, userId, text")]
    C --> E1["Embed with Workers AI<br/>@cf/baai/bge-base-en-v1.5, 768 dims"]
    E1 --> V1[("Vectorize hc-reports<br/>id + metadata: userId, reportId")]
  end

  subgraph Ask["Answering a question"]
    Q["Question"] --> EM{"Emergency rule?"}
    EM -- "yes" --> FIX["Fixed reply, stop"]
    EM -- "no" --> CQ["Consent, availability, quota"]
    CQ --> E2["Embed the question"]
    E2 --> V1q["Query hc-reports<br/>filter userId = caller, topK 5"]
    E2 --> V2q["Query hc-knowledge<br/>topK 3"]
    V1q --> DALc["Load chunk text through the DAL<br/>(re-checks ownership)"]
    V2q --> KB[("D1: knowledge_chunks")]
    DALc --> P["Prompt: record summary +<br/>retrieved passages with citations"]
    KB --> P
    P --> LLM["Llama 3.3 70B"] --> A["Answer citing<br/>'Echo report, 2 Nov 2026'"]
  end
```

### 8.5 Data model additions

Vectorize stores **only vectors and ids**. The text stays in D1, where the DAL can check access before anyone reads it. No health text is ever written into Vectorize metadata.

```ts
// src/worker/db/schema.ts (proposed)
export const reportChunks = sqliteTable("report_chunks", {
  id: id(),                                        // also the vector id in Vectorize
  reportId: text("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),                   // order within the report
  text: text("text").notNull(),
  embeddedAt: ts("embedded_at"),                   // null until the vector is written
});

export const knowledgeChunks = sqliteTable("knowledge_chunks", {
  id: id(),
  source: text("source").notNull(),                // title and publisher of the reviewed leaflet
  url: text("url"),
  topic: text("topic").notNull(),                  // e.g. "atrial-fibrillation", "amlodipine"
  language: text("language").notNull().default("en"),
  reviewedBy: text("reviewed_by").notNull(),       // clinician sign-off is required to publish
  reviewedAt: text("reviewed_at").notNull(),
  text: text("text").notNull(),
});
```

### 8.6 Configuration

```jsonc
// wrangler.jsonc (proposed additions)
"vectorize": [
  { "binding": "REPORT_VECTORS", "index_name": "hc-reports" },
  { "binding": "KNOWLEDGE_VECTORS", "index_name": "hc-knowledge" }
]
```

```bash
npx wrangler vectorize create hc-reports --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index hc-reports --property-name=userId --type=string
npx wrangler vectorize create hc-knowledge --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index hc-knowledge --property-name=topic --type=string
```

Create the metadata indexes **before** inserting vectors: Vectorize only indexes metadata on vectors written after the metadata index exists.

### 8.7 Ingestion

Runs after a report is read (the reader already produces its text), so no extra AI call is needed for the text itself.

```ts
// src/worker/ai/rag.ts (proposed sketch)
const EMBED = "@cf/baai/bge-base-en-v1.5"; // 768 dimensions

export async function indexReport(env: Env, db: Db, report: Report, text: string) {
  const chunks = chunkText(text, 800);                       // split on headings, then paragraphs
  const rows = await saveChunks(db, report, chunks);         // D1 first: the source of truth
  const { data } = await env.AI.run(EMBED, { text: rows.map((r) => r.text) });
  await env.REPORT_VECTORS.upsert(
    rows.map((r, i) => ({ id: r.id, values: data[i], metadata: { userId: report.userId, reportId: report.id } })),
  );
  await markEmbedded(db, rows.map((r) => r.id));
}
```

- **Idempotent:** a re-read deletes the report's old chunk ids from Vectorize and D1, then writes new ones.
- **Batching:** Vectorize accepts up to 1,000 vectors per upsert from a Worker; a long report is embedded in batches.
- **Failure:** if embedding fails, chunks stay in D1 with `embeddedAt` null and a cron job retries, the same pattern as the outbox.

### 8.8 Retrieval in the assistant

Added between building the context and calling the model, after all the existing checks:

```ts
// inside routes/assistant.ts (proposed)
const [q] = (await env.AI.run(EMBED, { text: [message] })).data;

const mine = await env.REPORT_VECTORS.query(q, { topK: 5, filter: { userId: actor.userId } });
const hits = mine.matches.filter((m) => m.score >= 0.6);   // threshold tuned on an evaluation set

// The DAL loads the text and checks ownership again: the filter is not the only guard.
const passages = await reportChunksForAssistant(db, actor, hits.map((h) => h.id));

const general = await env.KNOWLEDGE_VECTORS.query(q, { topK: 3 });
```

The prompt then adds:

```
Passages from the patient's own reports (cite as [Report: title, date]):
...
Reviewed patient information (cite as [Source: publisher]):
...
Answer only from these passages and the record. If they don't cover the question, say so.
```

### 8.9 Privacy and deletion

| Event | What happens |
|---|---|
| Report deleted | D1 chunks cascade; `REPORT_VECTORS.deleteByIds(chunkIds)` removes the vectors |
| Account deleted | Same for every report of that user, in batches |
| Consent to AI withdrawn | Stop indexing; delete that user's vectors |
| Caretaker asks | Caretakers don't use the patient's assistant, so `hc-reports` is never queried for them |
| Export | `report_chunks` text is included in the JSON export |

Defence in depth: the `userId` filter in Vectorize **and** the ownership check in the DAL when loading text. Either alone would block a leak.

### 8.10 Capacity and cost on Cloudflare

From Cloudflare's published Vectorize limits and pricing:

| | Free plan | Workers Paid |
|---|---|---|
| Stored vector dimensions | 5 million (about 6,500 vectors at 768 dims) | 10 million included, then $0.05 per 100 million |
| Queried vector dimensions per month | 30 million | 50 million included, then $0.01 per million |
| Indexes per account | 100 | 50,000 included |
| Namespaces per index | 1,000 | 50,000 |
| Metadata indexes per index | 10 | 10 |
| Max `topK` with metadata or values | 50 | 50 |
| Max dimensions per vector | 1,536 | 1,536 |

At 768 dimensions and about 800 characters per chunk, the free plan holds roughly 6,500 chunks, enough for a pilot of a few hundred patients with a handful of reports each. Beyond that, Workers Paid makes it cents a month at this scale. Queries count against the stored vectors too, so query volume and index size both matter.

### 8.11 How it would be tested

- **Fake mode, as today:** a deterministic fake embedder (hash of the words into a vector) so tests can check ingestion, deletion and the `userId` filter without calling Workers AI.
- **Permission tests:** patient A's question never returns patient B's chunks, even with identical text.
- **Retrieval evaluation set:** about 50 real-looking questions over sample reports with the expected passages, measuring recall at 5 and checking every answer cites a source. Run by hand against the real model before each change to chunking or the threshold.
- **Safety tests unchanged:** emergency phrases still short-circuit before any retrieval.

### 8.12 Rollout

1. Add the tables and the two indexes; create metadata indexes first.
2. Index reports on read, behind a feature flag; backfill reports already read.
3. Retrieval in the assistant for report questions only, with citations shown in the answer.
4. Build the knowledge base only from clinician-reviewed, licensed material, with `reviewedBy` required.
5. Measure: thumbs-up rate on answers that used retrieval, citation accuracy, and quota cost per answer.

### 8.13 Risks

| Risk | Mitigation |
|---|---|
| Wrong passage retrieved, confident answer | Score threshold; answers must cite; "say so if the passages don't cover it" in the prompt |
| Another patient's text leaks | Separate index, required `userId` filter, DAL re-check, permission tests |
| Unreviewed medical content | Knowledge base accepts only rows with a clinician sign-off |
| OCR errors in photographed reports | Cite the report so the patient can open the original; corrections in the values screen |
| Non-English reports | Start English-only; evaluate a multilingual embedding model before adding languages |

---

## 9. Limits and next steps

**Not done yet**
- Clinician review of thresholds and red-flag rules.
- Real users; email to people other than the owner needs a verified sending domain.
- RAG with Vectorize (section 8).
- FHIR integration: readings as `Observation`, medicines as `MedicationStatement`, reports as `DiagnosticReport`, with SMART on FHIR authorisation.
- Device sync (Bluetooth cuffs, Apple Health, Google Fit), languages beyond English.

**At scale**
- D1 is one SQLite database per app: read replicas, or Postgres behind the same DAL.
- Cloudflare Queues instead of the per-minute cron for notifications at volume.
- Monitoring that alerts when reminders or the outbox fall behind.
