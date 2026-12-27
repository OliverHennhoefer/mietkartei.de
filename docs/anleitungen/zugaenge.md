---
title: Mitverwalter einladen und Zugänge schützen
description: "Zugriffsrechte in mietkartei vergeben, einen Steuerberater zum Lesen einladen und die Zwei-Faktor-Authentifizierung mit einer Authenticator-App einrichten."
---

# Mitverwalter einladen und Zugänge schützen

Wenn du die Vermietung mit jemandem teilst, kann sich jeder mit seiner eigenen E-Mail-Adresse anmelden. Im **Protokoll** kannst du später nachvollziehen, wer eine Änderung vorgenommen hat.

## Welche Rolle passt?

| Rolle | Was die Person tun kann |
| --- | --- |
| Vermieter | Als Kontoinhaber verwaltest du unter anderem Zugänge, Bankverbindungen, Eigentümerprofile und Eigentumsanteile. Auch der Kontoexport und das Abo liegen bei dir. |
| Mitverwalter | Die Person kann zum Beispiel Mietverträge bearbeiten, Zahlungen zuordnen und Abrechnungen vorbereiten. Die oben genannten Aufgaben des Kontoinhabers bleiben dir vorbehalten. |
| Lesezugriff | Die Person kann zum Beispiel Buchungen nachsehen, aber keine Daten ändern. Eigentümerprofile und Eigentumsanteile bleiben dem Kontoinhaber vorbehalten. |

Braucht die Steuerkanzlei nur die Unterlagen eines Jahres, kannst du ihr auch das [Steuerberaterpaket](steuer.md#steuerberaterpaket-fur-alle-objekte) übergeben. Dafür braucht sie keinen Zugang. Für Mieter gibt es das [Mieterportal](mieterportal.md) je Vertrag.

## Jemanden einladen

1. Öffne über dein Kürzel **Einstellungen → Zugänge**. Diesen Punkt siehst du als Kontoinhaber.
2. Trage unter **Einladen** die E-Mail-Adresse ein, wähle **Mitverwalter** oder **Lesezugriff** und klicke auf **Einladen**.
3. Die eingeladene Person öffnet den Link in der E-Mail und richtet ihren Zugang ein. Der Link gilt sieben Tage.

Pro Konto gibt es fünf Plätze. Du selbst und noch gültige Einladungen zählen mit. Unter **Einladungen** kannst du eine Einladung zurückziehen, um den Platz wieder freizugeben. Du kannst innerhalb von 24 Stunden fünf Einladungen verschicken. Auch ein erneuter Versand zählt.

Bei einer [eigenen Installation](../selbst-hosten.md) prüfe zuerst, ob der Mailversand eingerichtet ist.

## Rechte ändern oder Zugang entfernen

Unter **Personen** wählst du die neue Rolle und bestätigst mit **Ändern**. Über **Entfernen** beendest du den Zugang zum Konto. Die bisherigen Änderungen bleiben im Protokoll nachvollziehbar.

**Konto übergeben** wechselt den Kontoinhaber. Die gewählte Person übernimmt damit auch die Verwaltung der Zugänge und des Abos. Du arbeitest danach als Mitverwalter weiter.

## Zwei-Faktor-Authentifizierung einrichten

Jede Person schützt ihren eigenen Zugang. Bei einer selbst gehosteten Installation muss der Betreiber vorher den [Schlüssel für die Zwei-Faktor-Authentifizierung](../selbst-hosten.md#zwei-faktor-authentifizierung) einrichten.

1. Öffne **Einstellungen → Sicherheit**, gib dein aktuelles Passwort ein und wähle **Authenticator-App einrichten**.
2. Scanne den QR-Code mit deiner Authenticator-App. Alternativ kannst du den Schlüssel von Hand eingeben.
3. Trage den sechsstelligen Code aus der App ein und wähle **Zweiten Faktor aktivieren**. Damit enden deine anderen Sitzungen.
4. Sichere die zehn Wiederherstellungscodes getrennt vom Telefon, bevor du auf **Codes gesichert** klickst. Du siehst sie nur einmal.

## Wenn das Telefon fehlt

Mit einem Wiederherstellungscode kannst du dich auch ohne dein Telefon anmelden. Jeder Code funktioniert einmal. Um den zweiten Faktor anschließend auszuschalten, brauchst du neben dem Passwort einen weiteren gültigen Code.

Unter **Einstellungen → Sicherheit → Neue Wiederherstellungscodes erstellen** kannst du rechtzeitig Ersatz erzeugen. Danach sind alle bisherigen Codes ungültig. Wenn du weder die App noch einen gültigen Code hast, wende dich an den Betreiber deiner Installation.
