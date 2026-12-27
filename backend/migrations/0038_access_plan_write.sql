-- 0038: Schalter „Darf planen“ je Zugang (#180, Uli 27.12.2026): geplante Einheiten einzeln anlegen, ändern und
-- löschen. Vorgabe aus, bestehende Zugänge lesen also weiter nur.
ALTER TABLE access_tokens ADD COLUMN plan_write INTEGER NOT NULL DEFAULT 0 CHECK (plan_write IN (0, 1));
