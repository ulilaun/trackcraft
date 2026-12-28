-- 0039: Namen von Orten und Pässen für das Höhenprofil-Fenster (#128, Uli 28.12.2026): abschaltbarer Kachelabruf.
ALTER TABLE place_settings ADD COLUMN names_enabled INTEGER NOT NULL DEFAULT 1 CHECK (names_enabled IN (0, 1));
