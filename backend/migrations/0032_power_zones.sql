-- 0032: Leistungszonen, IF und TSS (#141, Uli 16.12.2026).
-- Zonensätze wie bei der HF (`hr_zone_sets`): je Sportklasse (NULL = allgemeiner Satz) ab einem lokalen Datum,
-- der älteste allgemeine Satz gilt auch davor. `bounds`: untere Grenzen der Zonen 2 bis 7 in Prozent der FTP (JSON).
CREATE TABLE power_zone_sets (
    id            TEXT PRIMARY KEY,
    sport_class   TEXT,
    valid_from    TEXT NOT NULL CHECK (date(valid_from) = valid_from),
    ftp_w         INTEGER NOT NULL CHECK (ftp_w BETWEEN 50 AND 1000),
    bounds        TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX power_zone_sets_valid_from ON power_zone_sets (coalesce(sport_class, ''), valid_from);

-- Abgeleitete Leistungswerte je Aktivität für Liste und Summen; ohne Leistung alle Werte NULL.
-- TSS ist nur Kennzahl, Belastung und Form rechnen weiter mit TRIMP.
CREATE TABLE activity_power (
    activity_id       TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    inputs_hash       TEXT NOT NULL,
    avg_power_w       REAL,
    normalized_power_w REAL,
    power_seconds     INTEGER NOT NULL DEFAULT 0,
    zone_set_id       TEXT,
    ftp_w             INTEGER,
    intensity         REAL,
    tss               REAL CHECK (tss IS NULL OR tss >= 0),
    zone_seconds      TEXT,
    computed_at_ms    INTEGER NOT NULL
) STRICT;
