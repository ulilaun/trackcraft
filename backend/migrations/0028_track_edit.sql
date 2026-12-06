-- 0028: Track bearbeiten (Issue #106, Uli 02./06.12.2026). Nur Punkte wegnehmen: Start/Ende abschneiden oder einen
-- Abschnitt ausschneiden (wird eine Lücke, Zeitstempel bleiben). Originaldatei und `track_sections` bleiben unverändert;
-- die Schnitte stehen als Liste daneben und gelten überall beim Lesen. „Original wiederherstellen“ löscht die Zeile und
-- schreibt die gemerkten Werte zurück. Ein Ersetzen der Aktivität verwirft die Schnitte.
--
-- `cuts`: JSON-Liste `[[section_index, start_index, end_index], …]` mit entfernten Punkten (einschließlich, Indizes der
-- gespeicherten Messpunkte), sortiert, ohne Überlappung.
-- `original_*`: Werte der Aktivität vor dem ersten Schnitt; Start, Gesamtzeit, Distanz und Herzfrequenz rechnet jeder
-- Schnitt von hier aus neu.
-- `removed_point_count`, `section_count`: entfernte Punkte und Zahl der Abschnitte danach (eine Lücke teilt einen Abschnitt).
CREATE TABLE track_edits (
    activity_id                     TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    cuts                            TEXT NOT NULL,
    removed_point_count             INTEGER NOT NULL CHECK (removed_point_count > 0),
    section_count                   INTEGER NOT NULL CHECK (section_count > 0),
    original_start_time_ms          INTEGER NOT NULL,
    original_start_time_original_ms INTEGER,
    original_start_time_origin      TEXT NOT NULL,
    original_total_time_ms          INTEGER NOT NULL,
    original_total_time_original_ms INTEGER,
    original_total_time_origin      TEXT NOT NULL,
    original_distance_m             REAL,
    original_distance_origin        TEXT,
    original_avg_heart_rate_bpm     INTEGER,
    original_heart_rate_origin      TEXT,
    created_at_ms                   INTEGER NOT NULL,
    updated_at_ms                   INTEGER NOT NULL
) STRICT;
