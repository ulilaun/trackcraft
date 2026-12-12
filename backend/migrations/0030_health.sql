-- 0030: Gesundheit, erste Fassung Gewicht und Körperzusammensetzung (Issue #9, Uli 03./12.12.2026).
-- Werte in Gramm bzw. Prozent; die Oberfläche rechnet in kg/lb um (#110).

-- Körpergröße für den BMI selbst eingetragener Messungen (bei Garmin-Messungen gilt Garmins Wert).
ALTER TABLE users ADD COLUMN height_cm INTEGER CHECK (height_cm IS NULL OR height_cm BETWEEN 100 AND 250);

-- source: manual (in TrackCraft eingetragen) oder garmin (Abruf). garmin_key = „samplePk:date“ der Garmin-Messung,
-- garmin_source_type = INDEX_SCALE, USER_SETTING, UNKNOWN. edited = in TrackCraft geändert; der Abruf überschreibt
-- dann nichts mehr (TrackCraft gewinnt). bmi nur bei Garmin; für eigene Messungen rechnet TrackCraft beim Lesen.
CREATE TABLE body_measurements (
    id                  TEXT PRIMARY KEY,
    measured_at_ms      INTEGER NOT NULL,
    weight_g            INTEGER NOT NULL CHECK (weight_g BETWEEN 1000 AND 500000),
    body_fat_pct        REAL CHECK (body_fat_pct IS NULL OR body_fat_pct BETWEEN 0 AND 100),
    body_water_pct      REAL CHECK (body_water_pct IS NULL OR body_water_pct BETWEEN 0 AND 100),
    muscle_mass_g       INTEGER CHECK (muscle_mass_g IS NULL OR muscle_mass_g BETWEEN 0 AND 500000),
    bone_mass_g         INTEGER CHECK (bone_mass_g IS NULL OR bone_mass_g BETWEEN 0 AND 500000),
    bmi                 REAL,
    note                TEXT,
    source              TEXT NOT NULL CHECK (source IN ('manual', 'garmin')),
    garmin_key          TEXT UNIQUE,
    garmin_source_type  TEXT,
    edited              INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL
) STRICT;
CREATE INDEX idx_body_measurements_time ON body_measurements (measured_at_ms);

-- In TrackCraft gelöschte Garmin-Messungen: der Abruf bringt sie nicht wieder.
CREATE TABLE garmin_deleted_measurements (
    garmin_key     TEXT PRIMARY KEY,
    deleted_at_ms  INTEGER NOT NULL
) STRICT;

-- Abruf der Gesundheitswerte im Garmin-Lauf: eigener Schalter, eigener Stand, eigener Fehler (bricht den
-- Aktivitätsabruf nicht ab). Erster Abruf holt die ganze Historie, danach die letzten 30 Tage.
ALTER TABLE garmin_settings ADD COLUMN health_enabled INTEGER NOT NULL DEFAULT 1 CHECK (health_enabled IN (0, 1));
ALTER TABLE garmin_settings ADD COLUMN health_backfill_done INTEGER NOT NULL DEFAULT 0 CHECK (health_backfill_done IN (0, 1));
ALTER TABLE garmin_settings ADD COLUMN health_last_success_ms INTEGER;
ALTER TABLE garmin_settings ADD COLUMN health_last_error_code TEXT;
ALTER TABLE garmin_settings ADD COLUMN health_last_error_message TEXT;
