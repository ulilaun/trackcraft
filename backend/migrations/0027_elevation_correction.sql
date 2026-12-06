-- 0027: Höhe korrigieren (Issue #105, Uli 02.12.2026). Originaldatei und `track_sections.data` bleiben unverändert;
-- die korrigierten Punkte stehen daneben in `corrected_data` (gleiches Format RFC-0022, gleiche Punktzahl, nur die Höhe
-- weicht ab). „Original wiederherstellen“ löscht Zeile und Spalte wieder. Ein Ersetzen der Aktivität verwirft die Korrektur.
-- `method`: `dem` = Höhe aus Copernicus ersetzt die Aufzeichnung (der Aufstieg aus der Datei gilt dann nicht mehr),
-- `offset` = Barometerverlauf bleibt, nur um `offset_m` verschoben (der Aufstieg ändert sich nicht).
ALTER TABLE track_sections ADD COLUMN corrected_data BLOB;

CREATE TABLE elevation_corrections (
    activity_id    TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    method         TEXT NOT NULL CHECK (method IN ('dem', 'offset')),
    model          TEXT NOT NULL,
    smoothing_m    REAL NOT NULL CHECK (smoothing_m >= 0),
    offset_m       REAL,
    created_at_ms  INTEGER NOT NULL
) STRICT;

-- Ob Kacheln des Höhenmodells geladen werden dürfen; pflegt die Oberfläche wie den OpenStreetMap-Abruf (0013).
CREATE TABLE elevation_settings (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    download_enabled  INTEGER NOT NULL DEFAULT 1 CHECK (download_enabled IN (0, 1)),
    updated_at_ms     INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO elevation_settings (id) VALUES (1);
