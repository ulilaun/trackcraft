# TrackCraft unter Linux betreiben

Deutsch · [English](BETRIEB.en.md)

Gilt für die Pakete `trackcraft-<version>-linux-x86_64.tar.gz` und `trackcraft-<version>-linux-aarch64.tar.gz` (RFC-0005 „Linux“, RFC-0015). TrackCraft läuft als systemd-Dienst `trackcraft` unter einem eigenen Benutzer, liefert die Oberfläche selbst aus und spricht nur HTTPS, wie unter Windows. Erprobt auf Debian 13 in einem Proxmox-Container (LXC), zuletzt am 23.11.2026 auf einem frischen Container mit Installation, Import, Update, Sicherung und Rollback.

## Voraussetzungen

- Linux x86-64 oder arm64 (aarch64) mit systemd und glibc 2.35 oder neuer (z. B. Debian 12/13, Ubuntu 22.04 und neuer), mindestens 1 GB freier Arbeitsspeicher.
- arm64, z. B. Raspberry Pi 4/5 mit 64-Bit-Raspberry-Pi-OS: Das Paket wird bei jedem Release gebaut, aber noch nicht auf echter Hardware durchgespielt. Daten besser auf einer SSD als auf der SD-Karte (SQLite schreibt laufend). 32-Bit-Systeme, Pi 3 und Zero werden nicht unterstützt.
- Feste IP-Adresse im Heimnetz und ein Name, den der Router auflöst, z. B. `<hostname>.fritz.box` bei einer FRITZ!Box (Hostname des Containers) oder `trackcraft.home.arpa` im Router-DNS.
- Port 443 ist auf dem Rechner frei.

### Proxmox-Container

Unprivilegierter Container aus der Debian-Vorlage, 2 Kerne, 2 GB RAM, Platte nach Datenmenge (Programm etwa 50 MB, dazu Originaldateien und Datenbank). Die Option `nesting` eingeschaltet lassen (Vorgabe in der Proxmox-Oberfläche): TrackCraft selbst braucht sie nicht, aber ohne sie schlagen in Debian 13 einige Systemdienste fehl (`systemctl is-system-running` meldet „degraded“). Im Router dem Container eine feste IP geben.

## 1. Herunterladen und prüfen

Paket und `SHA256SUMS.txt` aus dem [GitHub Release](https://github.com/ulilaun/trackcraft/releases) laden, direkt auf dem Rechner z. B. mit `wget` (die Version anpassen):

```bash
V=1.0.0
A=$(uname -m)   # x86_64 oder aarch64
wget https://github.com/ulilaun/trackcraft/releases/download/v$V/trackcraft-$V-linux-$A.tar.gz \
     https://github.com/ulilaun/trackcraft/releases/download/v$V/SHA256SUMS.txt
sha256sum -c --ignore-missing SHA256SUMS.txt
tar -xzf trackcraft-$V-linux-$A.tar.gz
cd trackcraft-$V-linux-$A
```

`sha256sum` muss `OK` melden. Liegt noch eine `SHA256SUMS.txt` von früher im Ordner, lädt `wget` die neue als `SHA256SUMS.txt.1`; die alte vorher löschen.

## 2. Installieren

```bash
sudo ./setup.sh
```

`setup` fragt, jeweils mit Vorschlag in eckigen Klammern (Enter übernimmt ihn):

| Frage | Vorschlag | Hinweis |
| :--- | :--- | :--- |
| Namen | `localhost, <hostname -f>` | durch Komma getrennt, z. B. `trackcraft.home.arpa, localhost` |
| Dein Name | `TrackCraft` | dein Profilname in TrackCraft (genau ein Benutzer, kein Login) |
| Sicherungsziel | `/mnt/trackcraft-sicherung` | eingehängte NAS-Freigabe oder zweite Platte, später änderbar |
| Port | `443` | |

Danach legt `setup` an:

| Was | Wo |
| :--- | :--- |
| Programm und Oberfläche | `/opt/trackcraft` |
| Konfiguration | `/etc/trackcraft/trackcraft.toml` (root, für den Dienst lesbar) |
| CA und Zertifikat | `/etc/trackcraft/ca` (nur root), `/etc/trackcraft/tls` |
| Daten, Logs, Migrationssicherung | `/var/lib/trackcraft` (Benutzer `trackcraft`) |
| Dienst | `/etc/systemd/system/trackcraft.service` |

Dann prüft es die Konfiguration, startet den Dienst und wartet, bis er antwortet. Am Ende stehen die Adressen, z. B. `https://trackcraft.home.arpa`.

Mit Angaben statt Rückfragen:

```bash
sudo ./setup.sh --names trackcraft.home.arpa,localhost --display-name Alex --backup-dir /mnt/trackcraft-sicherung
```

Der Dienst läuft als Benutzer `trackcraft` ohne Anmeldung. Er darf nur Port 443 öffnen und nur in `/var/lib/trackcraft` und im Sicherungsziel schreiben; der Rest des Systems ist für ihn schreibgeschützt.

## 3. Zertifikat und Geräte

`setup` legt eine eigene TrackCraft-CA an und stellt damit das Serverzertifikat für die eingerichteten Namen aus. Die CA darf nur diese Namen bestätigen. Auf jedem Gerät, das TrackCraft nutzt (PC, Handy, Tablet), die öffentliche Datei `/etc/trackcraft/TrackCraft-CA.crt` als vertrauenswürdige CA installieren. Vom PC aus holen:

```bash
scp root@trackcraft.home.arpa:/etc/trackcraft/TrackCraft-CA.crt .
```

- Windows: Doppelklick → Zertifikat installieren → Lokaler Computer → „Vertrauenswürdige Stammzertifizierungsstellen“.
- Android: Einstellungen → Sicherheit → Verschlüsselung und Anmeldedaten → Zertifikat installieren → CA-Zertifikat.
- iOS: Datei öffnen, Profil installieren, dann Einstellungen → Allgemein → Info → Zertifikatsvertrauenseinstellungen → TrackCraft einschalten.

Das Serverzertifikat gilt 825 Tage; `setup` erneuert es bei jedem Update, wenn es in weniger als 30 Tagen abläuft oder die Namen geändert wurden. Von Hand bzw. mit neuen Namen:

```bash
sudo /opt/trackcraft/trackcraft cert
sudo /opt/trackcraft/trackcraft cert --names trackcraft.home.arpa,localhost
```

Liegen neue Namen außerhalb der bisherigen CA, legt der Befehl eine neue CA an; dann die neue CA-Datei auf den Geräten installieren und die alte entfernen.

## Sicherungsziel

TrackCraft sichert täglich ab einer Uhrzeit (Vorgabe `[backup] daily_time`, sonst 03:00; auf der Seite **Daten** änderbar) ins Sicherungsziel, aber nur, wenn sich seit der letzten Sicherung etwas geändert hat und das Ziel erreichbar ist. Läuft der Rechner um diese Zeit nicht, holt TrackCraft den Versuch nach dem Start einmal nach. Die Seite **Daten** zeigt Status, Fehler und die vorhandenen Stände und hat den Knopf „Jetzt sichern“.

Je Stand entsteht im Ziel ein Ordner `trackcraft-<datum>-<uhrzeit>-s<schema>-c<zähler>` mit `trackcraft.db`, den Originaldateien (`originals`), einer Kopie der Konfiguration und `manifest.json` mit Größe und SHA-256 jeder Datei. TrackCraft prüft jeden Stand nach dem Kopieren im Ziel; die letzten fünf bleiben (auf der Seite Daten zwischen 1 und 30 einstellbar), ältere entfernt es erst nach einem neuen Erfolg. Sicherungen sind unverschlüsselt: das Ziel vor fremdem Zugriff schützen. Ein Ziel auf demselben Rechner schützt nicht gegen dessen Verlust.

**Wiederherstellen:** Auf der Seite **Daten** hat jeder Stand den Knopf „Wiederherstellen“. TrackCraft prüft den Stand vollständig, zeigt, ob er älter, gleich oder neuer als die aktuellen Daten ist, und verlangt bei einem älteren oder nicht vergleichbaren Stand eine ausdrückliche Bestätigung. Dann ersetzt es Datenbank und Originaldateien vollständig und startet dabei kurz neu; ein Stand einer älteren Version wird dabei aktualisiert. Geht etwas schief, nimmt TrackCraft das Umschalten zurück. Der bisherige Bestand bleibt bis zum nächsten Wiederherstellen in `/var/lib/trackcraft/database/vor-wiederherstellung`. Konfiguration und Sicherungen werden nicht ersetzt. Vorübergehend braucht es freien Platz in der Größe des Stands. So gelingt auch der Umzug auf einen anderen Rechner: dort TrackCraft einrichten, dasselbe Sicherungsziel eintragen und den letzten Stand wiederherstellen.

Proxmox-Nutzer können zusätzlich den ganzen Container sichern (vzdump, Modus „Stopp“ oder „Snapshot“).

Eine NAS-Freigabe auf dem Proxmox-Host einhängen und per Bind-Mount in den Container geben, oder im Container direkt einhängen (z. B. CIFS in `/etc/fstab`). Den Pfad in `[backup] target_dir` eintragen und `setup.sh` erneut ausführen: Es macht den Ordner für den Dienst beschreibbar und trägt ihn in die systemd-Unit ein.

## Geheimnisse

Gespeicherte Geheimnisse wie der Garmin-Schlüssel liegen nur verschlüsselt in der Datenbank. Den Schlüssel dafür enthält `/etc/trackcraft/secrets.key`, angelegt von `setup.sh` (nur root und der Dienst lesen sie). Sicherungen und Export enthalten ihn nie.

- Die Datei nicht löschen und nicht weitergeben. Ohne sie sind gespeicherte Geheimnisse nicht mehr lesbar; die Seite Einstellungen → Garmin Connect meldet das, der Abruf ruht, bis der Schlüssel neu eingetragen ist.
- Bei einem Umzug auf einen anderen Rechner die Datei mitkopieren, dann bleibt der Garmin-Schlüssel gültig. Sonst nach dem Wiederherstellen den Garmin-Schlüssel neu eintragen.

## Betrieb

| Befehl | Wirkung |
| :--- | :--- |
| `systemctl status trackcraft` | Zustand |
| `sudo systemctl restart trackcraft` | Neustart, z. B. nach Änderung der Konfiguration |
| `journalctl -u trackcraft -n 100` | Ausgaben des Dienstes, auch Startfehler |
| `sudo -u trackcraft /opt/trackcraft/trackcraft check-config` | Konfiguration prüfen, ändert nichts |

- Logs: `/var/lib/trackcraft/logs/app.<datum>.log` und das Journal. Die 30 neuesten Tagesdateien bleiben. Sie enthalten keine Schlüssel, Positionen oder Gesundheitswerte, aber Dateinamen von Uploads – vor dem Weitergeben durchsehen.
- Bei einem Absturz oder Startfehler startet systemd den Dienst alle fünf Sekunden neu (`systemctl status` zeigt dann „activating (auto-restart)“); die Ursache steht im Journal.

## Umzug von Windows

Daten und Originaldateien sind plattformunabhängig, die Datenbank speichert nur relative Pfade.

1. Auf dem Linux-Rechner `setup.sh` ausführen und prüfen, dass TrackCraft leer startet; dann `sudo systemctl stop trackcraft`.
2. Unter Windows den Dienst stoppen (Administrator): `trackcraft.exe service stop`.
3. Von `C:\ProgramData\TrackCraft\data` die Ordner `database` und `activities` vollständig nach `/var/lib/trackcraft/` kopieren und die bisherigen Ordner dort ersetzen. Der Ordner ist nur für den Dienst lesbar, also als Administrator kopieren, z. B. `robocopy C:\ProgramData\TrackCraft\data\database C:\trackcraft\umzug\database /E` (ebenso `activities`). Liegt danach eine `trackcraft.db-wal` mit Inhalt daneben, lief der Dienst noch: neu kopieren. Ein Archiv unter Linux mit `tar --no-same-owner -xzf …` entpacken; in einem unprivilegierten Container scheitert `tar` sonst an den Windows-Besitzern.
4. Werte aus der Windows-Konfiguration, die von der Vorlage abweichen (z. B. `[segments.matching]`, Zeitzone, Anzeigename), in `/etc/trackcraft/trackcraft.toml` übernehmen. Pfade und `[server]`/`[tls]` bleiben die von Linux.
5. `C:\ProgramData\TrackCraft\config\secrets.key` (falls vorhanden) nach `/etc/trackcraft/secrets.key` kopieren und die dort angelegte ersetzen, sonst den Garmin-Schlüssel danach neu eintragen.
6. `sudo ./setup.sh` erneut ausführen: Es setzt die Rechte auf die kopierten Daten und die Schlüsseldatei und startet den Dienst.
7. Unter Windows `trackcraft.exe uninstall` ausführen, damit der alte Dienst nicht wieder startet.

## Update

1. Neues Paket laden, prüfen und entpacken wie in Abschnitt 1. Das bisherige aufbewahren.
2. `sudo ./setup.sh` aus dem neuen Ordner.

`setup` erkennt die Installation, stoppt den Dienst, ersetzt Programm und Oberfläche, erneuert bei Bedarf das Zertifikat und startet wieder. Konfiguration und Daten bleiben; vor einer Schemamigration legt TrackCraft eine Vollsicherung in `/var/lib/trackcraft/backups` an und kopiert sie, wenn erreichbar, ins Sicherungsziel.

## Rollback

Ein älteres Programm startet nicht gegen ein neueres Schema und ändert dann nichts. `sudo ./setup.sh` aus dem aufbewahrten alten Paket ausführen. Meldet es „Der Dienst ist beim Start abgebrochen“ und nennt `journalctl -u trackcraft` eine zu neue Schemaversion, wurde schon migriert; dann die Datenbank von vor der Migration zurückholen:

```bash
sudo systemctl stop trackcraft
cd /var/lib/trackcraft
sudo mkdir -p /root/nach-update && sudo mv database/trackcraft.db* /root/nach-update/
sudo cp backups/trackcraft-vor-migration-v<alt>-v<neu>/trackcraft.db database/trackcraft.db
sudo chown trackcraft:trackcraft database/trackcraft.db
sudo systemctl start trackcraft
```

Änderungen seit dem Update fehlen danach; die Originaldateien in `activities` bleiben, wie sie sind.

## Deinstallieren

```bash
sudo systemctl disable --now trackcraft
sudo rm /etc/systemd/system/trackcraft.service && sudo systemctl daemon-reload
sudo rm -r /opt/trackcraft
```

`/etc/trackcraft` und `/var/lib/trackcraft` (Trainings- und Positionsdaten) bleiben stehen und werden nur von Hand gelöscht. Auf den Geräten die TrackCraft-CA entfernen.
