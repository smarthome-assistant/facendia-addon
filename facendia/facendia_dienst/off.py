"""Einzelabruf eines Produkts bei Open Food Facts (offizielle API v2, nur lesend).

Der Dienst holt ein Produkt nur, wenn jemand im Haushalt genau diesen Barcode anfragt
(``POST /api/v1/foods/barcode/<barcode>``). Kein Suchendpunkt, kein Massenabruf. Gesendet
wird nur der Barcode. Die Umrechnung entspricht ``parseOffProdukt`` in
``android/core/src/main/kotlin/de/facendia/core/OffProdukt.kt``; das Ergebnis hat die Felder
der App-Entität ``Food`` (ohne ``useCount``, das bleibt je Gerät).
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

import aiohttp

from . import __version__

OFF_FIELDS = (
    "code,product_name,product_name_de,generic_name,generic_name_de,brands,"
    "serving_quantity,serving_quantity_unit,product_quantity_unit,nutriments"
)
OFF_URL = "https://world.openfoodfacts.org/api/v3/product/{barcode}.json?fields=" + OFF_FIELDS
# Treffer: v3 meldet "success" oder "success_with_warnings" (sonst "failure"), v2 meldete 1.
OFF_STATUS_FOUND = frozenset({"success", "success_with_warnings", "1"})
# Dieselbe Kontaktadresse des Herausgebers wie in der App (OffAbruf.kt); nichts über den Nutzer.
USER_AGENT = (
    f"Facendia-Dienst/{__version__} (de.facendia.dienst; "
    "markus.reza.tain@reza-tain-smart-solutions.de)"
)
SOURCE_OFF = "OFF"
KJ_PER_KCAL = 4.184
TIMEOUT_SECONDS = 15

_BARCODE = re.compile(r"^[0-9]{6,14}$")


class OffUnavailable(Exception):
    """Open Food Facts ist nicht erreichbar oder antwortet nicht lesbar."""


def is_barcode(value: str) -> bool:
    return bool(_BARCODE.match(value))


def food_id(barcode: str) -> str:
    """Kennung eines OFF-Produkts, wie die App sie vergibt."""
    return f"OFF:{barcode}"


def _text(value: Any) -> str | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (str, int, float)):
        return str(value)
    return None


def _number(value: Any) -> float | None:
    """Zahlen kommen als Zahl oder als Text ("39"); alles andere gilt als fehlend."""
    text = _text(value)
    if text is None:
        return None
    try:
        number = float(text.strip().replace(",", "."))
    except ValueError:
        return None
    return number if math.isfinite(number) and number >= 0 else None


_VOLUME_UNITS = frozenset({"ml", "cl", "dl", "l"})


def is_drink(product_unit: Any, serving_unit: Any) -> bool:
    """Getränk = Packungsmenge in ml/cl/l; fehlt sie, zählt die Portionsangabe (wie ``offIstGetraenk`` der App).

    Open Food Facts führt die Werte von Getränken je 100 ml, auch wenn die Felder ``…_100g`` heißen.
    """
    packung = (_text(product_unit) or "").strip().lower()
    if packung:
        return packung in _VOLUME_UNITS
    return (_text(serving_unit) or "").strip().lower() in _VOLUME_UNITS


def parse_product(body: str, barcode: str, now: int) -> dict[str, Any] | None:
    """Antwort von Open Food Facts -> Felder eines ``foods``-Datensatzes je 100 g.

    ``None`` = Open Food Facts kennt den Barcode nicht. Fehlt ein Wert, bleibt er ``None``
    (nie 0). Wirft ``OffUnavailable``, wenn die Antwort nicht lesbar ist.
    """
    try:
        root = json.loads(body)
    except ValueError:
        raise OffUnavailable("Antwort nicht lesbar") from None
    if not isinstance(root, dict):
        raise OffUnavailable("Antwort nicht lesbar")
    if _text(root.get("status")) not in OFF_STATUS_FOUND:
        return None
    product = root.get("product")
    if not isinstance(product, dict):
        return None
    nutriments = product.get("nutriments")
    if not isinstance(nutriments, dict):
        nutriments = {}

    def value(field: str) -> float | None:
        return _number(nutriments.get(field))

    kcal = value("energy-kcal_100g")
    if kcal is None:
        kj = value("energy-kj_100g")
        if kj is None:
            kj = value("energy_100g")
        kcal = None if kj is None else kj / KJ_PER_KCAL
    salt = value("salt_100g")
    if salt is None:
        sodium = value("sodium_100g")
        salt = None if sodium is None else sodium * 2.5
    cholesterol = value("cholesterol_100g")

    name = ""
    for field in ("product_name_de", "product_name", "generic_name_de", "generic_name"):
        candidate = (_text(product.get(field)) or "").strip()
        if candidate:
            name = candidate
            break

    per_ml = is_drink(product.get("product_quantity_unit"), product.get("serving_quantity_unit"))
    portion = _number(product.get("serving_quantity"))
    unit = (_text(product.get("serving_quantity_unit")) or "").strip().lower()
    if portion is None or portion <= 0 or unit != ("ml" if per_ml else "g"):
        portion = None

    return {
        "id": food_id(barcode),
        "source": SOURCE_OFF,
        "name": name or f"Produkt {barcode}",
        "brand": (_text(product.get("brands")) or "").strip(),
        "barcode": barcode,
        "kcal": kcal,
        "proteinG": value("proteins_100g"),
        "fatG": value("fat_100g"),
        "sfaG": value("saturated-fat_100g"),
        "mufaG": value("monounsaturated-fat_100g"),
        "pufaG": value("polyunsaturated-fat_100g"),
        "carbsG": value("carbohydrates_100g"),
        "sugarG": value("sugars_100g"),
        "fiberG": value("fiber_100g"),
        "fiberSolubleG": value("soluble-fiber_100g"),
        "cholesterolMg": None if cholesterol is None else cholesterol * 1000.0,
        "saltG": salt,
        "portionG": portion,
        "perMl": per_ml,
        "blsRefId": None,
        "extra": None,
        "updatedAt": now,
    }


async def fetch_body(barcode: str) -> str | None:
    """Holt die rohe Antwort. ``None`` = Barcode unbekannt (404)."""
    timeout = aiohttp.ClientTimeout(total=TIMEOUT_SECONDS)
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    try:
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            async with session.get(OFF_URL.format(barcode=barcode)) as response:
                if response.status == 404:
                    return None
                if response.status != 200:
                    raise OffUnavailable(f"HTTP {response.status}")
                return await response.text()
    except (aiohttp.ClientError, TimeoutError) as err:
        raise OffUnavailable(type(err).__name__) from None
