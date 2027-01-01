# v0.26.3

## Überblick

Wartungs-Release ohne Änderungen an der Anwendung, der Datenbank oder den Einstellungen. Mit diesem Release wird der neue automatische Veröffentlichungsablauf nach erfolgreichen `main`-Prüfungen erstmals regulär durchlaufen ([#696](https://github.com/OliverHennhoefer/mietkartei.de/pull/696)). Zudem prüfen Pull Requests vor dem Merge jetzt auch `app/package-lock.json` und `CHANGELOG.md` auf Konsistenz mit der App-Version ([#697](https://github.com/OliverHennhoefer/mietkartei.de/pull/697)).

## Aktualisierung

**Von 0.26.2 auf 0.26.3 ist keine Datenbankmigration und keine Konfigurationsänderung nötig.** Wenn du bereits `0.26.2` einsetzt, musst du nichts anpassen; ein Wechsel auf `0.26.3` ist optional.

- Auf **app.mietkartei.de** läuft das Update automatisch durch.
- **Docker und NAS** – Sichere vor einem Wechsel wie gewohnt Datenbank und Dokumente. Starte den Container bei Bedarf mit `ghcr.io/oliverhennhoefer/mietkartei:0.26.3` (oder `stable`) und demselben Volume für `/data`.
- **Eigenes Cloudflare-Konto** – Sichere vor einem Update die D1-Datenbank und die Dokumente in R2. Öffne in deiner GitHub-Kopie **Actions → Update → Run workflow**.

Wenn du von einer älteren Version als 0.26.2 wechselst, beachte auch die [Hinweise zu 0.26.2](https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.26.2) (Update-Prüfung über GitHub) sowie bei einem Sprung von vor 0.26.0 die [Hinweise zu 0.26.0](https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.26.0).

[Anleitung zum Selbsthosten](https://docs.mietkartei.de/selbst-hosten/) · [Änderungen seit 0.26.2](https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.2...v0.26.3)
