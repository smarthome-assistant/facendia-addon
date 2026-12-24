"""Facendia-Dienst: Abgleich der Haushalt-Tabellen zwischen Geräten (Protokoll v1).

Seit 0.2.0 auch Ablage der Produkte (gescannt oder selbst angelegt) und der Preis-Historie
des Haushalts; Produkte holt der Dienst einzeln per Barcode bei Open Food Facts.
Seit 0.3.0 holt er auf Anfrage auch Preise anderer aus Open Prices (eigene Tabelle, kein Abgleich).
Seit 0.4.0 führen Preise das Feld ``storeItemNo`` (Artikelnummer des Ladens vom Kassenbon).
Seit 0.5.0 gibt es eine Weboberfläche für Home-Assistant-Ingress (``ingress.py``, zweiter Server),
und Gesundheitsdaten werden abgeglichen, wenn der Nutzer es einschaltet (``FACENDIA_HEALTH=1``).
Seit 0.6.0 setzt eine Löschmarke an einer Liste bzw. einem Rezept auch Löschmarken an deren Einträge
bzw. Zutaten, und ``POST /api/v1/health/purge`` entfernt alle Gesundheitsdaten physisch.
Seit 0.7.0 lassen sich Gesundheitsdaten nach Person trennen (``FACENDIA_HEALTH_PERSONS`` bzw. Add-on-Option
``gesundheitsdaten_personen``): Spalte ``owner`` in der Ablage, Person aus HA-Benutzer oder eigenem Token.

Start: ``python -m facendia_dienst`` (siehe ``__main__.py``).
"""

__version__ = "0.11.2"
PROTOCOL_VERSION = 1
SERVICE_NAME = "facendia"
