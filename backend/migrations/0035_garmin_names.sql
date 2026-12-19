-- Garmin-Namen (#152, Uli 19.12.2026): Name und Beschreibung aus der Garmin-Liste je Abruf merken, damit auch
-- spätere Wiederholungen sie haben; `names_done` = Altbestand einmal nachbenannt (nur Ersatztitel).
ALTER TABLE garmin_activities ADD COLUMN name TEXT;
ALTER TABLE garmin_activities ADD COLUMN description TEXT;
ALTER TABLE garmin_settings ADD COLUMN names_done INTEGER NOT NULL DEFAULT 0 CHECK (names_done IN (0, 1));
