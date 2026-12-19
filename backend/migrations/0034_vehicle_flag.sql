-- 0034: Fahrzeugvermerk statt Sperre (Issue #153, Uli 19.12.2026). Eine Session mit erkanntem Fahrzeugabschnitt
-- (RFC-0008 Abschnitt 5.1) wird importiert und markiert statt gesperrt; solange `flagged`, wird sie nicht ausgewertet
-- (Matching, Statistik, Belastung, Leistung, Summen, Vergleich). Zuschneiden prüft erneut (`cleared`), „Kein Fahrzeug,
-- trotzdem werten“ bestätigt von Hand (`confirmed`).
--
-- `vehicle_status`: NULL = nie ein Fund. `vehicle_finding`: JSON des letzten Funds (Kriterium, Zeitraum, Höchst-
-- und Grenzgeschwindigkeit), bleibt bei `cleared`/`confirmed` zur Anzeige stehen.
ALTER TABLE activities ADD COLUMN vehicle_status TEXT
    CHECK (vehicle_status IS NULL OR vehicle_status IN ('flagged', 'cleared', 'confirmed'));
ALTER TABLE activities ADD COLUMN vehicle_finding TEXT
    CHECK (vehicle_finding IS NULL OR json_valid(vehicle_finding));

CREATE INDEX idx_activities_vehicle_flagged ON activities (vehicle_status) WHERE vehicle_status = 'flagged';

-- Bisher wegen Fahrzeug gesperrte Garmin-Abrufe einmal vergessen: der nächste Lauf holt sie neu (Uli 19.12.2026).
-- Der Gesamtimport liest die Liste dafür noch einmal ganz.
UPDATE garmin_settings SET backfill_done = 0
    WHERE id = 1 AND EXISTS (SELECT 1 FROM garmin_activities WHERE status = 'locked' AND reason_code = 'locked_vehicle');
DELETE FROM garmin_activities WHERE status = 'locked' AND reason_code = 'locked_vehicle';
