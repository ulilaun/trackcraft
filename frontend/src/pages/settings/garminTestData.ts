import type { GarminStatus } from "../../api/client";

/** Status des Garmin-Abrufs für Tests: eingerichtet, noch nie gelaufen. */
export const garminBase = (p: Partial<GarminStatus> = {}): GarminStatus => ({
  configured: true,
  key_unreadable: false,
  key_set_at: "2026-11-14T18:00:00.000Z",
  enabled: false,
  start_date: null,
  interval_minutes: 30,
  backfill_done: false,
  running: false,
  progress: { phase: "", total: 0, processed: 0, imported: 0, linked: 0, locked: 0, rejected: 0, failed: 0, health_new: 0, health_updated: 0 },
  last_run_started_at: null,
  last_run_finished_at: null,
  last_success_at: null,
  last_error: null,
  counts: { imported: 0, linked: 0, locked: 0, rejected: 0, failed: 0 },
  health: { enabled: true, backfill_done: false, last_success_at: null, last_error: null, measurements: 0 },
  ...p,
});
