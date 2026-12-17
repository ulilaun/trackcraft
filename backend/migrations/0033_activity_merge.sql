-- 0033: Aktivitäten zusammenfügen (Issue #132, Uli 09./17.12.2026), Gegenstück zum Zuschneiden (0028). Wer unterwegs
-- versehentlich Stopp drückt, hat eine Fahrt in zwei Aktivitäten; der Nachfolger wird an die erste angehängt, beliebig
-- oft. Originaldateien und Messpunkte bleiben unverändert: die Abschnitte des Nachfolgers wechseln nur die Aktivität
-- (Abschnittsnummern dahinter), die Zeile des Nachfolgers wird als Schnappschuss gemerkt. „Wieder trennen“ legt alle
-- Teile mit ihrer alten ID wieder an und gibt ihnen ihre Abschnitte zurück.
--
-- `activity_merges`: eine Zeile je zusammengefügter Aktivität. `original_row` = JSON der eigenen Zeile vor dem ersten
-- Zusammenfügen (Spaltenname → Wert); beim Trennen gelten daraus Gesamtzeit, Distanz, Herzfrequenz, Aufstieg aus der
-- Datei, Position und Ausreißerzahl wieder.
-- `activity_merge_parts`: die angehängten Teile in zeitlicher Reihenfolge (`position` ab 1). `snapshot` = JSON der Zeile des
-- Teils (wie `original_row`); `first_section_index`/`section_count` = seine Abschnitte in der zusammengefügten
-- Aktivität; `original_file_id`/`session_index` halten das Original des Teils (Download, Dublettenprüfung, Sicherung);
-- `garmin_ids` = JSON-Liste der Garmin-Einträge, die auf den Teil zeigten (zeigen jetzt auf die zusammengefügte
-- Aktivität); `planned_unit_id` = mit dem Teil verknüpfte geplante Einheit.
--
-- Eine künftige Migration, die Spalten von `activities` umbaut (nicht nur ergänzt), muss die Schnappschüsse mitziehen.
CREATE TABLE activity_merges (
    activity_id   TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    original_row  TEXT NOT NULL CHECK (json_valid(original_row)),
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE activity_merge_parts (
    activity_id         TEXT NOT NULL REFERENCES activity_merges(activity_id) ON DELETE CASCADE,
    position            INTEGER NOT NULL CHECK (position >= 1),
    part_id             TEXT NOT NULL UNIQUE,
    original_file_id    TEXT NOT NULL REFERENCES original_files(id) ON DELETE RESTRICT,
    session_index       INTEGER NOT NULL CHECK (session_index >= 0),
    first_section_index INTEGER NOT NULL CHECK (first_section_index >= 1),
    section_count       INTEGER NOT NULL CHECK (section_count >= 0),
    snapshot            TEXT NOT NULL CHECK (json_valid(snapshot)),
    garmin_ids          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(garmin_ids)),
    planned_unit_id     TEXT,
    PRIMARY KEY (activity_id, position)
) STRICT;

CREATE INDEX idx_activity_merge_parts_file ON activity_merge_parts (original_file_id);
