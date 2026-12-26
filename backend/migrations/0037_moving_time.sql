-- 0037: Bewegungszeit (#164, Uli 26.12.2026). Nur ergänzte Spalten, damit die Schnappschüsse zusammengefügter
-- Aktivitäten (0033) gültig bleiben.
--
-- `moving_time_ms`: Zeit ohne Pausen; NULL = nicht bestimmbar oder noch nicht berechnet, dann gilt die Gesamtzeit.
-- `moving_time_origin`: 'file' = aus den Angaben des Geräts, 'gps_points' = aus den Messpunkten.
-- `device_moving_ms`: Zeit mit aufgezeichneter Geschwindigkeit bzw. Timerzeit der FIT-Session; bleibt beim Zuschneiden
-- stehen, damit „Original wiederherstellen“ sie wieder nutzen kann.
-- `moving_time_rule`: Regelstand (Version und Schwellen), mit dem die Originaldatei zuletzt gelesen wurde. Weicht er ab
-- oder fehlt er, rechnet der Hintergrundlauf die Aktivität neu; so kommt auch der Bestand zu seinen Werten.
ALTER TABLE activities ADD COLUMN moving_time_ms INTEGER CHECK (moving_time_ms IS NULL OR moving_time_ms >= 0);
ALTER TABLE activities ADD COLUMN moving_time_origin TEXT CHECK (moving_time_origin IS NULL OR moving_time_origin IN ('file', 'gps_points'));
ALTER TABLE activities ADD COLUMN device_moving_ms INTEGER CHECK (device_moving_ms IS NULL OR device_moving_ms >= 0);
ALTER TABLE activities ADD COLUMN moving_time_rule TEXT;
