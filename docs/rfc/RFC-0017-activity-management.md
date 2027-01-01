# RFC-0017: Aktivitätenverwaltung

Status: Konsolidierte Regeln, Piggy 008.

## Anzeigen und bearbeiten

Titel/Datum/bekannte Distanz/Gesamtzeit mit Herkunft/Höhen/Trainingswerte anzeigen. Ohne GPS Geometriehinweis, fehlende Werte unbekannt statt null. Herkunft kennzeichnen, kein Unvollständigkeitshinweis.

Aktivität besitzt eigenen `user_id`-Verweis, automatisch aktueller fester Benutzer beim Import, keine Auswahl. Titel/optionale Beschreibung/optionaler Ort (freies Feld; ist er leer, belegt der Bearbeiten-Dialog einen Vorschlag vor, siehe „Ortsvorschlag“)/Sportklasse editierbar; Track und Distanz nur über „Höhe korrigieren“, „Track zuschneiden“ und „Aktivitäten zusammenfügen“ (siehe unten), die nichts erfinden. Start und Gesamtzeit beim Import einzugeben, wenn die Datei weder GPS-Punkte noch Zeitangaben enthält, und bei jeder Aktivität jederzeit korrigierbar (etwa falsche Geräteuhr). Messpunkte und Segmentversuche behalten die Gerätezeit, Originalwerte bleiben erhalten, Herkunft „manuell korrigiert“. Untertyp als Freitext bearbeitbar.

Sport nur eindeutige Quelle, sonst unknown; manuelle Korrektur mit Neuberechnung. Untertyp als Schlüssel aus dem Katalog der Sportklasse (Auswahl, „Neuer Untertyp …“ legt einen Katalogeintrag an); der Import setzt ihn nur über einen exakten Eintrag der Sportart-Zuordnung, sonst leer (RFC-0008). Titel beim Import aus der Datei, sonst Ersatztitel (RFC-0008). Nur Sportklasse trennt Bestenlisten.

## Import

[RFC-0008](RFC-0008-activity-import-and-processing-pipeline.md) führt Details. FIT je gewählter Session, GPX je Datei mit Abschnitten. Sessionliste alle vorausgewählt; identische FIT-Datei fehlende Sessions ergänzen, vorhandene gesperrt.

Andere vermutete Duplikate Vergleich/Kandidaten, kein Import/zusätzlich/ersetzen (alte Fassung bleibt nur in bestehenden Sicherungen). Ziel pro Vorgang nur einmal; ersetzende Aktivität behält die ID der alten. Relevante Konflikte vor Ausführung erneut prüfen, Änderungen erneut bestätigen, vorher keine Änderungen.

Vorausgewählt abwählbar Metadatenübernahme Titel/Beschreibung/Ort/Sportklasse; Untertyp ebenfalls übernehmbar. Duplikatvergleich mit Originalwerten.

Gewählte Sessions gemeinsam bis Abschluss speichern/ersetzen oder zurücknehmen. Browser bei unbestätigtem Konflikt schließen: kein Import, Upload bereinigen; bestätigte Jobs sicher abschließen/rücknehmen.

Import von Hintergrundauswertung trennen. Auswertungsfehler ohne Datei-Neuimport wiederholbar, keine Rücknahme erfolgreich gespeicherter Trainingsdaten.

## Löschen und Datenstände

Aktivität samt Messpunkten/Zuordnungen/Versuchen entfernen, PRs/Statistik neu berechnen, Segmente erhalten. Original erst nach letzter Referenz und sicherer Dateikoordination.

Historische Backups bleiben bis Retention, Restore kann Gelöschtes zurückbringen. Vollständiger Reimport nach vollständiger Entfernung; fehlende FIT-Sessions schon bei verbliebenen Geschwistern ergänzbar.

Erstellungs-/Änderungszeit und fachliche Revision führen. Tags/Bulkedit/Massenlöschung und manuelle Erfassung von Aktivitäten ohne Datei spätere Option (V2, RFC-0100)en. Original- und GPX-Download nach RFC-0019, kein Backupdownload, keine Streak.

## Höhe korrigieren

#105, Uli 02.12.2026 und 06.12.2026. Im Bearbeiten-Dialog öffnet bei Aktivitäten mit GPS-Punkten der Knopf **„Höhe korrigieren …“** einen eigenen Dialog. Das Höhenmodell ist **Copernicus GLO-30** (30 m); es läuft nur auf Anforderung, nie beim Import.

1. **Vorschau** (`POST /activities/{id}/elevation-correction/preview`): Grundlage sind immer die gespeicherten Messpunkte, nie eine frühere Korrektur. Die Modellhöhe wird bilinear zwischen den Pixelmitten gelesen und entlang der Strecke über `[elevation_model] smoothing_m` gemittelt (Vorgabe 300 m), weil Copernicus die Oberfläche misst (Wald, Gebäude, Brücken). Gemessen an 687 Aktivitäten mit Barometer-Aufstieg aus Ulis Bestand (06.12.2026, `backend/examples/dem_measure.rs`, Hysterese 3 m): mit 300 m liegt Copernicus im Mittel +0,7 % neben dem Gerätewert (Median +1,3 %, mittlere Abweichung 8,8 %; Rad +1,7 %, Laufen −3,7 %, Ski −4,7 %), mit 100 m +30 %, mit 500 m −12 %. Haben weniger als 90 % der Punkte mit Position eine Modellhöhe, wird nicht korrigiert (`elevation_model_not_covering`).
2. **Methoden**, jede mit dem Aufstieg, der herauskäme; die Wahl trifft der Benutzer (Uli 06.12.2026), weil Dateien nicht verlässlich sagen, ob ein Barometer misst:
   - `dem`: Modellhöhe ersetzt die Höhe (keine Höhe aufgezeichnet, oder GPS-Höhe von Handy und Uhr ohne Barometer). Punkte ohne Position verlieren ihre Höhe.
   - `offset` (nur mit aufgezeichneter Höhe): Barometerverlauf bleibt, verschoben um den Median der Differenz Modell − Aufzeichnung auf den ersten 1000 m (zu wenige Punkte: ganze Strecke). Der Aufstieg ändert sich nicht.
3. Überschreibt die Korrektur eine aufgezeichnete Höhe, steht vor dem Übernehmen eine **Warnung**.
4. **Übernehmen** (`PUT …/elevation-correction`) schreibt `track_sections.corrected_data` und `elevation_corrections` (RFC-0001), trägt den Hysteresewert in den veröffentlichten Berechnungsstand ein und erhöht die Revision. Profil, Aufstieg, Statistik, Rekorde, GPX-Export und neue Strecken aus der Aktivität nutzen die korrigierte Höhe; das Matching braucht nur Positionen. Die Detailseite zeigt „Höhe korrigiert“ mit dem Gerätewert daneben.
5. **„Original wiederherstellen“** (`DELETE …/elevation-correction`) verwirft die Korrektur. Originaldatei und `data` bleiben in jedem Fall unverändert; ein Ersetzen der Aktivität beim Import verwirft die Korrektur ebenfalls.

**Kacheln:** 1° × 1°, gut 40 MB, im Ordner `dem` des Datenbankordners. Fehlen sie, lädt der Server sie von `[elevation_model] url` (Vorgabe öffentlicher AWS-Bucket, kein Schlüssel), wenn unter Einstellungen → Orte und Höhe erlaubt (`elevation_settings.download_enabled`, Vorgabe an) – wie der OpenStreetMap-Abruf des Ortsvorschlags (Uli 06.12.2026). Der Abruf verrät nur ein Gebiet von etwa 70 × 110 km, keinen Punkt des Tracks; Online-Höhendienste, die den Track bekämen, gibt es nicht. Ohne Erlaubnis gelten nur Kacheln, die jemand selbst in den Ordner legt; der Dialog nennt die fehlenden Namen (`elevation_tiles_missing`). Für Meer gibt es keine Kachel, dann bleibt eine Markierung `<Name>.none`. Quellenangabe im Dialog und im README: „© DLR e.V. 2010–2014 und © Airbus Defence and Space GmbH 2014–2018, bereitgestellt im Rahmen von COPERNICUS durch die Europäische Union und die ESA“.

## Track zuschneiden

#106, Uli 02.12.2026 und 06.12.2026. Manipulation lässt sich lokal nicht verhindern (eine GPX-Datei lässt sich außerhalb bearbeiten und neu importieren), aber TrackCraft bietet nichts an, was Leistung erfindet, und macht Änderungen sichtbar. Im Bearbeiten-Dialog öffnet bei Aktivitäten mit GPS-Punkten der Knopf **„Track zuschneiden …“** einen eigenen Dialog mit Karte und Höhenprofil wie beim Segment-Erstellen.

1. **Nur Punkte wegnehmen**, nie verschieben oder hinzufügen. Zwei Arten:
   - **Start/Ende abschneiden** (z. B. die Fahrt im Auto vergessen): Bereich wählen, der bleibt; alles davor und danach im Abschnitt fällt weg.
   - **Abschnitt ausschneiden** (Pause, Autofahrt mittendrin, GPS-Ausreißer): Bereich wählen, der wegfällt. Er wird eine **Lücke**, keine Verbindungslinie: der Abschnitt zerfällt in zwei, die **Zeitstempel bleiben**, es wird keine Zeit zusammengeschoben. Ausreißer werden ausgeschnitten, nicht verschoben.
2. Die Schnitte sammeln sich in einer Liste (einzeln entfernbar) und gelten erst mit „Speichern“ (`PUT /activities/{id}/track-edit` mit allen Schnitten, Indizes der gespeicherten Punkte aus `GET …/track?original=true`). Es muss mindestens ein Punkt bleiben.
3. **Kennzahlen danach**, jeweils aus den Werten vor dem ersten Schnitt neu gerechnet (Uli 06.12.2026):
   - Start: erster verbliebener Punkt, wenn der Anfang abgeschnitten ist, sonst unverändert.
   - Gesamtzeit: bisherige Gesamtzeit minus der Zeit der Schnitte; die Zeit einer Lücke zählt nicht (vom letzten Punkt davor bis zum ersten danach).
   - Bewegungszeit: aus den verbliebenen Punkten (RFC-0009).
   - Distanz: GPS-Distanz der verbliebenen Punkte (die Dateidistanz, etwa vom Geschwindigkeitssensor, lässt sich nicht zerschneiden); ohne GPS bleibt sie.
   - Herzfrequenz: Mittel der verbliebenen Punkte; ohne Werte bleibt der bisherige.
   - Aufstieg: Hysterese über die verbliebenen Punkte (mit korrigierter Höhe, falls vorhanden); der Dateiwert gilt nicht mehr.
   - Abschnitte und Punkte der Aktivität zählen die verbliebenen; Belastung und Segmentversuche werden neu berechnet. Ein Versuch über eine Lücke kommt nicht zustande (RFC-0016 A1), ein herausgeschnittener Umweg ergibt also keine Abkürzung.
4. **Sichtbar:** Die Detailseite zeigt das Abzeichen „Bearbeitet“ mit Datum; Aktivitätenliste, Dashboard, Versuche und Bestenlisten zeigen ein **Scherensymbol** mit dem Hinweis „Track bearbeitet“. Bestzeiten daraus zählen normal.
5. **„Original wiederherstellen“** (`DELETE …/track-edit`, oder alle Schnitte entfernen und speichern) setzt Start, Gesamtzeit, Distanz und Herzfrequenz auf die Werte vor dem ersten Schnitt zurück. Originaldatei und Messpunkte bleiben in jedem Fall unverändert (`track_edits`, RFC-0001); ein Ersetzen der Aktivität beim Import verwirft die Schnitte. Eine Korrektur von Start oder Gesamtzeit von Hand nach dem Schneiden geht beim Wiederherstellen verloren.

**Fahrzeugfahrt finden (#165):** Das Diagramm im Dialog zeigt wahlweise **Höhe oder Geschwindigkeit** (aus GPS-Distanz und Zeit über ±5 s, in km/h bzw. mph, auch beim Laufen keine Pace; Achse ab 0). Der Umschalter erscheint nur, wenn die Aufzeichnung Zeiten hat; die Wahl wird je Browser gemerkt, Vorgabe Höhe. Bei offenem Fahrzeugvermerk (`flagged`, RFC-0008 Abschnitt 5.1) beginnt der Dialog immer mit der Geschwindigkeit, ohne die gemerkte Wahl zu ändern. Dann ist auch der erkannte Abschnitt in Diagramm und Karte gelb hinterlegt, und **„Erkannten Abschnitt auswählen“** schaltet auf „Abschnitt ausschneiden“ und setzt die Auswahl darauf. Sie reicht vom letzten Punkt vor dem Fund bis zum ersten danach, weil der Outlier-Filter die Punkte der Fahrt schon entfernt haben kann. Geschnitten wird erst wie sonst mit „Ausschneiden“ und „Speichern“; die Grenzen lassen sich vorher nachziehen, denn der Fund umfasst nur den Teil über der Grenze. Nach dem Speichern prüft der Server den Vermerk von selbst neu (RFC-0008), ein Quittieren von Hand ist nicht nötig. Beim Erstellen von Segmenten und Strecken bleibt es beim Höhenprofil.

Der Ortsvorschlag (unten) nimmt weiter den ersten gespeicherten Punkt.

## Aktivitäten zusammenfügen

#132, Uli 09.12.2026 und 17.12.2026, Gegenstück zum Zuschneiden: Wer unterwegs versehentlich Stopp drückt und neu startet, hat eine Fahrt in zwei Aktivitäten. Im Bearbeiten-Dialog öffnet **„Zusammenfügen …“** einen eigenen Dialog mit dem direkten Vorgänger und Nachfolger (`GET /activities/{id}/merge-candidates`). Keine Mehrfachauswahl in der Liste.

1. **Kandidat** ist nur die zeitlich direkt vorige bzw. nächste Aktivität überhaupt, wenn sie dieselbe Sportklasse hat, **sich nicht überschneidet** und die Pause (letzter Punkt der früheren bis erster der späteren) höchstens 6 Stunden dauert. Überschneiden sich zwei Aufzeichnungen (zwei Geräte zeichnen dieselbe Fahrt auf), ist das eine Dublette und kein Fall fürs Zusammenfügen. Ist einer der beiden Teile zugeschnitten oder höhenkorrigiert, zeigt der Dialog den Grund und fügt erst nach „Original wiederherstellen“ zusammen; danach geht beides für die ganze Fahrt.
2. **Schrittweise beliebig viele Teile** (Uli 17.12.): `POST /activities/{id}/merge` hängt die spätere an die frühere Aktivität an, auch eine schon zusammengefügte; ihre Teile wandern mit. Die frühere bleibt mit ID, **Titel, Beschreibung, Untertyp** und Start (vom ersten Teil, Uli 17.12.; danach normal änderbar), die spätere verschwindet aus Liste und Auswertungen. Vom späteren Teil aus führt der Dialog zur zusammengefügten Aktivität.
3. **Nichts erfunden:** Originaldateien und Messpunkte bleiben unverändert, die Abschnitte der späteren Aktivität folgen hinter den vorhandenen (`activity_merges`, RFC-0001). Kennzahlen:
   - Gesamtzeit, Distanz, Aufstieg aus der Datei (nur wenn jeder Teil einen hat, sonst Hysterese) und Ausreißer: Summe der Teile. Die **Pause dazwischen zählt nicht**, wie eine Lücke beim Ausschneiden.
   - Bewegungszeit: neu nach RFC-0009 über die Punkte aller Teile; beim Trennen gelten wieder die Werte der Teile.
   - Herzfrequenz: nach Gesamtzeit gewichtetes Mittel der Teile.
   - Herkunft „Datei“ nur, wenn jeder Teil den Wert aus der Datei hat, sonst „aus den Punkten“.
   - Hysterese, Belastung, Leistung, Segment- und Streckenversuche rechnen neu. Für die Segmentauswertung gilt die Stoppstelle wie ein Timer-Stopp in einer Datei (RFC-0008: Pausen teilen nicht), ein Segment über die Stoppstelle hinweg wird also erst jetzt gefunden; die Pause zählt in seiner Zeit mit wie jede Pause (RFC-0009). Eine ausgeschnittene Stelle an der Stoppstelle bleibt eine Lücke.
4. **Verweise:** Garmin-Einträge der späteren zeigen auf die zusammengefügte Aktivität (beide bleiben „importiert“), ihre geplante Einheit ebenfalls, wenn die frühere keine hat. Dieselbe Datei noch einmal importiert gilt als vorhanden (`locked_existing` mit der zusammengefügten Aktivität); eine zusammengefügte Aktivität ist kein Dublettenkandidat zum Ersetzen.
5. **Sichtbar:** Abzeichen „Zusammengefügt aus n Teilen“ im Detail, Zusammenführen-Symbol in Liste, Dashboard und Vergleich. Versuche daraus zählen normal und ohne eigene Markierung, weil keine Punkte fehlen.
6. **Original-Download** (RFC-0019): ein ZIP mit den Originalen aller Teile (Uli 17.12.); GPX gibt es weiterhin für die ganze Fahrt.
7. **„Wieder trennen“** (`DELETE /activities/{id}/merge`) legt alle Teile auf einmal mit ihrer alten ID und ihren Werten wieder an und gibt ihnen Abschnitte, Garmin-Einträge und geplante Einheit zurück; die erste bekommt ihre Werte von vor dem ersten Zusammenfügen. Schnitte und Höhenkorrektur der zusammengefügten Fahrt entfallen dabei, weil sie zu Punkten mehrerer Teile gehören. Löschen einer zusammengefügten Aktivität löscht alle Teile samt ihrer Originale, soweit nichts anderes darauf zeigt.

## Titel vorschlagen

#190, Uli 28.12.2026; neu gefasst in #196, Uli 01.01.2027. Nach dem Import bekommt eine Aktivität ihren Titel meist im Bearbeiten-Dialog. Bei Aktivitäten mit GPS-Punkten sitzt rechts im Titelfeld ein Symbol (Stift mit Sternen, **„Titel vorschlagen“**). Gesucht wird erst nach dem Klick, gespeichert erst mit „Speichern“.

1. **Erkannte Strecke:** Hat die Aktivität einen gültigen Versuch auf einer Strecke, kommt deren Name ins Feld, bei mehreren der Name der längsten (wie „Name beim Import“, RFC-0016).
2. **Ähnliche Aktivitäten:** Sonst zählen die Titel der Kandidaten aus `GET /activities/{id}/compare-candidates` (RFC-0006 „Zwei Aktivitäten vergleichen“) ab 90 % Überdeckung in beide Richtungen (#201, zuvor 75 %). Jeder Titel steht einmal da, höchstens fünf: beste Überdeckung in ganzen Prozent zuerst, dann der häufigste, dann der neueste. Ersatztitel des Imports (RFC-0008 Abschnitt 6) werden nicht vorgeschlagen.
3. Ein einziger Vorschlag kommt direkt ins Feld, mehrere stehen in einem Dropdown am Titelfeld zur Auswahl, mit Überdeckung, Anzahl und Datum. Es liegt über dem Formular und verschiebt nichts (#201); Esc, Klick daneben oder Eintippen schließt es, der Dialog bleibt offen. Ohne Vorschlag steht dort ein Hinweis.

Später (ab 1.6) sollen Ortsnamen aus OpenStreetMap den Vorschlag ergänzen.

## Ortsvorschlag

#22, Uli 22.11.2026. Ist der Ort einer Aktivität mit GPS-Punkten leer, fragt der Bearbeiten-Dialog `GET /activities/{id}/location-suggestion` und belegt das Feld mit dem Vorschlag vor; ein Hinweis darunter nennt die Quelle. Wer das Feld ändert oder leert, behält seine Eingabe. Gespeichert wird erst mit „Speichern“.

1. **Eigene Daten**: Aktivitäten (Start = erster Punkt mit Position des ersten Abschnitts) und Strecken/Segmente (Startpunkt der Referenz) mit Ort, die höchstens 1,5 km vom Start der Aktivität beginnen. Es gewinnt der häufigste Ort, bei Gleichstand der nächste. Kein Netzzugriff.
2. **OpenStreetMap**: Ohne eigenen Treffer und nur, wenn unter Einstellungen → Orte erlaubt (Vorgabe an, `place_settings.osm_enabled`), fragt das Backend Nominatim (`[places] nominatim_url`, RFC-0021) per Rückwärtssuche. Gesendet wird nur die auf vier Nachkommastellen (gut 10 m) gerundete Startkoordinate; höchstens eine Anfrage pro Sekunde, Antworten bleiben bis zum Neustart zwischengespeichert. Name: Gemeinde (`village`, `town`, `city`, `municipality`) vor Ortsteil (`hamlet`, `suburb`). Fehler des Dienstes ergeben keinen Vorschlag.
