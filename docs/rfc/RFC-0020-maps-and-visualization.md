# RFC-0020: Karten und Visualisierung

Status: Konsolidierte V1-Regeln, 2026-10-29 (Piggy 006).

Leaflet ist die einzige Kartenbibliothek (Diagramme: Recharts, ADR-0004). Standardkarte ist die OSM-Standardkarte (`tile.openstreetmap.org`), Nutzung gemäß OSM-Nutzungsrichtlinie, Attribution „© OpenStreetMap-Mitwirkende“ Pflicht. Keine parallele MapLibre-Festlegung.

V1 nur eine externe Standard-Hintergrundkarte. Tile-URL und Attribution in TOML, Initialwert OSM-Standard. Satellit/Topo und lokale/offline Tiles nur spätere Optionen. Die Heatmap kommt mit der Seite Karte in 1.6 (unten).

## Datenschutz und Verfügbarkeit

Internet erforderlich; IP und Kartenausschnitte beim Anbieter können betrachtete Orte verraten. Kein Upload kompletter Trainingsdateien/Tracks dafür. Ohne Internet oder bei Störung/Sperrung keine Hintergrundkarte: Track auf neutralem Hintergrund mit Hinweis, Segmenterstellung gesperrt; sonstige lokale Kernfunktionen bei erreichbarer NAS nicht blockieren.

PWA keine dauerhafte Offline-Trainingskopie. Ein Kartendienst ist kein Ersatz für die Verbindung zum TrackCraft-Rechner.

## Darstellung

Aktivitätsroute, Start/Ziel und bekannte Distanz, Segmentroute/Start/Ziel und Versuche, Höhenprofil aus geeigneten Daten. GPX-Tracks/Tracksegmente als getrennte Abschnitte ohne künstliche Verbindungslinien. Ohne GPS Hinweis statt erfundener Route.

Visualisierung fehlender/ungültiger Punkte und detaillierter Höhen-/Abstandskennzahlen benötigt noch den finalen Geo-/Datenvertrag.

## Seite Karte (#113)

Eigene Seite **Karte** (`/karte`), in der Kopfzeile nach „Strecken“. Sie zeigt alles auf einer großen Karte, gefiltert wie in der Statistik.

- **Inhalt**: Aktivitäten, Segmente oder Strecken. Aktivitäten filtern nach Sportklasse und Untertyp, Saison, Jahr oder Datum von–bis; Segmente und Strecken nach Sportklasse. Anfangs das laufende Jahr.
- **Darstellung**: **Übersicht** (Aktivitäten in Kreisen zusammengefasst, unten; Segmente und Strecken als einzelne Linien in der Farbe der Sportklasse) oder **Heatmap**. Die Heatmap gibt es nur für Aktivitäten. Sie zählt je Stelle, wie viele Aktivitäten dort waren: mehrere Runden derselben Aktivität zählen einmal.
- **Farben der Heatmap** (Uli, 02.01.2027, vorläufig): ein blauer Verlauf, im hellen Design von hellblau bis dunkelblau (je öfter, desto dunkler), im dunklen von dunkelblau bis fast weiß (je öfter, desto heller). Abgestuft wird logarithmisch, damit seltene Wege neben der Hausstrecke Unterschiede zeigen. Der meistgefahrene Weg im Kartenausschnitt bekommt die kräftigste Farbe; eine Legende nennt die Zahlen dazu. Ein weicher Rand lässt Linien ineinander übergehen.
- **Kleine Regionen der Heatmap** (Uli, 02.01.2027): Ist von einer einzeln liegenden Region nur noch ein Punkt übrig (höchstens 16 Pixel), zeichnet die Heatmap ihn mindestens 12 Pixel groß und in der oberen Hälfte des Farbverlaufs, damit er neben viel befahrenen Gegenden nicht untergeht. Häufiger bleibt dabei kräftiger. Bis 48 Pixel lässt die Anhebung nach. Die Farbe solcher Regionen ist also kräftiger, als es die Legende für ihre Anzahl angibt.
- **Liste** rechts, auf dem Handy unter der Karte: nur was im Kartenausschnitt liegt, neueste zuerst. Verschieben und Zoomen aktualisiert sie. Überfahren hebt die Linie hervor, ein Klick wählt den Eintrag aus (mit Strg mehrere), der Pfeil rechts öffnet ihn.
- **Auswahl** (Uli, 02.01.2027; vorher wählte die Karte nichts aus): gilt für Karte und Liste zugleich. Gewählte Linien haben auf der Karte eine eigene Farbe mit Rand, die übrigen treten zurück. Ein Klick auf eine Linie der Karte wählt alle Linien an dieser Stelle, mit Spielraum von 6 Pixeln für die Maus und 14 für den Finger; sie stehen dann in der Liste oben. Über einer Linie wird der Mauszeiger zum Finger. Ein Klick daneben hebt die Auswahl auf. Doppelklick oder Doppeltippen auf Linien oder auf einen Eintrag zoomt auf die Auswahl, ebenso „Zoomen“ über der Liste; neben den Linien zoomt der Doppelklick wie üblich hinein. Die Auswahl steht nicht in der Adresse.
- **Unklarer Klick in der Heatmap** (Uli, 02.01.2027): Er zoomt hinein, statt auszuwählen: auf alles, was dort getroffen ist, sonst um zwei Stufen. Klar ist ein Klick, wenn alle getroffenen Aktivitäten dieselbe Strecke sind (wie in der Übersicht) oder an dieser Stelle auf derselben Straße laufen (höchstens 60 m auseinander) und nicht nur als Punkt zu sehen sind (unter 40 Pixeln). Ab Zoom 14 wählt jeder Klick aus. Ist eine einzelne Strecke nur als Punkt zu sehen, wählt der Klick sie aus und zoomt auf sie.
- **URL**: Inhalt, Darstellung und Filter stehen in der Adresse, nicht der Kartenausschnitt (er verrät Orte, etwa im Browserverlauf). Beim Öffnen passt die Karte alles Gefilterte ein; ein geänderter Filter behält den Ausschnitt, „Alles zeigen“ passt neu ein. Den letzten Ausschnitt merkt sich die Seite nur im Arbeitsspeicher, damit die Karte nach „Zurück“ aus einer Aktivität wie vorher steht, ebenso die Auswahl.
- **Hintergrundkarte** bei der Heatmap entsättigt, im dunklen Design umgekehrt (dunkel); sonst wie bei den übrigen Karten.
- **Vollbild** wie bei den übrigen Karten (#89).
- Aktivitäten ohne GPS erscheinen nicht; die Seite nennt ihre Zahl. Aktivitäten mit Fahrzeugvermerk `flagged` fehlen wie in der Statistik.

**Übersicht** (Uli, 02.01.2027: weniger einzelne Strecken, klar getrennt von der Heatmap)
- **Kreis**: fasst Aktivitäten zusammen, deren Mitte (Mitte des umschließenden Rechtecks) nah beieinander liegt, höchstens 84 Pixel. Innen steht die Anzahl der Aktivitäten, der Ring zeigt die Anteile der Sportklassen in ihren Farben. Kreise überdecken sich nicht und ändern sich nur beim Zoomen, nicht beim Verschieben.
- **Klick** (oder Eingabetaste) zoomt auf alles, was der Kreis zählt, mindestens eine Stufe. Auch wenige weit entfernte Aktivitäten bleiben im Ausschnitt (Uli, 02.01.2027). Weiter hinein geht es nur, solange alle zusammen in einem einzigen Kreis blieben. Höchstens fünf Strecken, die sich auch eingepasst nicht trennen, wählt der Klick aus; ihre Linien erscheinen dann in der Auswahlfarbe.
- **Kreise oder Linien**: immer nur eines von beiden für den ganzen Ausschnitt (Uli, 02.01.2027); nur ausgewählte und überfahrene Aktivitäten erscheinen auch neben Kreisen als Linie. Linien gibt es bei höchstens 20 verschiedenen Strecken im Ausschnitt, wenn mindestens drei Viertel davon 40 Pixel groß sind, und immer ab Zoom 14. Sie erscheinen auch dort, wo weniger als ein Viertel der sichtbaren Strecken seine Mitte hat: Kreise sagten dann nichts über den Ausschnitt aus. Die Zahl 20 stammt aus einem Vergleich mit 10, 20 und 27 Touren auf Mallorca. Gezählt werden Strecken, nicht Aktivitäten: Eine hundertmal gelaufene Hausrunde ist eine Linie.
- **Farbe der Linien** (auch bei Segmenten und Strecken): deckend in der Farbe der Sportklasse mit schmalem dunkelblauem Rand, damit sie sich von Flüssen abheben (Uli, 02.01.2027).
- **Gleiche Strecke**: Mindestens 90 % beider Linien liegen höchstens 60 m nebeneinander, gleich in welcher Richtung, mit wie vielen Runden und in welcher Sportart. Die Übersicht zeichnet sie einmal, in der Farbe der häufigsten Sportklasse; „25×“ daran nennt die Anzahl, aber nur, wo keine andere Linie danebenliegt. Im Kreis zählt jede Aktivität einzeln. Das gilt nur für diese Ansicht, nicht für Segmente und Strecken (RFC-0016).
- **Auswahl**: Ein Klick auf eine Linie wählt alle Aktivitäten dieser Strecke. Ausgewählte und überfahrene Aktivitäten in einem Kreis erscheinen als Linie, und der Kreis bekommt einen Rand in der Auswahlfarbe.

**Daten**: Das Backend liefert je Aktivität, Segment und Strecke vereinfachte Linien (`/map/activities`, `/map/segments`; Douglas-Peucker, höchstens 10 m Abweichung), getrennt je Abschnitt, ohne Zeit und Messwerte. Sie entstehen beim ersten Aufruf und bleiben im Speicher, bis sich die Messpunkte einer Aktivität ändern (Import, Zuschneiden, Zusammenfügen); eine eigene Tabelle ist nicht nötig: Mit 3024 Aktivitäten und 8,6 Mio. Messpunkten dauerte der erste Aufruf 1,0 s, jeder weitere 0,09 s, die Antwort hatte 3,3 MB (27.12.2026). Linien sind Koordinaten: Zugänge (RFC-0011) bekommen sie nie.

**Zeichnen**: im Browser auf ein Canvas, ohne Kacheln aus dem Backend und ohne zusätzliche Bibliothek. Je Zoomstufe entfallen Punkte, die weniger als 3 Pixel auseinanderliegen; gezeichnet wird nach dem Verschieben, nicht währenddessen. Die Heatmap zählt je Bildpunkt selbst, statt halbdurchsichtige Linien zu addieren: Das Canvas rundet halb bedeckte Pixel und zählte einzelne Aktivitäten stellenweise doppelt.

Messung vom 27.12.2026 (fertige Seite, 3000 Linien aus Demo-Touren im selben Gebiet, Chromium ohne Grafikkarte, 1440 × 960), je Verschieben oder Zoomen: höchstens 0,41 s für Linien und 0,26 s für die Heatmap; auf ein Viertel gedrosselt (Handy) 2,4 s und 1,5 s. Wird es auf echten Geräten zu langsam, zeichnet die Seite in Teilen.

## Höhenprofil-Fenster (#128)

Eigenes großes Fenster, auch im Vollbild, in der Oberfläche „3D-Ansicht“ (Uli, 02.01.2027, auch wenn nicht alles darin 3D ist). Es öffnet über einen Knopf unter den Kennzahlen einer Aktivität und am Höhenprofil von Segmenten und Strecken, vorerst nicht im Vergleich zweier Aktivitäten. Ohne Höhen gibt es den Knopf nicht. Der Verlauf (`ActivityChart`) bleibt, wie er ist.

**Ansichten**: „Anzeigen“ blendet **Profil** und **Karte** unabhängig voneinander ein und aus, mindestens eine bleibt an (Uli, 02.01.2027). Vorgabe ist nur das Profil, der Browser merkt sich die letzte Wahl. Sind beide an, steht die Karte oben und darunter ein flacheres Profil ohne Namen, mit Kilometern, Höhen und Prozentwerten. Zeigen oder Antippen wählt eine Stelle, die beide Ansichten in der Auswahlfarbe markieren. Ohne Positionen gibt es nur das Profil.
- **Ganze Strecke**: Silhouette mit Kilometerleiste. Orte und Pässe stehen senkrecht mit Höhe darüber, an jedem Gipfel eine senkrechte Linie bis zur Leiste mit dem Kilometer (Uli, 28.12.2026), Anstiege mit Kategorie tragen ein Zeichen, dazu Länge und Ø Steigung.
- **Einzelner Anstieg** (Auswahl aus der Liste darunter) **und ganzes Segment**: dieselbe Zeichnung, ein schräg gestellter, flacher Block ohne Mittellinie (Uli, 02.01.2027). Die Straße obenauf trägt die Farbe der Steigung, die Prozentwerte je Kilometer stehen auf der Front, unter 3,5 km je 500 m, bei wenig Platz je 2, 5 oder 10 km. Ein Segment bekommt eine Kategorie ab Ø 3 %. Aktivitäten und Strecken öffnen mit der Silhouette.
- **Karte**: Strecke auf Relief, flacher Karte oder Raster, dreh- und kippbar, siehe „Karte und Relief“. Fährt die Aktivität dieselbe Straße mehrmals, zeigt die ganze Strecke dort nur die erste Durchfahrt; ein ausgewählter Anstieg oder ein Segment erscheint immer ganz und in seiner Richtung.
- **Bedienung der Karte** (Uli, 02.01.2027): Gedreht wird um einen festen Punkt in der Bildmitte, anfangs die Mitte der Strecke; beim Drehen erscheint er als Fadenkreuz. Der Maßstab bleibt dabei gleich. Die angefasste Stelle folgt dem Zeiger, vorn wie hinten. Rechte Maustaste, Umschalttaste oder zwei Finger verschieben, und damit wandert der Drehpunkt auf der Strecke. Mausrad und Spreizen vergrößern zur Stelle unter dem Zeiger. Doppelklick, Taste 0 oder „Ansicht zurücksetzen“ stellen den Anfang her. Die Namen stehen an Linien deutlich über der Strecke und weichen einander nach oben aus.

**Karte und Relief** (Uli, 02.01.2027)
- **Einstellungen** unten links in der Karte, wie die Ebenen einer Landkarte; Antippen daneben oder Escape schließt sie. **Gelände**: Ohne, Flach oder Relief. **Strecke**: Flach oder 3D, nur ohne Gelände und auf flacher Karte, denn auf dem Relief liegt sie immer auf dem Boden. **Überhöhung**: 1- bis 8-fach bei Relief und 3D, Vorgabe 1,5 für Anstieg und Segment, 3 für die ganze Strecke. Gelände und Strecke merkt sich der Browser.
- **Relief**: Die Karte liegt als Haut auf dem Gelände, die Schnittkanten des Blocks sind im Blau des Profils, die Straße trägt die Farben der Steigung. Was hinter einem Berg liegt, ist ganz verdeckt und scheint nicht durch; Linien der Namen beginnen dort erst über dem Berg, die ausgewählte Stelle erscheint als gestrichelter Ring.
- **Flache Karte**: mit flacher Strecke die gewohnte Landkarte von oben, Norden oben, trotzdem drehbar. Mit 3D steht die Strecke als blauer Körper darauf, obenauf die Straße, genau so breit wie der Körper (Uli, 28.12.2026).
- **Ohne Gelände**: Raster statt Karte, es wird nichts geladen.
- **Kartenbild**: ruhig, in TrackCraft-Farben für hell und dunkel, mit Schummerung, gezeichnet aus den Vektorkacheln von OpenFreeMap (wie „Orte und Pässe“). Keine OpenStreetMap-Bildkacheln: deren Schrift stünde beim Drehen kopf. Der Zoom richtet sich nach der Größe der Strecke, höchstens 64 Kacheln für den Ausschnitt und 36 für die Umgebung der flachen Karte.
- **Höhen** aus dem Höhenmodell Copernicus GLO-30, denselben Kacheln wie „Höhe korrigieren“ (RFC-0017). Fehlende Kacheln (gut 40 MB je 1° × 1°) lädt nur das Relief, die flache Karte schummert mit dem, was schon da ist. Höchstens sechs Kacheln je Ausschnitt, sonst bleibt die Karte flach.
- **Abruf** nur, wenn die Karte mit Gelände eingeschaltet ist, über den eigenen Server: `GET /map/relief` (Höhenraster) und `GET /map/tiles/{z}/{x}/{y}` (Vektorkachel, liegt danach in `database/map-tiles`; die Sicherung lässt den Ordner aus). Es gelten die Einstellungen unter Orte und Höhe: „Fehlende Kacheln von Copernicus laden“ und „Karte und Namen für die 3D-Ansicht laden“. Fehlt etwas, sagt die Karte es und zeigt den Rest.
- **Technik**: WebGL 2 ohne Bibliothek; die Grafikkarte entscheidet, was verdeckt ist. Kann der Browser das nicht, steht dort ein Hinweis, das Profil bleibt.
- **Quellenangabe** im Fenster: die der Vektorkacheln und die von Copernicus (Wortlaut in RFC-0017).
- Verworfen: eine gerade gezogene Karte als Streifen im Profil (Uli, 02.01.2027).

**Gestaltung**: eigene Farben und Zeichen im TrackCraft-Design, hell und dunkel. Der Aufbau folgt dem, was bei Etappenprofilen üblich ist; Logos, Schriften und Originalgrafiken von Rennveranstaltern kommen nicht ins Repository. Körper und Block sind in allen Ansichten im TrackCraft-Blau, die Kilometerleiste dunkelblau; die Steigung färbt nur die Straße, in Blautönen von hell (flach) bis dunkel (steil) (Uli, 28.12.2026).

**Glättung**: fest, gleitendes Mittel über 100 m Strecke, kein Regler. Geprüft am 02.01.2027 an drei Touren: 100 m ändern Gipfelhöhen um höchstens 2 m; 500 m, das Ende des früheren Reglers, kappen Gipfel um 8 bis 10 m und machen steile Rampen zu flach. Einzelne Ausreißer in der Aufzeichnung behebt auch starke Glättung nicht, dafür gibt es die Höhenkorrektur. Start und Ziel behalten ihre Höhe, gespeicherte Höhen und die Liste der Anstiege bleiben unberührt.

**Steigung**: Klassen bis 3 %, 3–5 %, 5–7 %, 7–9 %, 9–12 %, über 12 %. Die Straße ist in allen Ansichten je 100 m gefärbt, auf langen Strecken so fein, wie es auf 8 Bildpunkte passt (Uli, 02.01.2027: je Kilometer war zu grob). Ab 3 % Gefälle ist sie grau, flacheres zählt zur ersten Klasse. Der Rand der Straße ist in hell und dunkel dunkelblau, nicht weiß. Die Farbe steht nie allein, der Wert erscheint beim Zeigen und je Kilometer.

**Anstiege**: Regel der Segment-Vorschläge (RFC-0016: ab 1 km, 50 Höhenmeter, Ø 3 %, bis 10 m Gegengefälle), danach wird die flache Zufahrt abgeschnitten: Start und Ziel liegen dort, wo Höhe minus 2 % der Distanz am kleinsten bzw. größten ist. Die Segment-Vorschläge selbst ändern sich nicht. Angezeigt werden Länge, Höhenmeter, Ø Steigung und die steilsten 100 m.

**Kategorie**: Länge in Metern mal Ø Steigung in Prozent, ab 8.000 Kategorie 4, ab 16.000 Kategorie 3, ab 32.000 Kategorie 2, ab 64.000 Kategorie 1, ab 80.000 HC. Eine eigene Berechnung, keine offizielle Einstufung. Sie steht nur in diesem Fenster und ist nicht die Kategorie eines Segments (RFC-0016).

**Orte und Pässe** (Uli, 28.12.2026: mit Namen, abschaltbar wie der Kachelabruf von Copernicus)
- **Quelle**: Vektorkacheln von OpenFreeMap mit OpenStreetMap-Daten (Ebenen `place`, `mountain_peak` und aus `poi` die Aussichtspunkte, Zoom 14). Der öffentliche Overpass-Dienst scheidet aus, weil sein Betreiber von der Nutzung durch Apps abrät; Nominatim kennt an einer Koordinate den Ort, aber keine Pässe entlang der Strecke. Adresse in der TOML: `[places] tiles_url`, Vorgabe `https://tiles.openfreemap.org/planet`.
- **Einstellung** unter Einstellungen → Orte und Höhe: „Karte und Namen für die 3D-Ansicht laden“, Vorgabe an. Aus heißt kein Abruf; schon geladene Kacheln gelten weiter.
- **Abruf** nur auf Anforderung: erst wenn „Orte und Pässe“ im Fenster eingeschaltet ist, nie beim Import. Vorgabe an, die Wahl merkt sich der Browser. Der Server lädt die berührten Kacheln und an Start und Ziel die ringsum, weil der Ort oft erst dort steht, höchstens vier gleichzeitig und mit eigenem User-Agent, und bewahrt daraus nur Name, Art, Lage und bei Bergen die Höhe in `database/place-names` auf; die Sicherung lässt den Ordner aus. Endpunkte: `GET /activities/{id}/places`, `GET /segments/{id}/places`. Höchstens 1.500 neue Kacheln je Abruf.
- **Preisgegeben** werden diese Kacheln (je etwa 1,5 bis 2 km Kantenlänge), also der grobe Verlauf, aber keine Punkte, Zeiten oder Messwerte.
- **Unterwegs**: Pässe bis 150 m, Gipfel bis 100 m, Orte bis 500 m, Weiler bis 300 m und Aussichtspunkte bis 60 m neben der Strecke. Ein Pass zählt nur, wenn es binnen 1 km auf einer Seite mehr als 15 m hinab und nicht beidseits hinauf geht, ein Gipfel nur, wenn die Strecke höchstens 60 m unter ihm bleibt. Weiler und Aussichtspunkte stehen mindestens ein Vierzehntel der Strecke auseinander. Bei Platzmangel gehen Anstiege vor Pässen und Pässe vor Orten.
- **Start und Ziel**: Heißt ein Segment „A - B“, benennen A und B seine Enden, außer die Karte kennt den Ort und er liegt woanders. Sonst gewinnt, was die Stelle im Verhältnis zu seiner Größe am besten trifft: Pass bis 300 m, Gipfel bis 1 km (nur wenn die Stelle oben liegt und höchstens 60 m Höhe fehlen), Dorf, Stadt und Weiler je nach Größe, dann Aussichtspunkt, zuletzt Ortsteil oder Hof.
- **Anstiege**: Der Gipfel heißt nach dem Pass oder Gipfel höchstens 600 m davor oder dahinter, sonst nach einem Berg daneben, sonst nach dem passenden eigenen Segment, erst dann nach Ort oder Aussichtspunkt. Ohne Treffer bleibt „Gipfel“. Eigene Namen eintragen geht vorerst nicht (Uli, 28.12.2026). Die Höhe kommt aus der Aktivität, nicht aus OpenStreetMap.
- **Ohne Netz oder Treffer** bleibt das Profil ohne Namen, mit kurzem Hinweis. Fehlt ein Pass in OpenStreetMap als Sattel, fehlt er auch hier.
- **Quellenangabe** im Fenster: „© OpenStreetMap-Mitwirkende, OpenFreeMap, © OpenMapTiles“.
- **Zugänge** (RFC-0011) lösen keinen Abruf aus und bekommen keine Koordinaten.

**Segmente** (Uli, 28.12.2026)
- **Namen**: Ein Segment benennt einen Anstieg, wenn beide sich zu mindestens 70 % des längeren überdecken; bei mehreren gilt die größte Überdeckung. Das folgt dem Haken „Orte und Pässe“, braucht aber weder Netz noch die Einstellung zum Kachelabruf.
- **Balken**: Haken „Segmente“, Vorgabe aus, je Browser gemerkt, nur in der Ansicht der ganzen Strecke und nicht im Profil eines Segments (Uli, 02.01.2027). Schmale Balken unter der Kilometerleiste, überdeckte untereinander; Antippen nennt Name, Länge, Ø Steigung und Lage und hebt das Stück im Profil hervor.
- **Erkennung** im Browser aus `GET /map/segments` für Aktivitäten, Segmente und Strecken gleich: Die Strecke folgt der vereinfachten Linie in ihrer Richtung mit höchstens 40 m Abstand, die Länge weicht höchstens 10 % plus 60 m ab. Mehrere Durchfahrten zählen einzeln, die Sportart spielt keine Rolle. Für Versuche und Ranglisten gilt weiter allein RFC-0016. Bei 100 Demo-Aktivitäten stimmten beide überein (28.12.2026).

Prüfung vom 28.12.2026: Für die Demo-Fahrt nach Sa Calobra (82 km) waren es 18 Kacheln mit zusammen 0,4 MB, mit allen wichtigen Pässen und Orten. Bei Stilfser Joch, Galibier und Tourmalet stand der Pass in den Daten, beim Furkapass nicht. Auf Gran Canaria fanden zwei Testrouten unter anderem Degollada de las Yeguas, Pico de las Nieves, Degollada Becerra, Ayacata, Soria und Artenara; Cruz de Tejeda steht dort als Ort, nicht als Pass.

**Auflösung**: Das Fenster lädt eine Aktivität mit bis zu 20.000 Punkten je Abschnitt, feiner als Karte und Verlauf.
