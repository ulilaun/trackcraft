-- 0029: Wählbare Bereiche (Issue #135, Uli 12.12.2026). Gesundheit, Form und Plan einzeln ein-/ausschaltbar;
-- Aktivitäten, Segmente, Strecken und Statistik sind immer an. Gilt für alle Geräte, Vorgabe alles an.
-- Ausschalten blendet nur aus, Daten bleiben erhalten.
CREATE TABLE module_settings (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    health         INTEGER NOT NULL DEFAULT 1 CHECK (health IN (0, 1)),
    form           INTEGER NOT NULL DEFAULT 1 CHECK (form IN (0, 1)),
    plan           INTEGER NOT NULL DEFAULT 1 CHECK (plan IN (0, 1)),
    updated_at_ms  INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO module_settings (id) VALUES (1);
