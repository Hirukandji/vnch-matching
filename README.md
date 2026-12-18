# VNCH Matching-Korrektur

Webapp zum Referenzieren von **Fachnetzen** auf das **Basisnetz** (Verkehrsnetz CH, TNE-Kanten mit TLM-Attributen).

- Karte mit Basisnetz (Hintergrund: swisstopo grau, Luftbild oder kein Hintergrund)
- Fachnetz hochladen: GeoJSON, GeoPackage, gezipptes Shapefile oder gezippte File-Geodatabase
- **Automatisches Matching** über Lage (Abstand und Richtung) und Strassenattribute (TLM `OBJEKTART`, `basetype`, optional Namensvergleich)
- Farbige Darstellung: **grün** ok · **orange** unsichere Stelle · **rot** Stelle ohne Match · **blau** manuell bestätigt.
  Bei unsicheren Objekten wird nur die **Problemstelle** kräftig gezeichnet (übriger Abschnitt dünn), mögliche **Kandidaten** im Basisnetz erscheinen gelb gestrichelt
- Manuelle Korrektur: Objekt wählen → *Bearbeiten* → Basisnetz-Kanten anklicken (hinzufügen/entfernen), **Shift+Klick** fügt den kürzesten Weg ein
- Export als **File-Geodatabase**, **Shapefile**, **GeoJSON** oder GeoPackage (LV95 oder WGS84)

Die App läuft lokal auf Ihrem Computer (Python-Server + Browser). Es werden keine Daten ins Internet hochgeladen;
nur die Hintergrundkarte kommt von `wmts.geo.admin.ch`.

---

## A. Schnellstart unter Windows (ohne GitHub)

1. **Python installieren** (einmalig): <https://www.python.org/downloads/> → „Download Python 3.12“ (oder neuer).
   Im Installer unten **„Add python.exe to PATH“** anhaken → *Install Now*.
2. Den Ordner `vnch-matching` (aus dem ZIP) an einen festen Ort kopieren, z. B. `C:\GIS\vnch-matching`.
3. Das Basisnetz `bn_edge_spatialJoin_TLM_KTZH.json` in den Unterordner **`daten`** kopieren.
4. Doppelklick auf **`start_windows.bat`**.
   - Beim ersten Mal werden die Python-Pakete installiert (2–5 Minuten, Internet nötig).
   - Danach öffnet sich der Browser mit <http://127.0.0.1:8765>.
   - Beim allerersten Start liest die App das Basisnetz ein (1–3 Minuten) und legt einen Cache an. Ab dann dauert der Start nur Sekunden.
5. Zum Beenden das schwarze Fenster schliessen.

> macOS/Linux: statt Schritt 4 im Terminal `./start.sh` ausführen.

> Firmen-Proxy: Falls `pip install` keine Verbindung bekommt, vorher im selben Fenster
> `set HTTPS_PROXY=http://proxy.firma.ch:8080` setzen (Adresse bei Ihrer Informatik erfragen).

## B. Arbeiten mit der App

1. **„+ Fachnetz hochladen“** → Datei wählen.
   - Shapefile bitte als ZIP (alle Teildateien `.shp .shx .dbf .prj`), File-Geodatabase als ZIP des `.gdb`-Ordners.
   - **Netz-Typ** wählen. Das steuert die TLM-Attribut-Gewichte:
     - *Langsamverkehr*: Autobahnen/Autostrassen/Ein-/Ausfahrten werden stark abgewertet, Bahn ausgeschlossen.
     - *Strassennetz (MIV)*: 1m/2m-Wege und nicht befahrbare Kanten werden abgewertet, Bahn ausgeschlossen.
     - *Neutral*: nur Lage.
   - **Suchtoleranz** (Standard 15 m) und **max. Winkel** (35°) bei Bedarf anpassen.
   - **Attributvergleich** (optional): z. B. Fachnetz-Feld `STRASSENNAME` ↔ TLM `STRASSENNAME`. Gleiche Werte erhöhen
     die Sicherheit, abweichende Werte markieren das Objekt als „unsicher“. Wird nur vorgeschlagen, wenn das Feld
     tatsächlich Strassennamen enthält.
2. **Matching starten.** Fortschrittsbalken abwarten (LV_LOGO ca. 1–2 Min., Strassen ca. 30 s).
3. **Prüfen:** „Nächstes Problem ▸“ (Taste **N**) springt zum nächsten orangen/roten Objekt (nach Objekt-ID).
   Auf der Karte ist jede Problemstelle ein **Punkt** (auf jeder Zoomstufe sichtbar, Mausover zeigt den Grund).
   **Unsichere Basisnetz-Segmente** sind orange/rot mit dunklem Rand, **Lücken** ohne passendes Segment rot/orange gestrichelt,
   mögliche **Kandidaten** gelb gestrichelt. Klick auf einen Punkt oder eine Stelle in der Liste links zoomt hin und
   markiert die betroffenen Segmente gelb. In „Zugewiesene Kanten“ sind unsichere Zuordnungen mit ⚠ markiert.
4. **Korrigieren:**
   - **Bearbeiten** (Taste **E**) → Basisnetz-Kanten (graue Linien, ab Zoom 13 sichtbar) anklicken.
     Lila = zugewiesen, grün gestrichelt = neu hinzugefügt. Nochmals klicken entfernt die Kante.
   - **Shift+Klick** auf eine Kante füllt den kürzesten Weg ab der zuletzt angeklickten Kante.
   - **Speichern & bestätigen** (Taste **S**) → Objekt wird blau („manuell“). Mit „nach Speichern weiter“ springt die App gleich zum nächsten Problem.
   - **✓ Bestätigen** (Taste **B**): automatische Zuordnung ist korrekt, unverändert übernehmen.
   - **Als „kein Match“ bestätigen**: das Objekt hat keine Entsprechung im Basisnetz.
   - **Auto-Match wiederherstellen**: macht eine manuelle Korrektur rückgängig.
   - **Auswahl aufheben:** neben die Achsen in die Karte klicken (oder **Esc**), danach ein anderes Objekt anklicken.
5. Alles wird sofort gespeichert (`daten/projekte/`). Sie können die App jederzeit schliessen und später weiterarbeiten.
6. **Export** (aufklappen) → Format + Koordinatensystem → *Herunterladen*.
7. **Ansicht:** Legende per Klick auf „Legende“ ein-/ausklappen. Das Seitenpanel links lässt sich am Trennbalken
   breiter/schmaler ziehen und mit ◀ (oder Doppelklick auf den Balken) ausblenden, ▶ blendet es wieder ein.
   Die Einstellungen bleiben gespeichert.
8. **Koordinaten kopieren:** Rechtsklick in die Karte → LV95 (`2683303.89, 1247925.63`) oder WGS84
   (`47.3769000, 8.5417000`) mit *Kopieren* in die Zwischenablage übernehmen.
9. **Korrektur melden** (Basisnetz fehlt / nicht aktuell / ungenau):
   1. Oben **⚑ Korrektur melden** klicken.
   2. **Perimeter** zeichnen: Ecken anklicken, **Doppelklick** (oder Klick auf den ersten Punkt) schliesst ihn.
      *Ohne Perimeter weiter* ist auch möglich.
   3. **Linien erfassen** (beliebig kombinierbar):
      - *✎ Linie zeichnen*: Punkte anklicken (rastet auf Stützpunkte von Basis-/Fachnetz ein),
        **Doppelklick**/**Enter** beendet die Linie, **Rücktaste** löscht den letzten Punkt, **Esc** verwirft sie.
      - *⇢ Fachnetz-Abschnitte wählen*: Fachnetz-Objekte anklicken; sie werden auf den Perimeter zugeschnitten
        und als einfache Linien gespeichert.
   4. Art der Korrektur + Bemerkung → **Meldung speichern**.
   5. Links unten unter **⚑ Korrekturmeldungen** stehen alle Meldungen (projektübergreifend, gespeichert in
      `daten/meldungen/`). **Alle Meldungen exportieren** erzeugt z. B. eine File-Geodatabase mit den Layern
      `korrektur_perimeter` (Polygon) und `korrektur_linien` (Linie; Felder `MELD_ID`, `TYP`, `BEMERKUNG`, `DATUM`,
      `PROJEKT`, `LIN_NR`, `QUELLE` gezeichnet/fachnetz, `FN_FID`, `FN_NAME`, `LAENGE_M`) für den Basisnetz-Ersteller.

### Inhalt des Exports

| Layer | Inhalt |
|---|---|
| `fachnetz_referenziert` | Originalgeometrie und alle Originalattribute des Fachnetzes, plus `FN_FID`, `TNE_IDS` (TNE-`object_id`, mit `;` getrennt), `TNE_ANZ`, `M_STATUS` (ok/unsicher/kein_match/manuell), `M_GRUND`, `M_ABDECK` (% der Länge abgedeckt), `M_ABST` (mittl. Abstand m), `M_KONF` (0–1), `M_MANUELL` (0/1), `M_BEMERK` |
| `tne_referenzen` | eine Zeile je Zuordnung Fachnetz-Objekt ↔ TNE-Kante: `FN_FID`, `FN_ID`, `TNE_ID`, `BN_OBJID`, `VON_POS`/`BIS_POS` (Anteil 0–1 entlang der Digitalisierrichtung der Kante), `KANTE_M`, `REF_M`, `ABST_M`, `QUAL`, `MANUELL`, `OBJEKTART`, `STR_NAME`, `BELAG`; Geometrie = referenzierter Kantenabschnitt |

- File-Geodatabase und GeoPackage enthalten beide Layer in einer Datei; Shapefile und GeoJSON kommen als ZIP mit zwei Dateien.
- Shapefile-Einschränkungen: Feldnamen werden auf 10 Zeichen gekürzt und Textfelder auf 254 Zeichen
  (ein langes `TNE_IDS` wird abgeschnitten). Massgebend ist deshalb immer der Layer `tne_referenzen`.

## C. Wie das automatische Matching funktioniert

Alles wird in LV95 (Meter) gerechnet.

1. **Kandidaten:** alle Basisnetz-Kanten innerhalb der Suchtoleranz um die Fachnetz-Linie.
2. **Lage:** jede Kandidatenkante wird alle 3 m abgetastet. Ein Punkt passt, wenn er näher als die Toleranz liegt
   **und** die Richtung von Kante und Fachnetz um höchstens den max. Winkel abweicht (Querstrassen fallen so heraus).
   Eine Kante wird übernommen, wenn ≥ 60 % ihrer Länge passt oder ≥ 20 m (Teilkante am Anfang/Ende, mit `VON_POS`/`BIS_POS`).
3. **TLM-Attribute:** Gewichtung nach Netz-Typ (siehe oben) und optional Attributvergleich.
4. **Parallele Kandidaten** (z. B. Strasse und Trottoir/Weg nebeneinander): die besser bewertete Kante gewinnt.
   Ist die zweite fast gleich gut, wird das Objekt als *unsicher* markiert.
5. **Lückenschluss:** kurze Kreuzungs- und Kreiselstücke, die zwei gewählte Kanten verbinden, werden über den
   kürzesten Netzweg ergänzt.
6. **Status:** *kein Match*, wenn die Abdeckung unter dem Schwellwert liegt; *unsicher*, wenn **eines** der folgenden Kriterien zutrifft; sonst *ok*.

   | Schwellwert (einstellbar) | Standard | macht „unsicher“, wenn … |
   |---|---|---|
   | „ok“ erst ab Abdeckung | 90 % | weniger der Fachnetz-Länge durch Segmente abgedeckt ist |
   | „kein Match“ unter Abdeckung | 30 % | (darunter rot statt orange) |
   | Paralleler Kandidat unsicher ab | 85 % | ein paralleles Segment fast so gut bewertet ist wie das gewählte (100 % = nie) |
   | Max. mittlerer Abstand | 60 % der Toleranz | die Segmente im Mittel weiter entfernt liegen (bei 15 m Toleranz: 9 m) |
   | Lücken im Kantenzug prüfen | ein | die gewählten Segmente im Netz nicht verbunden sind |
   | Nicht abgedeckte Stellen ignorieren unter | 10 m | (kürzere Abschnitte ohne Segment zählen nicht) |
   | Attributvergleich | – | ein verglichenes Attribut abweicht (nur wenn ein Vergleich eingestellt ist) |

   Die Schwellwerte stellen Sie beim Hochladen ein („Schwellwerte für unsicher / kein Match“) oder später über
   „⋯ → Auto-Matching neu rechnen…“. Für lange Objekte hilft z. B. „ok ab 80 %“ und „ignorieren unter 50 m“.

Über „⋯ → Auto-Matching neu rechnen…“ lassen sich Netz-Typ, Toleranz und Winkel ändern. Manuell bestätigte
Objekte bleiben dabei erhalten.

## D. Projekt auf GitHub ablegen (Schritt für Schritt)

GitHub dient zur Versionierung und zum Teilen des **Programmcodes**. Die Daten (Basisnetz, Fachnetze, Korrekturen)
gehören **nicht** ins Repository: das Basisnetz ist grösser als die GitHub-Grenze von 100 MB, und die Fachdaten
sollen nicht ins Internet. Die mitgelieferte Datei `.gitignore` sorgt dafür, dass der Ordner `daten/` ausgelassen wird.

### Variante 1: nur im Browser (kein Git nötig)

1. Auf <https://github.com> anmelden.
2. Oben rechts **+** → **New repository**.
3. *Repository name*: `vnch-matching` · **Private** wählen · *Add a README* **nicht** anhaken → **Create repository**.
4. Auf der leeren Repo-Seite auf den Link **„uploading an existing file“** klicken.
5. Im Explorer den Ordner `vnch-matching` öffnen und **dessen Inhalt** (Ordner `app`, Dateien `README.md`,
   `requirements.txt`, `start_windows.bat`, `start.sh`, `.gitignore`) ins Browserfenster ziehen.
   **Den Ordner `daten` nicht mitziehen** (bzw. nur `daten/LIESMICH.txt`).
   > Hinweis: `.gitignore` ist im Windows-Explorer evtl. ausgeblendet → *Ansicht → Einblenden → Ausgeblendete Elemente*.
6. Unten *Commit message* z. B. „Erste Version“ → **Commit changes**.
7. Fertig. Auf einem anderen PC: Repo-Seite → grüner Button **Code → Download ZIP**, entpacken, Basisnetz in
   `daten/` kopieren und `start_windows.bat` starten (siehe A).

### Variante 2: mit GitHub Desktop (empfohlen, wenn Sie Änderungen nachführen wollen)

1. **GitHub Desktop** installieren: <https://desktop.github.com> und mit dem GitHub-Konto anmelden.
2. *File → Add local repository…* → Ordner `vnch-matching` wählen.
   Erscheint „This directory does not appear to be a Git repository“ → **create a repository** klicken → *Create repository*.
3. Links unten *Summary* „Erste Version“ → **Commit to main**.
4. Oben **Publish repository** → *Keep this code private* angehakt lassen → **Publish repository**.
5. Spätere Änderungen: Dateien ändern → in GitHub Desktop erscheinen sie automatisch → *Commit to main* → **Push origin**.
6. Auf einem anderen PC: *File → Clone repository…* → `vnch-matching` wählen → Basisnetz in `daten/` kopieren → `start_windows.bat`.

### Variante 3: Kommandozeile (für Git-Erfahrene)

```bash
cd vnch-matching
git init -b main
git add .
git commit -m "Erste Version"
# vorher auf github.com ein leeres, privates Repo "vnch-matching" anlegen
git remote add origin https://github.com/<IHR-LOGIN>/vnch-matching.git
git push -u origin main
```

## E. Auf eine neue Version aktualisieren

Die Python-Umgebung (`.venv`) und Ihre Daten (`daten/`) bleiben erhalten, nur der Ordner `app` wird ersetzt.

1. App beenden (schwarzes Fenster schliessen). Ab Version 2026-12-18 beendet eine neu gestartete App eine noch
   laufende ältere Instanz automatisch.
2. Neue Version holen:
   - **ZIP:** neues ZIP entpacken und nur den Ordner `app` (sowie `README.md`) in Ihren bestehenden `vnch-matching`-Ordner kopieren, vorhandene Dateien ersetzen.
   - **GitHub Desktop:** *Fetch origin* → *Pull origin*.
   - **Git:** `git pull`
3. `start_windows.bat` starten. Eine Neuinstallation ist nur nötig, wenn sich `requirements.txt` geändert hat
   (dann einmal `.venv\Scripts\python -m pip install -r requirements.txt`).
4. Für bestehende Projekte die neuen Auswertungen einmal berechnen: **⋯ → Auto-Matching neu rechnen…**
   (manuell bestätigte Objekte bleiben erhalten).

## F. Einstellungen (optional)

| Umgebungsvariable | Bedeutung | Standard |
|---|---|---|
| `VNCH_BASISNETZ` | Pfad zum Basisnetz (GeoJSON/GPKG/GDB) | erste Datei `daten/bn*.json` |
| `VNCH_DATEN` | Datenordner (Cache + Projekte) | `./daten` |
| `VNCH_PORT` | Port der Webapp | `8765` |
| `VNCH_KEIN_BROWSER` | `1` = Browser nicht automatisch öffnen | – |

Wird das Basisnetz durch eine neue Version ersetzt, baut die App den Cache automatisch neu auf.
Bestehende Projekte verweisen über den Kantenindex auf das Basisnetz: nach einem Basisnetz-Wechsel Projekte
neu anlegen (bzw. „Auto-Matching neu rechnen“).

## G. Projektstruktur

```
vnch-matching/
├─ app/
│  ├─ main.py        Webserver / API (FastAPI)
│  ├─ basisnetz.py   Basisnetz laden, Cache, räumliche Abfragen, kürzester Weg
│  ├─ matching.py    automatisches Matching und Bewertung
│  ├─ projekte.py    Upload, Projekte, Speicherung der Korrekturen
│  ├─ export.py      Export GDB / SHP / GeoJSON / GPKG
│  ├─ meldungen.py   Korrekturmeldungen an den Basisnetz-Ersteller
│  └─ static/        Weboberfläche (HTML/JS/CSS, MapLibre GL lokal eingebunden)
├─ daten/            Basisnetz + Cache + Projekte (nicht in Git)
├─ requirements.txt
├─ start_windows.bat
└─ start.sh
```
