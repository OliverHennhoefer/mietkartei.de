# v0.26.2

## Update-Prüfung beim Selbsthosten

Wenn du mietkartei selbst hostest, lädt die App die Versionsliste für **Einstellungen → Updates** jetzt standardmäßig direkt vom neuesten GitHub-Release unter `https://github.com/OliverHennhoefer/mietkartei.de/releases/latest/download/releases.json` ([#690](https://github.com/OliverHennhoefer/mietkartei.de/pull/690)). So kann der Bot-Schutz der Website die Abfrage nicht mehr unterbrechen. GitHub leitet den Abruf an `release-assets.githubusercontent.com` weiter; die App überträgt dabei keine Konto- oder Mieterdaten. Eine eigene `UPDATE_CHECK_URL` und `UPDATE_CHECK_URL=off` gelten unverändert weiter.

Auch das Update-Skript für selbst gehostete Cloudflare-Kopien prüft vor einer Übernahme jetzt die passende `releases.json` der neuen Version, und der Release-Ablauf stellt die Versionsliste erst bereit, nachdem Produktion und Docker-Image `stable` geprüft wurden ([#693](https://github.com/OliverHennhoefer/mietkartei.de/pull/693)).

## Aktualisierung

**Von 0.26.1 auf 0.26.2 ist keine Datenbankmigration nötig.** Falls du ausgehende Verbindungen deines Servers einschränkst, erlaube für die Update-Prüfung `github.com` und `release-assets.githubusercontent.com` (oder setze `UPDATE_CHECK_URL=off`). Sonst musst du keine Einstellungen ändern.

- Auf **app.mietkartei.de** erhältst du das Update automatisch.
- **Docker und NAS** – Sichere vor dem Wechsel deine Datenbank und Dokumente. Starte den neuen Container mit `ghcr.io/oliverhennhoefer/mietkartei:0.26.2` und demselben Volume für `/data`.
- **Eigenes Cloudflare-Konto** – Sichere vor dem Update die D1-Datenbank und die Dokumente in R2. Öffne in deiner GitHub-Kopie **Actions → Update → Run workflow**.

Wenn du von einer älteren Version als 0.26.0 wechselst, beachte auch die [Hinweise zu 0.26.0](https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.26.0), insbesondere zu bestehenden API-Schlüsseln mit Schreibzugriff.

[Anleitung zum Selbsthosten](https://docs.mietkartei.de/selbst-hosten/) · [Änderungen seit 0.26.1](https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.1...v0.26.2)
