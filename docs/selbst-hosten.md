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

- **Verbraucherpreisindex für Indexmieten:** Lege ein kostenloses Konto bei [GENESIS-Online](https://genesis.destatis.de) des Statistischen Bundesamts an und trage dessen API-Token als `GENESIS_API_TOKEN` ein. Bei laufenden Wohnraumverträgen mit Indexmiete prüft der stündliche Lauf vor dem Versand der Hinweise, ob ein Abruf fällig ist. Du musst dafür keine Seite öffnen. Scheitert der Abruf, bleiben die zuletzt gespeicherten Werte verfügbar.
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

Betreibst du mietkartei hinter einem Reverse-Proxy, überschreibe dessen `Content-Security-Policy`-Header nicht. Setzt dein Proxy eine eigene Richtlinie für alle Dienste, erlaube in `script-src` neben `'self'` auch `'wasm-unsafe-eval'`, damit die lokale Texterkennung und das Auslesen von PDFs im Browser funktionieren.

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

## Zwei-Faktor-Authentifizierung

Damit jede Person ihren eigenen Zugang mit einer Authenticator-App schützen kann, erzeuge einmalig einen zufälligen Schlüssel mit `openssl rand -base64 48`. Hinterlege ihn als `TOTP_KEY_SECRET` in der Umgebung des Docker-Containers oder als verschlüsseltes Worker-Secret in Cloudflare. Verwende mindestens 32 Zeichen und betreibe die Anmeldung über HTTPS. Ohne den Schlüssel bleibt die bisherige Anmeldung bestehen.

Sichere diesen Wert **getrennt von der Datenbank** und verwende bei Updates und nach dem Wiederherstellen der Datenbank denselben Wert. Er ist weder im SQLite-Snapshot noch im D1-Wiederherstellungspunkt enthalten. Ein anderer Wert macht vorhandene App-Schlüssel unlesbar. Ein Kontoexport enthält keine Anmeldedaten.

Für die [Einrichtung am eigenen Zugang](anleitungen/zugaenge.md#zwei-faktor-authentifizierung-einrichten) öffnest du **Einstellungen → Sicherheit**. Dort gibst du dein Passwort ein, scannst den QR-Code und bestätigst mit einem sechsstelligen Code. Bewahre die zehn Wiederherstellungscodes getrennt vom Handy auf. Du siehst sie nur einmal. Jeder funktioniert einmal, auch ohne E-Mail-Versand. Unter **Sicherheit** siehst du, wie viele Codes übrig sind, und kannst dort jederzeit zehn neue erstellen. Beim Verlust des Geräts verwendest du einen Code zur Anmeldung und einen weiteren zum Ausschalten. Danach kannst du ein neues Gerät einrichten. Ein neues Passwort allein ersetzt den zweiten Faktor nicht.

Sind sowohl die Authenticator-App als auch alle Wiederherstellungscodes verloren, kann der Betreiber den zweiten Faktor eines Kontos direkt in der Datenbank zurücksetzen (`DELETE FROM user_factors WHERE user_id = (SELECT id FROM users WHERE email = '…');`). Anschließend meldet sich die Person wieder mit ihrem Passwort an und richtet die App neu ein.

## Bankabruf

Damit mietkartei die Umsätze selbst bei deiner Bank abholt, legst du kostenlos eine eigene Anwendung bei [Enable Banking](https://enablebanking.com/cp/applications) an. Als Weiterleitungsadresse trägst du die Adresse deiner Installation mit `/bank/abruf` am Ende ein, etwa `https://mietkartei.example.de/bank/abruf` oder `https://mietkartei.dein-name.workers.dev/bank/abruf`. Mit Docker setzt du außerdem `ORIGIN` auf dieselbe Adresse. Ohne Vertrag läuft die Anwendung im eingeschränkten Modus und ruft nur Konten ab, die du im Control Panel von Enable Banking verknüpft hast. Das ist kostenlos und reicht für die eigenen Konten. Die Anwendungs-Id und den heruntergeladenen privaten Schlüssel übergibst du als `ENABLE_BANKING_APP_ID` und `ENABLE_BANKING_PRIVATE_KEY`. Haben auf deiner Installation mehrere Personen ein eigenes Konto, bekommen alle den Bankabruf. Mit `BANK_SYNC_EMAILS` beschränkst du ihn auf die Konten, deren Vermieter sich mit einer der genannten E-Mail-Adressen anmeldet.

Beim Einrichten unterstützt mietkartei sowohl Privat- als auch Geschäftskonten sowie Banken im Europäischen Wirtschaftsraum (vorbelegt anhand der IBAN, sonst Deutschland). Gibt eine Bank mehrere deiner Konten in einer Freigabe zurück, verknüpft mietkartei passende weitere Bankverbindungen automatisch mit. Vor Ablauf einer Freigabe und bei Abruffehlern informiert mietkartei den Kontoinhaber unter **Aufgaben**, **Fristen** und über eingerichtete Benachrichtigungskanäle. Alternativ kannst du Exporte aus MoneyMoney, Hibiscus oder FinTS per Skript hochladen, siehe [Kontoauszüge importieren](anleitungen/kontoauszuege-importieren.md#automatischer-import-aus-moneymoney-hibiscus-oder-fints).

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

Wenn du mietkartei mit Docker oder bei Cloudflare selbst hostest, prüft die App einmal am Tag, ob eine neue stabile Version erschienen ist. Unter **Einstellungen → Updates** kannst du die Prüfung jederzeit selbst starten. Du siehst nur Versionen, die auf GitHub veröffentlicht sind und für die das Docker-Image bereitsteht. Die Zahl neben der Versionsnummer unten in der Seitenleiste zeigt Kontoinhabern, wie viele Updates fehlen (ab zehn als `9+`). Unter **Einstellungen → Updates** findest du die Änderungen und die Anleitung zum Aktualisieren.

Die App lädt dazu die Datei `releases.json` unter `https://github.com/OliverHennhoefer/mietkartei.de/releases/latest/download/releases.json`. GitHub leitet den Download an `release-assets.githubusercontent.com` weiter. Bei der Abfrage sieht GitHub die öffentliche IP-Adresse deines Servers. Die App sendet keine Konto- oder Mieterdaten. Ältere Installationen rufen die Liste weiter unter `https://mietkartei.de/releases.json` ab.

Mit `UPDATE_CHECK_URL=off` schaltest du die Prüfung ab. Die Änderungen bis zur installierten Version bleiben lesbar. Wenn du eine eigene Adresse einträgst, muss sie die Datei ohne Weiterleitung ausliefern.

## Paperless-ngx

Als Kontoinhaber kannst du unter **Einstellungen → Paperless-ngx** PDFs direkt aus deiner eigenen [Paperless-ngx-Instanz](https://docs.paperless-ngx.com/) holen. Du startest [jeden Import von Hand](anleitungen/dokumente.md#pdfs-aus-paperless-ngx-holen). Dokumente und Tags in Paperless bleiben unverändert.

1. Hinterlege als Betreiber in Docker oder im eigenen Worker bei `PAPERLESS_ALLOWED_URLS` die vollständige Basisadresse ohne `/api`, etwa `https://papier.example.org`. Trenne mehrere Adressen mit Kommas. Die Adresse einschließlich eines Unterpfads muss genau stimmen und vom Server erreichbar sein. Weiterleitungen werden abgelehnt. Verwende HTTPS. HTTP eignet sich nur für ein abgeschottetes internes Netz.
2. Erzeuge mit `openssl rand -base64 48` einen eigenen Zufallswert für `PAPERLESS_KEY_SECRET` (mindestens 32 Zeichen). Hinterlege ihn als Umgebungsvariable oder Worker-Secret und sichere ihn getrennt von der Datenbank. Behalte ihn beim Update und bei der Wiederherstellung bei. Er schützt das gespeicherte API-Token.
3. Verwende ein Paperless-Konto mit Leserechten für die benötigten Tags und Dokumente. Kopiere das API-Token aus dem Paperless-Profil. Gib es zusammen mit der Adresse in mietkartei ein und wähle **Verbindung testen und speichern**.
4. Wähle das Tag aus der Liste und klicke auf **Dokumente holen**. Neue PDFs landen im Posteingang unter **Dokumente** oder direkt beim ausgewählten Objekt, Mietvertrag oder Mieter. Pro Seite übernimmt mietkartei bis zu zehn PDFs mit jeweils höchstens 10 MB. Weitere Seiten holst du mit **Nächste Seite holen**.

Du kannst eine Seite erneut abrufen. An der Adresse und der Paperless-Dokumentnummer erkennt mietkartei bereits übernommene Dokumente, auch nach einem Wechsel des Tags. Frühere Zuordnungen bleiben bestehen. Manuelle Uploads und Importe über das [Beispielskript](anleitungen/ki-assistenten.md#dokumente-hochladen) haben eigene Kennungen. Verwende für dieselben Dokumente nur einen Importweg.

**Verbindung trennen** löscht das gespeicherte Token. Die Dokumente und ihre Importkennungen bleiben erhalten. Ein Kontoexport enthält die Kennungen, aber kein Token. Verbinde Paperless nach der Übernahme in eine neue Instanz erneut unter derselben Adresse.

## E-Mail-Belegeingang

Über **Einstellungen → E-Mail-Eingang** können Kontoinhaber eine geheime Weiterleitungsadresse anlegen, an die Rechnungen und Bescheide per E-Mail geschickt werden. Die App speichert nur gültige Anhänge (PDF, JPG, PNG, WebP bis 10 MB, XML bis 2 MB, höchstens 10 je E-Mail) sowie weitergeleitete `.eml`-Anhänge, ignoriert eingebettete Signaturbilder und speichert keinen E-Mail-Text. Doppelte Anhänge derselben E-Mail oder erneute SMTP-Zustellungen werden anhand ihrer Prüfsumme übersprungen.

1. Erzeuge einen zufälligen Wert mit mindestens 32 Zeichen (`openssl rand -base64 32`) und setze ihn als geheime Variable `INBOUND_EMAIL_SECRET` – auf Docker/Node als Umgebungsvariable, auf Cloudflare mit `wrangler secret put INBOUND_EMAIL_SECRET`. Ohne diesen Wert (oder in der Demo) ist `/api/inbound-email` abgeschaltet (404) und der Menüpunkt bleibt ausgeblendet.
2. Optional setzt du `INBOUND_EMAIL_DOMAIN` auf deine Empfangsdomain, etwa `eingang.example.de`. mietkartei zeigt dem Kontoinhaber dann fertige Adressen in der Form `belege+<token>@eingang.example.de` an.
3. Verbinde einen Empfangsweg mit `POST /api/inbound-email` und dem Header `Authorization: Bearer <INBOUND_EMAIL_SECRET>`:
   - **Cloudflare Email Routing:** Der Worker in `app/worker.js` bringt einen `email`-Handler mit, der eingehende Nachrichten direkt als Stream (`message/rfc822`) mit dem verbindlichen Umschlag-Header `x-inbound-email-to` an `/api/inbound-email` übergibt. Lege in Cloudflare unter **Email → Email Routing** eine Catch-all-Regel auf deinen Worker an.
   - **Webhook / n8n / Adapter:** Sende entweder die rohe E-Mail mit `Content-Type: message/rfc822` (optional mit dem verbindlichen Header `x-inbound-email-to`) oder ein JSON-Objekt mit `Content-Type: application/json` im Format `{ "to": "belege+<token>@eingang.example.de", "attachments": [{ "filename": "rechnung.pdf", "contentType": "application/pdf", "contentBase64": "…" }] }`. Dienste wie Resend Inbound, Postmark oder Mailgun liefern abweichende JSON-Formate und benötigen daher einen kleinen Adapter (etwa in n8n oder einem Worker), der auf dieses Format umsetzt.

Für E-Mails mit 10-MB-Anhängen (bis zu 20 MB roh) **musst** du bei Docker/Node `BODY_SIZE_LIMIT=25M` setzen, da der Standardwert bei `12M` liegt. Bei der Wiederherstellung eines einzelnen Kontos bleibt der aktive E-Mail-Eingang erhalten, damit widerrufene Adressen nicht wieder aufleben. Ein Kontoexport enthält die geheime Eingangsadresse nicht.

## Hilfe-Assistent

Unten rechts in der App kann ein Hilfe-Assistent Fragen zur Bedienung und zur Vermietung beantworten, etwa zur Nebenkostenabrechnung oder zu Umlageschlüsseln. Er antwortet aus der Dokumentation, die in der Anwendung steckt. Daten eines Kontos liest oder ändert er nur, wenn dessen Vermieter das unter Einstellungen → Zugänge erlaubt (siehe [KI-Assistenten](anleitungen/ki-assistenten.md#der-hilfe-assistent-in-der-app)). Ohne Einstellung gibt es ihn nicht.

Zum Einschalten setzt du `ASSISTANT_PROVIDER` auf `anthropic`, `openai`, `gemini`, `mistral` (EU, Frankreich) oder `openai_compatible` (z. B. Ollama, OpenRouter, vLLM). Für Cloud-Anbieter übergibst du `ASSISTANT_API_KEY`; für `openai_compatible` setzt du `ASSISTANT_API_BASE` (etwa `http://localhost:11434/v1` oder `https://openrouter.ai/api/v1`) und `ASSISTANT_MODEL` (ein API-Schlüssel ist dort optional). Mit `ASSISTANT_MONTHLY_LIMIT` begrenzt du die Fragen je Konto und Monat, mit `ASSISTANT_DAILY_LIMIT` die Antworten je Tag für alle Konten zusammen; ohne gibt es kein Limit. Lege beim Anbieter zusätzlich ein monatliches Ausgabenlimit fest. Die Fragen deiner Nutzer gehen dann an diesen Anbieter. Dafür bist du als Betreiber verantwortlich: Der Chat fragt vor der ersten Frage nach der Zustimmung, und mit `ASSISTANT_PRIVACY_URL` verlinkt er deine Datenschutzhinweise. Jeder Nutzer kann den Assistenten unter Einstellungen → Darstellung für sich ausblenden. Setzt du `ASSISTANT_KEY_SECRET` auf eine lange Zufallszeichenkette, können Vermieter unter Zugänge einen eigenen API-Schlüssel oder eigenen Endpunkt hinterlegen; das geht auch ohne `ASSISTANT_PROVIDER`. Ändert sich das Geheimnis, sind gespeicherte Schlüssel unlesbar und müssen neu eingegeben werden.

## Weiterführend

- Alle Einstellungen über Umgebungsvariablen, etwa für den Mailversand, stehen in der [Beschreibung der Anwendung](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/app/README.md).
- Den Betrieb auf einem kleinen Server, erreichbar über ein privates Netz, beschreibt die [Serveranleitung](https://github.com/OliverHennhoefer/mietkartei.de/blob/main/.github/SELF_HOSTING.md) (englisch).
