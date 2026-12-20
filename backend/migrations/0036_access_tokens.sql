-- Zugänge für externe Programme (#150, Uli 19./20.12.2026): je Zugang ein Token (nur als SHA-256 gespeichert)
-- und freigegebene Bereiche. Nur lesend; Nutzung je Zugang, Methode und Tag zusammengefasst.
CREATE TABLE access_tokens (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    token_hash      TEXT NOT NULL UNIQUE,
    -- Letzte vier Zeichen des Tokens, damit man Zugänge in der Oberfläche auseinanderhalten kann.
    token_hint      TEXT NOT NULL,
    -- JSON-Liste der Bereiche: activities, segments, routes, statistics, form, plan, health
    areas           TEXT NOT NULL,
    heart_rate      INTEGER NOT NULL DEFAULT 0 CHECK (heart_rate IN (0, 1)),
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL,
    last_used_at_ms INTEGER
) STRICT;

CREATE TABLE access_usage (
    access_id   TEXT NOT NULL REFERENCES access_tokens (id) ON DELETE CASCADE,
    -- Lokaler Tag (Zeitzone der Konfiguration), JJJJ-MM-TT
    day         TEXT NOT NULL,
    -- Methode und Pfadvorlage, z. B. „GET /activities/{id}“
    operation   TEXT NOT NULL,
    count       INTEGER NOT NULL CHECK (count >= 1),
    first_at_ms INTEGER NOT NULL,
    last_at_ms  INTEGER NOT NULL,
    PRIMARY KEY (access_id, day, operation)
) STRICT;

CREATE INDEX idx_access_usage_day ON access_usage (day);

-- Abgewiesene Anfragen mit Token landen einzeln im Audit-Protokoll: neue Aktion `access`, Objektart `access_token`.
CREATE TABLE audit_log_new (
    id          TEXT PRIMARY KEY,
    at_ms       INTEGER NOT NULL,
    action      TEXT NOT NULL CHECK (action IN ('import', 'replace', 'delete', 'backup', 'restore', 'access')),
    object_type TEXT NOT NULL CHECK (object_type IN ('activity', 'segment', 'import_job', 'backup', 'access_token')),
    object_id   TEXT,
    outcome     TEXT NOT NULL CHECK (outcome IN ('ok', 'failed')),
    details     TEXT
) STRICT;
INSERT INTO audit_log_new (id, at_ms, action, object_type, object_id, outcome, details)
    SELECT id, at_ms, action, object_type, object_id, outcome, details FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
CREATE INDEX idx_audit_at ON audit_log (at_ms);
