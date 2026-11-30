-- 0024: Belastung je Versuch (Issue #77, Uli 30.11.2026: je Versuch genau, für Strecken und Segmente).
-- Abgeleitet wie `activity_loads`: Banister-TRIMP nur über die Zeit des Versuchs. `inputs_hash` fasst die Eingaben
-- zusammen (Formelversion, Zonensatz, Faktoren, Revision der Aktivität, Zeitfenster des Versuchs); weicht er ab,
-- rechnet der Hintergrund die Zeile neu. Neu bewertete Versuche bekommen neue IDs, alte Zeilen fallen per CASCADE weg.
CREATE TABLE effort_loads (
    effort_id      TEXT PRIMARY KEY REFERENCES segment_efforts(id) ON DELETE CASCADE,
    inputs_hash    TEXT NOT NULL,
    method         TEXT NOT NULL CHECK (method IN ('samples', 'average', 'estimated')),
    trimp          REAL NOT NULL CHECK (trimp >= 0),
    computed_at_ms INTEGER NOT NULL
) STRICT;
