-- Puts the Contexer test account's reports back to a known state before each browser check.
-- Local database only: `npx wrangler d1 execute DB --local --file tests/contexer/seed.sql`.
DELETE FROM reports WHERE user_id IN (SELECT id FROM user WHERE email LIKE 'contexer-test-%@example.com');
DELETE FROM symptoms WHERE user_id IN (SELECT id FROM user WHERE email LIKE 'contexer-test-%@example.com');
INSERT INTO reports (id, user_id, title, type, report_date, r2_key, mime, size, extraction_status, summary, created_at)
  SELECT 'seed-report-new', id, 'Annual blood test', 'Laboratory', '2026-11-20', 'seed/none', 'application/pdf', 10, 'done', 'Lab report.', 1795132800000
  FROM user WHERE email LIKE 'contexer-test-%@example.com';
INSERT INTO reports (id, user_id, title, type, report_date, r2_key, mime, size, extraction_status, summary, created_at)
  SELECT 'seed-report-old', id, 'Spring blood test', 'Laboratory', '2026-05-10', 'seed/none', 'application/pdf', 10, 'done', 'Lab report.', 1778371200000
  FROM user WHERE email LIKE 'contexer-test-%@example.com';
INSERT INTO report_findings (id, report_id, test, value, unit, ref_low, ref_high, flag, confirmed_by_user) VALUES
  ('seed-f1', 'seed-report-new', 'HbA1c', '6.1', '%', 4.0, 5.6, 'high', 0),
  ('seed-f2', 'seed-report-new', 'LDL Cholesterol', '172', 'mg/dL', NULL, 130, 'high', 0),
  ('seed-f3', 'seed-report-new', 'eGFR', '52', 'mL/min/1.73m2', 60, NULL, 'low', 0),
  ('seed-f4', 'seed-report-new', 'Haemoglobin', '13.8', 'g/dL', 13, 17, 'normal', 0),
  ('seed-f5', 'seed-report-new', 'TSH', '2.1', 'mIU/L', 0.4, 4.0, 'normal', 0),
  ('seed-f6', 'seed-report-old', 'HbA1c', '6.8', '%', 4.0, 5.6, 'high', 0),
  ('seed-f7', 'seed-report-old', 'LDL Cholesterol', '118', 'mg/dL', NULL, 130, 'normal', 0);
