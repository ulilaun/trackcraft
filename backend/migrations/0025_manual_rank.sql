-- 0025: Mehrdeutige Versuche von Hand werten (Issue #97, Uli 01.12.2026).
-- `deviation_m`: nur bei mehrdeutiger Passage, Meter neben der Referenz plus nicht abgedeckte Referenz (unabhängig von
-- der Reihenfolge). `manually_ranked`: der Versuch ist gewertet, weil Uli es so entschieden hat und die Abweichung
-- höchstens `[segments] manual_rank_ratio` · Länge, mindestens `manual_rank_min_m` beträgt.
-- Die Entscheidung steht in `manual_ranks` und übersteht jede Neuberechnung; Versuche werden über Segment, Aktivität
-- und Startzeit (± 60 s) wiedergefunden. Liegt die Abweichung später über der Schwelle, bleibt der Versuch ungewertet.
ALTER TABLE segment_efforts ADD COLUMN deviation_m REAL CHECK (deviation_m IS NULL OR deviation_m >= 0);
ALTER TABLE segment_efforts ADD COLUMN manually_ranked INTEGER NOT NULL DEFAULT 0 CHECK (manually_ranked IN (0, 1));

CREATE TABLE manual_ranks (
    segment_id     TEXT NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
    activity_id    TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    start_time_ms  INTEGER NOT NULL,
    created_at_ms  INTEGER NOT NULL,
    PRIMARY KEY (segment_id, activity_id, start_time_ms)
) STRICT;
