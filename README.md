# Facendia Home Assistant Add-on

**Einkaufsliste, Essensplan, Rezepte, Aufgaben und Preis-Historie für den Haushalt. Lokal in Home Assistant, ohne Konto
und ohne Cloud des Anbieters.**

[![Repository zu Home Assistant hinzufügen](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fsmarthome-assistant%2Ffacendia-addon)

![Einkaufsliste mit Symbolen, Mengen und zuletzt gekauften Artikeln](images/einkaufsliste.png)

| Essensplan | Rezepte | Aufgaben |
|---|---|---|
| ![Essensplan für eine Woche](images/essensplan.png) | ![Rezept mit Zutaten und Zubereitung](images/rezept.png) | ![Aufgaben mit Fälligkeit](images/aufgaben.png) |

## Was Facendia kann

- **Einkaufslisten:** beliebig viele, mit Symbolen, Mengen und den zuletzt gekauften Artikeln
- **Rezepte:** Zutaten mit einem Tipp auf die Einkaufsliste setzen
- **Essensplan:** Woche planen und alle Zutaten auf einmal übernehmen
- **Aufgaben:** mit Fälligkeit und Wiederholung
- **Preis-Historie:** was hat der Artikel zuletzt gekostet, und wo?
- **Ernährungstagebuch, Körper- und Laborwerte:** freiwillig, ab Werk ausgeschaltet; reine Aufzeichnung, keine
  medizinische Beratung
- **KI-Zugriff:** freiwillig, ab Werk ausgeschaltet; die KI, die du in Home Assistant eingerichtet hast, kann freigegebene
  Aufzeichnungen lesen, wenn du sie danach fragst
- **In Home Assistant:** mit der [Facendia-Integration](https://github.com/smarthome-assistant/facendia-integration)
  Einkaufslisten und Aufgaben als To-do-Listen, Essensplan als Kalender

## Installation

Voraussetzung ist Home Assistant OS auf amd64 oder aarch64 (zum Beispiel Raspberry Pi 4/5 mit 64 Bit, Home Assistant
Green, Mini-PC).

1. Auf den Knopf oben klicken. Oder in Home Assistant: **Einstellungen → Apps (Add-ons) → App installieren**, Menü oben
   rechts → **Repositories**, dort `https://github.com/smarthome-assistant/facendia-addon` eintragen.
2. **Facendia** installieren und starten.
3. **In Seitenleiste anzeigen** einschalten und Facendia öffnen.

**[Beschreibung](https://reza-tain-smart-solutions.de/facendia/)** ·
**[Hilfe mit Bildern](https://reza-tain-smart-solutions.de/facendia/hilfe/)** ·
**[Dokumentation des Add-ons](facendia/DOCS.md)**

## English

Facendia is a self-hosted household planner for Home Assistant: shopping lists, meal planner, recipes, to-dos and price
history. Everything stays on your own Home Assistant, with no account and no vendor cloud. Install it with the button
above. **The user interface is currently available in German only.**

## Fragen und Fehler

Bitte als [Issue](https://github.com/smarthome-assistant/facendia-addon/issues). Issues sind öffentlich: Schreib keine
Token und keine Gesundheitsdaten hinein. Sicherheitslücken bitte nicht als Issue, sondern über
[Security → Report a vulnerability](https://github.com/smarthome-assistant/facendia-addon/security/advisories/new).

## Lizenz

Copyright (c) 2026 Markus Reza Tain - Smart Solutions. Ab Version 0.11.4 freie Software unter der
[GNU Affero General Public License, Version 3](LICENSE) (AGPL-3.0-only): Du darfst Facendia nutzen, ändern und
weitergeben. Wer eine geänderte Fassung weitergibt oder anderen über ein Netzwerk anbietet, muss deren Quellcode unter
derselben Lizenz bereitstellen. Lizenzen fremder Bestandteile stehen in [THIRD_PARTY.md](THIRD_PARTY.md).

Facendia dient der Organisation des Haushalts und eigenen Aufzeichnungen, stellt keine Diagnose und ersetzt keine
ärztliche Beratung.

Anbieter: Markus Reza Tain - Smart Solutions · [Impressum](https://reza-tain-smart-solutions.de/impressum/)
