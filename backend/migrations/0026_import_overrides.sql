-- 0026: Titel und Beschreibung, die beim Upload mitgegeben werden (Issue #98, Strava-Export: `activities.csv`).
-- Gelten wie `source_sport_override` nur für Dateien mit genau einer Session. Der Titel ersetzt den Titel aus der Datei,
-- die Beschreibung wird beim Speichern gesetzt.
ALTER TABLE import_jobs ADD COLUMN title_override TEXT;
ALTER TABLE import_jobs ADD COLUMN description_override TEXT;
