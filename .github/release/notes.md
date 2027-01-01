# v0.26.1

## Auswertung und Fristen

Unter **Auswertung → Größte Ausgaben** bleiben die Beträge auch bei langen Buchungstexten sichtbar. Fahre mit der Maus über einen gekürzten Text, um ihn vollständig zu lesen. Das Ringdiagramm nutzt den verfügbaren Platz besser aus. Auf schmalen Bildschirmen steht die Legende unter dem Diagramm.

Unter **Fristen** und **Aufgaben** siehst du auf einen Blick, was überfällig ist oder in den nächsten 14 Tagen fällig wird. Beides ist gelb markiert. Der Hinweis „überfällig seit …“ bleibt sichtbar. Bei der Auswahl von Zeitraum oder Jahr ist **Anzeigen** jetzt so hoch wie das Auswahlfeld ([#691](https://github.com/OliverHennhoefer/mietkartei.de/pull/691)).

## Update-Prüfung beim Selbsthosten

Unter **Einstellungen → Updates** konntest du einen Hinweis auf eine neue Version sehen, obwohl das passende Docker-Image fehlte. Das betraf 0.24.0 und 0.25.0. Künftig erscheint der Hinweis erst, wenn die Version auf app.mietkartei.de läuft, das geprüfte Docker-Image unter `stable` bereitsteht und das Release auf GitHub veröffentlicht ist ([#687](https://github.com/OliverHennhoefer/mietkartei.de/pull/687)).

Wenn du mietkartei in deinem eigenen Cloudflare-Konto betreibst, konnte die Update-Prüfung schon beim Abruf der Versionsliste scheitern. Die App verwendet jetzt eine Einstellung für Weiterleitungen, die Cloudflare unterstützt ([#689](https://github.com/OliverHennhoefer/mietkartei.de/pull/689)).

Die Versionsliste `releases.json` liegt ab dieser Version auch dem GitHub-Release bei. Die App ruft sie standardmäßig weiterhin unter `https://mietkartei.de/releases.json` ab. Eine eigene Adresse oder `UPDATE_CHECK_URL=off` bleibt wirksam.

## Aktualisierung

**Von 0.26.0 auf 0.26.1 ist keine Datenbankmigration nötig.** Du musst keine Einstellungen ändern.

- Auf **app.mietkartei.de** erhältst du das Update automatisch.
- **Docker und NAS** – Sichere vor dem Wechsel deine Datenbank und Dokumente. Starte den neuen Container mit `ghcr.io/oliverhennhoefer/mietkartei:0.26.1` und demselben Volume für `/data`.
- **Eigenes Cloudflare-Konto** – Sichere vor dem Update die D1-Datenbank und die Dokumente in R2. Öffne in deiner GitHub-Kopie **Actions → Update → Run workflow**.

Wenn du von einer älteren Version wechselst, beachte auch die [Hinweise zu 0.26.0](https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v0.26.0), insbesondere zu bestehenden API-Schlüsseln mit Schreibzugriff.

[Anleitung zum Selbsthosten](https://docs.mietkartei.de/selbst-hosten/) · [Änderungen seit 0.26.0](https://github.com/OliverHennhoefer/mietkartei.de/compare/v0.26.0...v0.26.1)
