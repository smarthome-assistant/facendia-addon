"""Preise anderer aus Open Prices (Projekt von Open Food Facts, ODbL), je Barcode auf Anfrage.

Der Dienst fragt nur, wenn jemand im Haushalt genau diesen Barcode anfragt
(``POST /api/v1/openprices/barcode/<barcode>``). Gesendet wird nur der Barcode. Die
Schnittstelle filtert nicht nach Land; deshalb werden bis zu ``MAX_PAGES`` Seiten gelesen und
nur Märkte in Deutschland behalten. Die Preise liegen in einer eigenen Tabelle, getrennt von
den Preisen des Haushalts, und nehmen nicht am Abgleich teil. Die Regeln entsprechen
``parseOpenPrices`` in ``android/core/src/main/kotlin/de/facendia/core/preise/OpenPrices.kt``.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

import aiohttp

from .off import USER_AGENT

PAGE_SIZE = 100
MAX_PAGES = 3
URL = (
    "https://prices.openfoodfacts.org/api/v1/prices?product_code={barcode}&type=PRODUCT"
    "&currency=EUR&order_by=-date&size={size}&page={page}"
)
TIMEOUT_SECONDS = 15
MAX_PRICE = 100_000.0
ATTRIBUTION = "Open Prices, © Open Food Facts contributors, Open Database License (ODbL) 1.0"

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class OpenPricesUnavailable(Exception):
    """Open Prices ist nicht erreichbar oder antwortet nicht lesbar."""


def _text(value: Any) -> str | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (str, int, float)):
        return str(value)
    return None


def _number(value: Any) -> float | None:
    text = _text(value)
    if text is None:
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def parse_page(body: str, barcode: str) -> tuple[list[dict[str, Any]], int]:
    """Eine Seite der Antwort -> (brauchbare Preise, Zahl der Seiten).

    Übernommen werden nur Preise dieses Barcodes aus Märkten in Deutschland, in Euro, je
    Packung und nicht als Dublette markiert. Wirft ``OpenPricesUnavailable``, wenn die Antwort
    nicht lesbar ist.
    """
    try:
        root = json.loads(body)
    except ValueError:
        raise OpenPricesUnavailable("Antwort nicht lesbar") from None
    if not isinstance(root, dict) or not isinstance(root.get("items"), list):
        raise OpenPricesUnavailable("Antwort nicht lesbar")
    prices: list[dict[str, Any]] = []
    for item in root["items"]:
        if not isinstance(item, dict):
            continue
        location = item.get("location")
        price_id = item.get("id")
        price = _number(item.get("price"))
        date = _text(item.get("date"))
        if not isinstance(location, dict):
            continue
        if isinstance(price_id, bool) or not isinstance(price_id, int):
            continue
        if price is None or not 0 < price < MAX_PRICE:
            continue
        if date is None or not _DATE.match(date):
            continue
        if _text(item.get("product_code")) != barcode:
            continue
        if _text(item.get("type")) != "PRODUCT" or _text(item.get("currency")) != "EUR":
            continue
        if item.get("price_per") is not None or item.get("duplicate_of") is not None:
            continue
        if (_text(location.get("osm_address_country_code")) or "").upper() != "DE":
            continue
        prices.append(
            {
                "id": price_id,
                "barcode": barcode,
                "priceCents": int(math.floor(price * 100 + 0.5)),
                "discounted": item.get("price_is_discounted") is True,
                "date": date,
                "store": (_text(location.get("osm_brand")) or _text(location.get("osm_name")) or "").strip(),
                "city": (_text(location.get("osm_address_city")) or "").strip(),
                "postcode": (_text(location.get("osm_address_postcode")) or "").strip(),
            }
        )
    pages = root.get("pages")
    if isinstance(pages, bool) or not isinstance(pages, int) or pages < 1:
        pages = 1
    return prices, pages


async def fetch_page(barcode: str, page: int) -> str:
    """Holt die rohe Antwort einer Seite."""
    timeout = aiohttp.ClientTimeout(total=TIMEOUT_SECONDS)
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    url = URL.format(barcode=barcode, size=PAGE_SIZE, page=page)
    try:
        async with aiohttp.ClientSession(timeout=timeout, headers=headers) as session:
            async with session.get(url) as response:
                if response.status != 200:
                    raise OpenPricesUnavailable(f"HTTP {response.status}")
                return await response.text()
    except (aiohttp.ClientError, TimeoutError) as err:
        raise OpenPricesUnavailable(type(err).__name__) from None
