-- 0031: Leistung und Trittfrequenz (Leistungsdaten Stufe 1, Uli 16.12.2026). Die Messpunkte können jetzt Format-
-- version 2 haben (RFC-0022); die Tabelle `track_sections` bleibt, wie sie ist.
--
-- Nachlesen für vorhandene Aktivitäten: ein einmaliger Hintergrundlauf liest Leistung und Trittfrequenz aus den
-- gespeicherten Originaldateien und trägt sie über die Zeitstempel in die gespeicherten Punkte ein. Titel, Korrekturen,
-- Schnitte und alle anderen Werte bleiben. Der Lauf geht nach Aktivitäts-ID vor (`cursor` = zuletzt erledigte ID) und
-- setzt nach einem Neustart dort fort. Er umfasst nur Aktivitäten, die vor der Migration angelegt wurden
-- (`before_ms`); spätere Importe bringen die Werte schon mit.
--
-- `updated`: Aktivitäten, die neue Werte bekamen; `missing`: Originaldatei fehlt oder ist nicht lesbar.
CREATE TABLE sensor_backfill (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    before_ms      INTEGER NOT NULL,
    total          INTEGER NOT NULL CHECK (total >= 0),
    processed      INTEGER NOT NULL DEFAULT 0 CHECK (processed >= 0),
    updated        INTEGER NOT NULL DEFAULT 0 CHECK (updated >= 0),
    missing        INTEGER NOT NULL DEFAULT 0 CHECK (missing >= 0),
    cursor         TEXT,
    finished_at_ms INTEGER
) STRICT;

INSERT INTO sensor_backfill (id, before_ms, total, finished_at_ms)
SELECT 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000, count(*),
       CASE WHEN count(*) = 0 THEN CAST(strftime('%s', 'now') AS INTEGER) * 1000 END
FROM activities;
