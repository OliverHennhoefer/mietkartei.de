---
title: Selbst hosten
description: mietkartei im eigenen Cloudflare-Konto oder auf dem eigenen Rechner oder Server betreiben.
---

# Selbst hosten

mietkartei ist Open Source, du kannst es also selbst betreiben. Dafür gibt es zwei Wege:

- **Im eigenen Cloudflare-Konto:** ohne eigenen Server und ohne eigene Domain, eingerichtet mit wenigen Klicks im Browser. Dafür zahlst du an Cloudflare rund 5 US-Dollar im Monat.
- **Mit Docker:** auf deinem eigenen Rechner, NAS oder Server. Das kostet nichts, setzt aber etwas Technikerfahrung voraus.

Wenn du erst einmal nur schauen willst, nimm die [Demo](https://demo.mietkartei.de). Dort musst du nichts installieren.

## Im eigenen Cloudflare-Konto

[Cloudflare](https://www.cloudflare.com/de-de/) betreibt Rechenzentren auf der ganzen Welt, und auf denen läuft auch app.mietkartei.de. Mit einem eigenen Konto dort bekommst du dieselbe Software unter einer Adresse wie `https://mietkartei.dein-name.workers.dev`. Datenbank, Dokumente und Updates liegen dann in deinem Konto, nicht bei uns.

### Was du brauchst

- Ein **Cloudflare-Konto** mit dem Tarif **Workers Paid** für 5 US-Dollar im Monat, zuzüglich Umsatzsteuer. Der kostenlose Tarif reicht leider nicht: Er erlaubt pro Anfrage nur 10 Millisekunden Rechenzeit, und allein die sichere Prüfung deines Passworts beim Anmelden braucht mehr. Datenbank und Dokumentenspeicher sind für eine private Vermietung im Tarif enthalten bzw. kostenlos.
- Ein kostenloses **GitHub-Konto**. Dort legt Cloudflare deine eigene Kopie von mietkartei an, aus der es die Anwendung baut.
- Eine **Kreditkarte** oder ein PayPal-Konto für Cloudflare.

Eine eigene Domain brauchst du nicht.

### Einrichten

1. Lege bei [Cloudflare](https://dash.cloudflare.com/sign-up) ein Konto an und bestätige deine E-Mail-Adresse.
2. Buche im Dashboard unter **Workers & Pages → Pläne** den Tarif **Workers Paid**. Aktiviere unter **R2-Objektspeicher** einmal den Speicher für Dokumente; das kostenlose Kontingent von 10 GB reicht für viele Jahre.
3. Lege bei [GitHub](https://github.com/signup) ein Konto an, falls du noch keins hast.
4. Klicke auf diesen Link:

   **[mietkartei bei Cloudflare einrichten →](https://deploy.workers.cloudflare.com/?url=https://github.com/OliverHennhoefer/mietkartei.de)**

5. Cloudflare fragt nach deinem GitHub-Konto und schlägt Namen für die Kopie, die Datenbank und den Dokumentenspeicher vor. Die Vorschläge kannst du übernehmen.
6. Unter **SETUP_CODE** trägst du einen **Einrichtungscode** ein, den nur du kennst, etwa drei zufällige Wörter wie `kanal-tulpe-wolke`. Notiere ihn dir.
7. Klicke auf **Erstellen und bereitstellen**. Cloudflare baut mietkartei jetzt, das dauert ein paar Minuten. Danach zeigt es dir die Adresse deiner mietkartei, die auf `.workers.dev` endet.
8. Öffne diese Adresse mit `/registrieren` am Ende, also etwa `https://mietkartei.dein-name.workers.dev/registrieren`. Gib deine E-Mail-Adresse, ein Passwort und den Einrichtungscode ein. Danach ist die Registrierung geschlossen: Ohne den Code konnte sich bis dahin niemand sonst anmelden, und jetzt kann es niemand mehr.

Unter **Einstellungen → Konto → Demodaten anlegen** füllst du ein leeres Konto mit einem Beispielbestand, wenn du dich erst einmal umsehen willst.

### Was anders ist als bei app.mietkartei.de

- **Keine E-Mails.** Für den Versand von E-Mails braucht mietkartei eine eigene Domain. Ohne Domain bleiben E-Mails ungesendet. Das betrifft das Zurücksetzen eines vergessenen Passworts, Einladungen an Mitverwalter und die wöchentliche Fristenübersicht. Bewahre dein Passwort deshalb gut auf, etwa in einem Passwortmanager.
- **Keine Straßenkarte.** Die Objekte erscheinen auf einer Deutschlandkarte mit einem Punkt je Postleitzahl.
- **Kein Abo.** Bezahlt wird nur Cloudflare.
- **Speicherort.** Cloudflare legt Datenbank und Dokumente in einem Rechenzentrum in deiner Nähe an. Eine feste Bindung an die EU wie bei app.mietkartei.de richtet die Einrichtung nicht ein.

### Aktualisieren

Neue Versionen von mietkartei holst du dir selbst, wann du willst:

1. Lade vorher unter **Einstellungen → Export** eine Sicherung deiner Daten herunter. Updates behalten deine Daten; die Sicherung ist für den Fall, dass doch etwas schiefgeht.
2. Öffne deine Kopie auf GitHub, gehe auf **Actions → Update → Run workflow** und bestätige mit **Run workflow**.
3. Nach etwa einer Minute ist das Update in deiner Kopie. Cloudflare baut mietkartei dann neu, nach ein paar Minuten läuft die neue Version.

Das Update holt immer das neueste [Release](https://github.com/OliverHennhoefer/mietkartei.de/releases), nicht den laufenden Entwicklungsstand. Was sich geändert hat, steht in den [Änderungen](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/CHANGELOG.md). Hast du vor Dezember 2026 schon einen neueren Stand als das letzte Release geholt, meldet das Update das und lässt deine Kopie bis zum nächsten Release, wie sie ist.

### Weitere Einstellungen

Optionale Funktionen schaltest du im Cloudflare-Dashboard unter **Workers & Pages → mietkartei → Einstellungen → Variablen und geheime Schlüssel** ein. Lege jeden Wert als Typ **Geheim** an; sie bleiben bei jedem Update erhalten.

- **Verbraucherpreisindex für Indexmieten:** Lege ein kostenloses Konto bei [GENESIS-Online](https://genesis.destatis.de) des Statistischen Bundesamts an und trage dessen API-Token als `GENESIS_API_TOKEN` ein.
- **Bankabruf:** Damit mietkartei die Umsätze selbst bei deiner Bank abholt, legst du eine kostenlose Anwendung bei Enable Banking an, wie unter [Bankabruf](#bankabruf) beschrieben. Als Weiterleitungsadresse nimmst du deine `.workers.dev`-Adresse mit `/bank/abruf` am Ende.

## Mit Docker

mietkartei läuft als ein einziger Docker-Container. Alle Daten liegen in einer SQLite-Datei, hochgeladene Dokumente als Dateien daneben.

!!! tip "Erreichbarkeit"

    Der Befehl unten macht mietkartei nur auf deinem eigenen Rechner erreichbar. Den Betrieb auf einem Server beschreibt die [Serveranleitung](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/SELF_HOSTING.md) (englisch).

```sh
docker run -d --name mietkartei -p 127.0.0.1:3000:3000 \
  -v mietkartei-data:/data \
  ghcr.io/oliverhennhoefer/mietkartei:stable
```

Der Tag `stable` steht für das neueste [Release](https://github.com/OliverHennhoefer/mietkartei.de/releases). Ohne Tag oder mit `latest` bekommst du den laufenden Entwicklungsstand, der sich mehrmals am Tag ändert und für echte Daten nicht gedacht ist. Willst du genau eine Version, nimm ihre Nummer, etwa `0.5.0`.

Öffne danach <http://localhost:3000> und lege ein Konto an. Die erste Person übernimmt die Instanz, danach ist die Registrierung geschlossen. Unter **Einstellungen → Konto → Demodaten anlegen** füllst du ein leeres Konto mit einem Beispielbestand.

!!! warning "Daten dauerhaft speichern"

    mietkartei speichert alles im Ordner `/data` des Containers. Binde diesen Ordner immer an ein benanntes Volume wie oben (`-v mietkartei-data:/data`) oder an einen Ordner auf deinem Rechner. Fehlt die Angabe, legt Docker ein namenloses Volume an, und das gehört nur zu genau diesem Container: Wird der Container neu angelegt, etwa bei einem Update oder nach einer geänderten Einstellung, beginnt mietkartei mit einer leeren Datenbank. Du bist dann abgemeldet, und die Anmeldeseite führt zur Registrierung eines neuen Kontos. Das Protokoll des Containers meldet in diesem Fall beim Start `No database at /data/mietkartei.db`.

### Auf einem NAS (Unraid, Synology, QNAP)

Auf einem NAS legst du mietkartei meist über die Oberfläche an statt mit `docker run`. Wichtig ist dabei dasselbe wie oben:

1. **Image:** `ghcr.io/oliverhennhoefer/mietkartei:stable`, **Port:** Container-Port `3000`.
2. **Pfad:** Lege einen Ordner an, bei Unraid etwa `/mnt/user/appdata/mietkartei`, und binde ihn als **Container-Pfad `/data`** ein. Genau `/data`, sonst landen die Daten nicht in diesem Ordner.
3. **Rechte:** mietkartei läuft im Container als Benutzer mit der Nummer 1000. Gib ihm den Ordner einmal in einem Terminal auf dem NAS: `chown 1000:1000 /mnt/user/appdata/mietkartei`. Ohne diese Rechte kann mietkartei nichts speichern, und das Protokoll des Containers meldet `The data directory /data is not writable`.
4. **Prüfen:** Lege ein Objekt an und starte den Container dann über die Oberfläche neu, bei Unraid auch einmal mit **Bearbeiten → Übernehmen**, denn dabei wird er neu angelegt. Das Objekt muss danach noch da sein, und im Ordner liegt die Datei `mietkartei.db`.

Rufst du mietkartei im eigenen Netz über die Adresse des NAS auf, etwa `http://192.168.1.10:3000`, setze außerdem `ORIGIN` auf genau diese Adresse.

**Aktualisieren:** Sichere zuerst deine Daten (siehe unten). Dann `docker pull ghcr.io/oliverhennhoefer/mietkartei:stable`, den Container löschen und mit demselben Befehl neu starten. Die Daten bleiben im Volume `mietkartei-data`. Lass automatische Updates, etwa über Watchtower oder die Auto-Update-Funktion deines NAS, besser aus und aktualisiere bewusst, nachdem du die [Änderungen](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/CHANGELOG.md) gelesen hast.

Nutzt du bisher `latest` und wechselst auf `stable`, kann deine Datenbank schon neuer sein als das letzte Release. mietkartei läuft dann weiter, meldet das aber beim Start im Protokoll. Am sichersten wechselst du direkt nach einem neuen Release.

**Sichern:** mietkartei legt jede Nacht selbst eine Sicherung an: eine Kopie der Datenbank je Tag im Ordner `/data/backups`, von denen die letzten sieben bleiben, und daneben ein Abbild der Dokumente. Aus dem Abbild verschwindet ein Dokument erst, wenn auch keine der sieben Kopien es mehr kennt. Würde der Datenträger dabei fast voll (weniger als 5 % frei, mindestens 256 MB und höchstens 5 GB), lässt mietkartei die Sicherung aus und meldet das im Protokoll des Containers. Diese Sicherung liegt aber auf demselben Datenträger wie deine Daten. Binde deshalb besser einen zweiten Ordner ein, etwa auf einer anderen Platte oder Freigabe deines NAS, und setze `BACKUP_DIR` auf seinen Pfad im Container, zum Beispiel `-v /mnt/sicherung/mietkartei:/backups -e BACKUP_DIR=/backups`. Auch dieser Ordner braucht die Rechte für Benutzer 1000.

Zurückholen: Halte den Container an, kopiere eine Tageskopie wie `mietkartei-2026-12-05.db` als `mietkartei.db` nach `/data`, lösche dort `mietkartei.db-wal` und `mietkartei.db-shm`, kopiere die Dokumente aus der Sicherung zurück nach `/data/documents` und starte den Container wieder.

Für eine Sicherung außer Haus hältst du den Container mit `docker stop mietkartei` an und kopierst den Inhalt von `/data`. Unter **Einstellungen → Export** lädst du außerdem jederzeit alle Daten deines Kontos als ZIP-Datei herunter.

**Umziehen:** Nutzt du bisher app.mietkartei.de, lade dort den Export herunter und spiele ihn in deiner eigenen Instanz unter **Einstellungen → Export → Export einspielen** ein. Alle Einträge und Dokumente kommen mit; wie das genau geht, steht unter [Umziehen und Daten mitnehmen](anleitungen/umziehen.md). Andersherum geht es genauso.

**Herkunft prüfen:** Jedes Image trägt eine signierte Herkunftsangabe, die belegt, dass es aus diesem Repository gebaut wurde. Mit der [GitHub CLI](https://cli.github.com) prüfst du sie so:

```sh
gh attestation verify oci://ghcr.io/oliverhennhoefer/mietkartei --owner OliverHennhoefer
```

## Aus dem Quellcode

Mit Node.js 22 oder neuer:

```sh
git clone https://github.com/OliverHennhoefer/mietkartei.de.git
cd mietkartei.de/app
npm ci
npm run dev
```

Die Anwendung läuft dann unter <http://localhost:5173>.

Jedes [Release](https://github.com/OliverHennhoefer/mietkartei.de/releases) enthält zusätzlich ein Quellarchiv mit Prüfsumme (`SHA256SUMS`) und einer signierten Herkunftsangabe. Die prüfst du wie beim Image mit `gh attestation verify mietkartei-0.2.0.tar.gz --owner OliverHennhoefer`.

## Bankabruf

Damit mietkartei die Umsätze selbst bei deiner Bank abholt, legst du kostenlos eine eigene Anwendung bei [Enable Banking](https://enablebanking.com/cp/applications) an. Als Weiterleitungsadresse trägst du die Adresse deiner Installation mit `/bank/abruf` am Ende ein, etwa `https://mietkartei.example.de/bank/abruf` oder `https://mietkartei.dein-name.workers.dev/bank/abruf`. Mit Docker setzt du außerdem `ORIGIN` auf dieselbe Adresse. Ohne Vertrag läuft die Anwendung im eingeschränkten Modus und ruft nur Konten ab, die du im Control Panel von Enable Banking verknüpft hast. Das ist kostenlos und reicht für die eigenen Konten. Die Anwendungs-Id und den heruntergeladenen privaten Schlüssel übergibst du als `ENABLE_BANKING_APP_ID` und `ENABLE_BANKING_PRIVATE_KEY`. Haben auf deiner Installation mehrere Personen ein eigenes Konto, bekommen alle den Bankabruf. Mit `BANK_SYNC_EMAILS` beschränkst du ihn auf die Konten, deren Vermieter sich mit einer der genannten E-Mail-Adressen anmeldet.

## Mitteilungen aufs Handy

Damit mietkartei Hinweise als Mitteilung auf Handy und Computer zeigen kann, braucht deine Installation einen eigenen Schlüssel. Du erzeugst ihn einmal mit

```sh
openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt
```

und übergibst die Ausgabe als `VAPID_PRIVATE_KEY`, mit Docker etwa in der `.env`-Datei (Zeilenumbrüche auch als `\n`), auf Cloudflare als Secret. Ändere den Schlüssel danach nicht mehr, sonst müssen alle Geräte die Mitteilungen neu einschalten. Browser erlauben Mitteilungen nur über `https`; im eigenen Netz über `http` bleiben dir E-Mail und Webhooks.

## Straßenkarte

Ohne weitere Einstellung zeigt jedes Objekt eine kleine Deutschlandkarte mit einem Punkt an seiner Postleitzahl. Für eine Straßenkarte der Umgebung lädst du mit dem Programm [pmtiles](https://github.com/protomaps/go-pmtiles/releases) einen Ausschnitt Deutschlands aus den Kartendaten von OpenStreetMap, die [Protomaps](https://maps.protomaps.com/builds/) täglich baut. Er ist einige Gigabyte groß:

```sh
pmtiles extract https://build.protomaps.com/20261025.pmtiles deutschland.pmtiles \
  --bbox=5.5,47.1,15.5,55.2 --maxzoom=14
```

Lege die Datei ins Datenverzeichnis und setze `MAP_TILES_PATH=/data/deutschland.pmtiles`. mietkartei fragt dann einmal je Adresse beim Geocoder von OpenStreetMap nach, wo ein Objekt liegt; übermittelt wird nur die Adresse. Mit `GEOCODER_URL=off` unterbleibt das, die Karte zeigt dann die Gegend der Postleitzahl.

## Feedback

Über „Feedback“ unten in der Seitenleiste schicken die Nutzer deiner Installation Wünsche und Fehler direkt an die Entwickler von mietkartei, nicht an dich. Das Formular sagt ihnen das. Dein Server leitet dazu Titel, Beschreibung und technische Angaben (Version, Art der Installation, Seite ohne Inhalte, Browser, Fenster- und Bildschirmgröße, ob sie als App installiert ist, Sprache, Zeitzone, Farbschema, Rolle im Konto) an `https://app.mietkartei.de/api/feedback` weiter, ohne E-Mail-Adresse und ohne Daten aus dem Konto. Jeder Nutzer kann höchstens drei Feedbacks am Tag schicken. Mit `FEEDBACK_URL=off` verschwindet das Formular.

## Hinweise auf neue Versionen

Einmal am Tag – und jederzeit per Klick unter **Einstellungen → Updates** – prüft eine selbst gehostete Installation (mit Docker oder bei Cloudflare) anhand von `https://mietkartei.de/releases.json`, ob neue stabile Versionen erschienen sind. Dabei werden keine Konto- oder Nutzerdaten übertragen. Liegen neuere Versionen vor, sehen Kontoinhaber (Vermieter) an der Versionsnummer unten in der Seitenleiste die Anzahl der verpassten Releases (ab zehn als `9+`), und unter **Einstellungen → Updates** stehen die deutschen Versionshinweise samt Anleitung zum Aktualisieren. Mit `UPDATE_CHECK_URL=off` schaltest du die Abfrage ab; die Änderungen bis zur installierten Version bleiben dort weiter lesbar.

## Hilfe-Assistent

Unten rechts in der App kann ein Hilfe-Assistent Fragen zur Bedienung und zur Vermietung beantworten, etwa zur Nebenkostenabrechnung oder zu Umlageschlüsseln. Er antwortet aus der Dokumentation, die in der Anwendung steckt. Daten eines Kontos liest oder ändert er nur, wenn dessen Vermieter das unter Einstellungen → Zugänge erlaubt (siehe [KI-Assistenten](anleitungen/ki-assistenten.md#der-hilfe-assistent-in-der-app)). Ohne Einstellung gibt es ihn nicht.

Zum Einschalten brauchst du einen API-Schlüssel bei Anthropic, OpenAI oder Google und setzt `ASSISTANT_PROVIDER` auf `anthropic`, `openai` oder `gemini` und `ASSISTANT_API_KEY` auf den Schlüssel. Mit `ASSISTANT_MONTHLY_LIMIT` begrenzt du die Fragen je Konto und Monat, mit `ASSISTANT_DAILY_LIMIT` die Antworten je Tag für alle Konten zusammen; ohne gibt es kein Limit. Lege beim Anbieter zusätzlich ein monatliches Ausgabenlimit fest. Die Fragen deiner Nutzer gehen dann an diesen Anbieter. Dafür bist du als Betreiber verantwortlich: Der Chat fragt vor der ersten Frage nach der Zustimmung, und mit `ASSISTANT_PRIVACY_URL` verlinkt er deine Datenschutzhinweise. Jeder Nutzer kann den Assistenten unter Einstellungen → Darstellung für sich ausblenden. Setzt du `ASSISTANT_KEY_SECRET` auf eine lange Zufallszeichenkette, können Vermieter unter Zugänge einen eigenen API-Schlüssel hinterlegen; das geht auch ohne `ASSISTANT_PROVIDER`. Ändert sich das Geheimnis, sind gespeicherte Schlüssel unlesbar und müssen neu eingegeben werden.

## Weiterführend

- Alle Einstellungen über Umgebungsvariablen, etwa für den Mailversand, stehen in der [Beschreibung der Anwendung](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/app/README.md).
- Den Betrieb auf einem kleinen Server, erreichbar über ein privates Netz, beschreibt die [Serveranleitung](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/SELF_HOSTING.md) (englisch).
