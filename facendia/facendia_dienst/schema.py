"""Tabellen-Whitelist und Feldzuordnung der Komfort-Endpunkte.

DIES IST DIE EINZIGE STELLE, an der der Dienst Feldnamen der App kennt.
Quelle der Wahrheit ist ``android/app/src/main/java/de/facendia/app/data/Entities.kt``;
weicht die Entität ab, wird nur diese Datei angepasst.

Der Abgleich (``/api/v1/sync``) selbst kennt keine Felder: Er speichert ``data``
unverändert als JSON.
"""

from __future__ import annotations

import datetime
import math
import re
from dataclasses import dataclass
from typing import Any

# --- Datenklassen (bauplan.md, Abschnitt 3) -------------------------------

SYNC_TABLES: frozenset[str] = frozenset(
    {
        "shopping_lists",
        "list_items",
        "todos",
        "recipes",
        "recipe_ingredients",
        "meal_plan",
        # Stammdaten des Haushalts: Produkte, die jemand gescannt oder
        # selbst angelegt hat (nie der mitgelieferte BLS), und die Preis-Historie.
        "foods",
        "price_entries",
    }
)

# Gesundheitstabellen: werden nur abgeglichen, wenn der Nutzer es im Add-on einschaltet
# (Option „gesundheitsdaten“, seit 0.5.0); sonst abgelehnt und nie ausgegeben.
HEALTH_TABLES: frozenset[str] = frozenset(
    {"diary_entries", "body_measurements", "lab_values", "targets"}
)

LISTS_TABLE = "shopping_lists"
ITEMS_TABLE = "list_items"
RECIPES_TABLE = "recipes"
INGREDIENTS_TABLE = "recipe_ingredients"
INGREDIENT_RECIPE_REF = "recipeId"

# Kaskadierendes Löschen (seit 0.6.0): Bekommt ein Datensatz der linken Tabelle eine Löschmarke,
# bekommen seine Kinder (Tabelle, Verweisfeld in ``data``) im Dienst ebenfalls eine – egal ob die
# Löschung über den Abgleich, die Komfort-Endpunkte oder die Weboberfläche kommt.
# Mit Absicht NICHT kaskadiert werden Verweise, deren Datensatz ohne Ziel weiter Sinn ergibt:
# ``meal_plan.recipeId`` (Plan-Eintrag bleibt, die Anzeige fällt auf ``text`` bzw. „Rezept nicht mehr
# vorhanden“ zurück), ``list_items.recipeId`` (Eintrag bleibt auf der Liste), ``todos.listItemId`` und
# ``diary_entries.recipeId`` (Gesundheitsdaten fasst der Dienst nie von sich aus an).
CASCADE_DELETE: dict[str, tuple[tuple[str, str], ...]] = {
    LISTS_TABLE: ((ITEMS_TABLE, "listId"),),
    RECIPES_TABLE: ((INGREDIENTS_TABLE, INGREDIENT_RECIPE_REF),),
}

# --- Feldnamen im Umschlag und in ``data`` --------------------------------

F_ID = "id"
F_UPDATED_AT = "updatedAt"
F_DELETED = "deleted"
F_SORT_ORDER = "sortOrder"

# Eintrag -> Liste
ITEM_LIST_REF = "listId"
ITEM_NAME = "name"
ITEM_CHECKED = "checked"
ITEM_CHECKED_AT = "checkedAt"

# Wert von ``checkedAt`` bei nicht abgehakten Einträgen (Annahme: ``Long?`` in Kotlin).
UNCHECKED_AT: Any = None

# Vorgabewerte in der Reihenfolge der Entität.
LIST_DEFAULTS: dict[str, Any] = {
    F_ID: "",
    "name": "",
    "store": "",
    F_SORT_ORDER: 0,
    F_UPDATED_AT: 0,
    F_DELETED: False,
}

ITEM_DEFAULTS: dict[str, Any] = {
    F_ID: "",
    ITEM_LIST_REF: "",
    ITEM_NAME: "",
    "quantity": "",
    "note": "",
    "category": "",
    "symbol": "",
    ITEM_CHECKED: False,
    ITEM_CHECKED_AT: UNCHECKED_AT,
    F_SORT_ORDER: 0,
    F_UPDATED_AT: 0,
    F_DELETED: False,
}

# Felder, die über POST/PATCH der Komfort-Endpunkte gesetzt werden dürfen, mit Typ.
ITEM_WRITABLE: dict[str, type] = {
    ITEM_NAME: str,
    "quantity": str,
    "note": str,
    "category": str,
    "symbol": str,
    ITEM_CHECKED: bool,
    F_SORT_ORDER: int,
}

MAX_TEXT_LENGTH = 500

# --- Lebensmittel und Preise ------------------------------------------------

FOODS_TABLE = "foods"
PRICES_TABLE = "price_entries"
FOOD_BARCODE = "barcode"
FOOD_BLS_REF = "blsRefId"

# ``useCount`` fehlt mit Absicht: Wie oft jemand ein Lebensmittel isst, bleibt auf dem Gerät.
FOOD_DEFAULTS: dict[str, Any] = {
    F_ID: "",
    "source": "",
    "name": "",
    "brand": "",
    FOOD_BARCODE: None,
    "kcal": None,
    "proteinG": None,
    "fatG": None,
    "sfaG": None,
    "mufaG": None,
    "pufaG": None,
    "carbsG": None,
    "sugarG": None,
    "fiberG": None,
    "fiberSolubleG": None,
    "cholesterolMg": None,
    "saltG": None,
    "portionG": None,
    # Getränk (seit 0.8.3 / App-DB 9): Werte je 100 ml, Portion in ml.
    "perMl": False,
    FOOD_BLS_REF: None,
    "extra": None,
    F_UPDATED_AT: 0,
    F_DELETED: False,
}

PRICE_DEFAULTS: dict[str, Any] = {
    F_ID: "",
    "name": "",
    "barcode": None,
    "store": "",
    "storeItemNo": "",
    "priceCents": 0,
    "quantity": None,
    "unit": "",
    "date": "",
    F_UPDATED_AT: 0,
    F_DELETED: False,
}

PRICE_UNITS: frozenset[str] = frozenset({"", "g", "kg", "ml", "l", "Stück"})
MAX_PRICE_CENTS = 10_000_000


def _price_text(fields: dict[str, Any], key: str, *, required: bool = False) -> str:
    value = fields.get(key, "")
    if not isinstance(value, str):
        raise FieldError(f"Feld {key!r} hat den falschen Typ.")
    value = value.strip()
    if len(value) > MAX_TEXT_LENGTH:
        raise FieldError(f"Feld {key!r} ist zu lang.")
    if required and not value:
        raise FieldError(f"Feld {key!r} fehlt.")
    return value


def new_price(price_id: str, fields: Any, now: int) -> dict[str, Any]:
    """Prüft die Felder aus ``POST /prices`` und baut einen Preis, wie ihn die App erwartet."""
    if not isinstance(fields, dict):
        raise FieldError("Der Inhalt muss ein JSON-Objekt sein.")
    unknown = set(fields) - {"name", "barcode", "store", "storeItemNo", "priceCents", "quantity", "unit", "date"}
    if unknown:
        raise FieldError(f"Unbekanntes Feld: {sorted(unknown)[0]!r}")
    cents = fields.get("priceCents")
    if isinstance(cents, bool) or not isinstance(cents, int) or not 0 <= cents <= MAX_PRICE_CENTS:
        raise FieldError("Feld 'priceCents' fehlt oder ist ungültig.")
    quantity = fields.get("quantity")
    if quantity is not None:
        if isinstance(quantity, bool) or not isinstance(quantity, (int, float)) or quantity <= 0:
            raise FieldError("Feld 'quantity' muss eine positive Zahl sein.")
        quantity = float(quantity)
    unit = _price_text(fields, "unit")
    if unit not in PRICE_UNITS:
        raise FieldError("Feld 'unit' ist unbekannt.")
    date = _price_text(fields, "date", required=True)
    try:
        if len(date) != 10:
            raise ValueError
        datetime.date.fromisoformat(date)
    except ValueError:
        raise FieldError("Feld 'date' muss ein Datum der Form JJJJ-MM-TT sein.") from None
    barcode = fields.get("barcode")
    if barcode is not None:
        if not isinstance(barcode, str) or not barcode.strip().isdigit() or len(barcode.strip()) > 14:
            raise FieldError("Feld 'barcode' ist ungültig.")
        barcode = barcode.strip()
    item_no = _price_text(fields, "storeItemNo")
    if item_no and (not item_no.isdigit() or len(item_no) > 14):
        raise FieldError("Feld 'storeItemNo' ist ungültig.")
    return {
        F_ID: price_id,
        "name": _price_text(fields, "name", required=True),
        "barcode": barcode,
        "store": _price_text(fields, "store"),
        "storeItemNo": item_no,
        "priceCents": cents,
        "quantity": quantity,
        "unit": unit,
        "date": date,
        F_UPDATED_AT: now,
        F_DELETED: False,
    }


def view_food(record: dict[str, Any]) -> dict[str, Any]:
    return view(FOOD_DEFAULTS, record)


def view_price(record: dict[str, Any]) -> dict[str, Any]:
    return view(PRICE_DEFAULTS, record)


class FieldError(ValueError):
    """Ungültige Eingabe an einem Komfort-Endpunkt."""


def validate_item_fields(fields: Any, *, require_name: bool) -> dict[str, Any]:
    """Prüft die Felder aus POST/PATCH und gibt sie bereinigt zurück."""
    if not isinstance(fields, dict):
        raise FieldError("Der Inhalt muss ein JSON-Objekt sein.")
    clean: dict[str, Any] = {}
    for key, value in fields.items():
        expected = ITEM_WRITABLE.get(key)
        if expected is None:
            raise FieldError(f"Unbekanntes oder nicht änderbares Feld: {key!r}")
        # bool ist in Python ein int; deshalb getrennt prüfen.
        if expected is int and isinstance(value, bool):
            raise FieldError(f"Feld {key!r} muss eine ganze Zahl sein.")
        if not isinstance(value, expected):
            raise FieldError(f"Feld {key!r} hat den falschen Typ.")
        if expected is str:
            value = value.strip() if key == ITEM_NAME else value
            if len(value) > MAX_TEXT_LENGTH:
                raise FieldError(f"Feld {key!r} ist zu lang.")
        clean[key] = value
    if require_name and ITEM_NAME not in clean:
        raise FieldError(f"Feld {ITEM_NAME!r} fehlt.")
    if ITEM_NAME in clean and not clean[ITEM_NAME]:
        raise FieldError(f"Feld {ITEM_NAME!r} darf nicht leer sein.")
    return clean


def _apply_checked(data: dict[str, Any], fields: dict[str, Any], now: int) -> None:
    """Hält ``checkedAt`` passend zu ``checked``."""
    if ITEM_CHECKED not in fields:
        return
    was_checked = bool(data.get(ITEM_CHECKED))
    if fields[ITEM_CHECKED] and not was_checked:
        data[ITEM_CHECKED_AT] = now
    elif not fields[ITEM_CHECKED]:
        data[ITEM_CHECKED_AT] = UNCHECKED_AT


def new_item(
    item_id: str, list_id: str, fields: dict[str, Any], now: int, sort_order: int
) -> dict[str, Any]:
    """Baut einen vollständigen Eintrag, wie ihn die App erwartet."""
    data = dict(ITEM_DEFAULTS)
    data[F_ID] = item_id
    data[ITEM_LIST_REF] = list_id
    data[F_SORT_ORDER] = sort_order
    _apply_checked(data, fields, now)
    data.update(fields)
    data[F_UPDATED_AT] = now
    data[F_DELETED] = False
    return data


def patched_item(
    current: dict[str, Any], fields: dict[str, Any], now: int
) -> dict[str, Any]:
    """Wendet eine Teiländerung auf einen vorhandenen Eintrag an."""
    data = {**ITEM_DEFAULTS, **current}
    _apply_checked(data, fields, now)
    data.update(fields)
    data[F_UPDATED_AT] = now
    data[F_DELETED] = False
    return data


def deleted_record(current: dict[str, Any], now: int) -> dict[str, Any]:
    """Setzt die Löschmarke in ``data`` (der Umschlag wird vom Speicher gesetzt)."""
    data = dict(current)
    data[F_UPDATED_AT] = now
    data[F_DELETED] = True
    return data


def view(defaults: dict[str, Any], record: dict[str, Any]) -> dict[str, Any]:
    """Ausgabeform der Komfort-Endpunkte: Vorgaben + ``data``, Umschlag gewinnt."""
    out = {**defaults, **(record.get("data") or {})}
    out[F_ID] = record["id"]
    out[F_UPDATED_AT] = record["updatedAt"]
    out[F_DELETED] = record["deleted"]
    return out


def view_list(record: dict[str, Any]) -> dict[str, Any]:
    return view(LIST_DEFAULTS, record)


def view_item(record: dict[str, Any]) -> dict[str, Any]:
    return view(ITEM_DEFAULTS, record)


def sort_key(entry: dict[str, Any]) -> tuple[int, str]:
    order = entry.get(F_SORT_ORDER)
    if isinstance(order, bool) or not isinstance(order, int):
        order = 0
    return (order, str(entry.get("name", "")).casefold())


# --- Weboberfläche (Ingress, seit 0.5.0) -------------------------------------
#
# Je Tabelle alle Felder der Entität mit Typ, Vorgabe und ob ``null`` erlaubt ist (Kotlin ``?``).
# ``writable=False``: der Dienst setzt das Feld selbst (z. B. ``checkedAt``); kommt es im Inhalt
# einer Änderung mit, wird es übergangen. Geräte-interne Felder (``dirty``, ``useCount``,
# ``changedAt``) stehen hier nicht und werden abgelehnt.

TARGETS_TABLE = "targets"
TARGET_KEY = "key"
TODO_DONE = "done"
TODO_DONE_AT = "doneAt"
UI_ENVELOPE: frozenset[str] = frozenset({F_ID, F_UPDATED_AT, F_DELETED})
DEVICE_ONLY_FIELDS: frozenset[str] = frozenset({"dirty", "useCount", "changedAt"})
LONG_TEXT_LENGTH = 20_000
SLOTS: frozenset[str] = frozenset({"FRUEH", "MITTAG", "ABEND", "SNACK"})
REPEATS: frozenset[str] = frozenset({"", "DAILY", "WEEKLY", "MONTHLY"})
MAX_ABS_NUMBER = 1e15
_UI_ID = re.compile(r"[A-Za-z0-9._:-]{1,100}")
FOOD_OWN_SOURCE = "EIGEN"
FOOD_OWN_PREFIX = "EIGEN:"


@dataclass(frozen=True)
class Field:
    kind: type  # str, int, float oder bool
    default: Any
    nullable: bool = False
    writable: bool = True
    required: bool = False  # bei neuem Datensatz Pflicht, Text nie leer
    max_len: int = MAX_TEXT_LENGTH
    choices: frozenset[str] | None = None
    date: bool = False  # Text der Form JJJJ-MM-TT


def _text(default: str = "", **kw: Any) -> Field:
    return Field(str, default, **kw)


def _opt_text(**kw: Any) -> Field:
    return Field(str, None, nullable=True, **kw)


def _num(default: float | None = None, **kw: Any) -> Field:
    return Field(float, default, nullable=default is None, **kw)


def _int(default: int | None = None, **kw: Any) -> Field:
    return Field(int, default, nullable=default is None, **kw)


def _bool(default: bool = False, **kw: Any) -> Field:
    return Field(bool, default, **kw)


_DIARY_NUTRIENTS = (
    "kcal", "proteinG", "fatG", "sfaG", "carbsG", "sugarG", "fiberG", "fiberSolubleG", "cholesterolMg", "saltG",
)
_FOOD_NUMBERS = (
    "kcal", "proteinG", "fatG", "sfaG", "mufaG", "pufaG", "carbsG", "sugarG", "fiberG", "fiberSolubleG",
    "cholesterolMg", "saltG", "portionG",
)

UI_FIELDS: dict[str, dict[str, Field]] = {
    LISTS_TABLE: {
        "name": _text(required=True),
        "store": _text(),
        F_SORT_ORDER: _int(0),
    },
    ITEMS_TABLE: {
        ITEM_LIST_REF: _text(required=True),
        ITEM_NAME: _text(required=True),
        "quantity": _text(),
        "note": _text(),
        "category": _text(),
        "symbol": _text(),
        ITEM_CHECKED: _bool(),
        ITEM_CHECKED_AT: _int(writable=False),
        F_SORT_ORDER: _int(0),
        "recipeId": _opt_text(),
        # Kochtag ("YYYY-MM-DD", seit 0.6.1 / App-DB 8): an welchem Tag der Artikel zum Kochen gebraucht wird.
        "useDate": _opt_text(date=True),
    },
    "todos": {
        "title": _text(required=True),
        "note": _text(),
        "dueAt": _int(),
        "remindAt": _int(),
        "repeat": _text(choices=REPEATS),
        TODO_DONE: _bool(),
        TODO_DONE_AT: _int(writable=False),
        "listItemId": _opt_text(),
    },
    "recipes": {
        "title": _text(required=True),
        "servings": _num(2.0),
        "sourceUrl": _text(max_len=2000),
        "instructions": _text(max_len=LONG_TEXT_LENGTH),
        "notes": _text(max_len=LONG_TEXT_LENGTH),
        "totalMinutes": _int(),
    },
    "recipe_ingredients": {
        "recipeId": _text(required=True),
        "text": _text(required=True),
        "amount": _num(),
        "unit": _text(),
        "name": _text(),
        "foodId": _opt_text(),
        "grams": _num(),
        F_SORT_ORDER: _int(0),
    },
    "meal_plan": {
        "date": _text(required=True, date=True),
        "slot": _text(required=True, choices=SLOTS),
        "recipeId": _opt_text(),
        "text": _text(),
        "servings": _num(2.0),
    },
    # Nur eigene Lebensmittel (``source`` = EIGEN, Kennung ``EIGEN:…``) sind in der Weboberfläche änderbar.
    FOODS_TABLE: {
        "source": _text(writable=False),
        "name": _text(required=True),
        "brand": _text(),
        FOOD_BARCODE: _opt_text(),
        **{key: _num() for key in _FOOD_NUMBERS},
        "perMl": _bool(),
        FOOD_BLS_REF: _opt_text(writable=False),
        "extra": _opt_text(writable=False),
    },
    # Preise prüft ``new_price``; die Liste dient nur der Vorgabe und der Ausgabe.
    PRICES_TABLE: {
        "name": _text(required=True),
        "barcode": _opt_text(),
        "store": _text(),
        "storeItemNo": _text(),
        "priceCents": _int(0, required=True),
        "quantity": _num(),
        "unit": _text(),
        "date": _text(required=True, date=True),
    },
    # --- Gesundheit (nur mit eingeschalteter Option „gesundheitsdaten“) ---
    "diary_entries": {
        "date": _text(required=True, date=True),
        "meal": _text(required=True, choices=SLOTS),
        "name": _text(required=True),
        "grams": _num(0.0, required=True),
        "foodId": _opt_text(),
        "recipeId": _opt_text(),
        **{key: _num() for key in _DIARY_NUTRIENTS},
        "extra": _opt_text(),
    },
    "body_measurements": {
        "type": _text(required=True),
        "value": _num(0.0, required=True),
        "unit": _text(),
        "at": _int(0, required=True),
        "source": _text("EINGABE"),
    },
    "lab_values": {
        "type": _text(required=True),
        "value": _num(0.0, required=True),
        "unit": _text(),
        "date": _text(required=True, date=True),
        "note": _text(),
        "refRange": _text(),
        "source": _text(),
        "importedAt": _int(writable=False),
    },
    # Zielwerte: Kennung des Datensatzes = ``key`` (z. B. "LDL"); ``key`` setzt der Dienst aus der Adresse.
    TARGETS_TABLE: {
        TARGET_KEY: _text(writable=False),
        "value": _num(0.0, required=True),
        "unit": _text(),
    },
}


def ui_defaults(table: str) -> dict[str, Any]:
    """Vorgaben einer Tabelle in der Reihenfolge der Entität, mit Umschlag."""
    out: dict[str, Any] = {F_ID: ""}
    out.update({key: spec.default for key, spec in UI_FIELDS[table].items()})
    out[F_UPDATED_AT] = 0
    out[F_DELETED] = False
    return out


def ui_view(table: str, record: dict[str, Any]) -> dict[str, Any]:
    """Ausgabe für die Weboberfläche: wie ``view``, ohne Geräte-interne Felder."""
    out = view(ui_defaults(table), record)
    for key in DEVICE_ONLY_FIELDS:
        out.pop(key, None)
    return out


def valid_ui_id(record_id: str) -> bool:
    return _UI_ID.fullmatch(record_id) is not None


def _valid_date(value: str) -> bool:
    if len(value) != 10:
        return False
    try:
        datetime.date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _strip_envelope(record_id: str, fields: Any) -> dict[str, Any]:
    """Übergeht den Umschlag (setzt der Dienst) und lehnt Geräte-interne Felder ab."""
    if not isinstance(fields, dict):
        raise FieldError("Der Inhalt muss ein JSON-Objekt sein.")
    out: dict[str, Any] = {}
    for key, value in fields.items():
        if key in UI_ENVELOPE:
            if key == F_ID and value != record_id:
                raise FieldError("Feld 'id' passt nicht zur Adresse.")
            continue
        if key in DEVICE_ONLY_FIELDS:
            raise FieldError(f"Feld {key!r} bleibt auf dem Gerät und wird nicht angenommen.")
        out[key] = value
    return out


def validate_ui_fields(table: str, record_id: str, fields: Any, *, is_new: bool) -> dict[str, Any]:
    """Prüft eine Teiländerung aus der Weboberfläche. Fehlermeldungen nennen nie Werte."""
    specs = UI_FIELDS[table]
    clean: dict[str, Any] = {}
    for key, value in _strip_envelope(record_id, fields).items():
        spec = specs.get(key)
        if spec is None:
            raise FieldError(f"Unbekanntes Feld: {key!r}")
        if not spec.writable:
            continue  # setzt der Dienst selbst
        if value is None:
            if not spec.nullable:
                raise FieldError(f"Feld {key!r} darf nicht leer sein.")
            clean[key] = None
            continue
        if spec.kind is bool:
            ok = isinstance(value, bool)
        elif spec.kind is int:
            ok = isinstance(value, int) and not isinstance(value, bool)
        elif spec.kind is float:
            ok = isinstance(value, (int, float)) and not isinstance(value, bool)
        else:
            ok = isinstance(value, str)
        if not ok:
            raise FieldError(f"Feld {key!r} hat den falschen Typ.")
        if spec.kind in (int, float):
            if not math.isfinite(value) or abs(value) > MAX_ABS_NUMBER:
                raise FieldError(f"Feld {key!r} liegt außerhalb des erlaubten Bereichs.")
            if spec.kind is float:
                value = float(value)
        if spec.kind is str:
            if len(value) > spec.max_len:
                raise FieldError(f"Feld {key!r} ist zu lang.")
            if spec.required and not value.strip():
                raise FieldError(f"Feld {key!r} darf nicht leer sein.")
            if spec.choices is not None and value not in spec.choices:
                raise FieldError(f"Feld {key!r} hat einen unbekannten Wert.")
            if spec.date and not _valid_date(value):
                raise FieldError(f"Feld {key!r} muss ein Datum der Form JJJJ-MM-TT sein.")
        clean[key] = value
    if is_new:
        for key, spec in specs.items():
            if spec.required and spec.writable and key not in clean:
                raise FieldError(f"Feld {key!r} fehlt.")
    if table == FOODS_TABLE and clean.get(FOOD_BARCODE) is not None:
        barcode = clean[FOOD_BARCODE].strip()
        if not barcode.isdigit() or not 6 <= len(barcode) <= 14:
            raise FieldError("Feld 'barcode' ist ungültig.")
        clean[FOOD_BARCODE] = barcode
    return clean


def _apply_done(data: dict[str, Any], fields: dict[str, Any], now: int) -> None:
    """Hält ``doneAt`` passend zu ``done`` (wie ``checkedAt`` bei Einträgen)."""
    if TODO_DONE not in fields:
        return
    if fields[TODO_DONE] and not bool(data.get(TODO_DONE)):
        data[TODO_DONE_AT] = now
    elif not fields[TODO_DONE]:
        data[TODO_DONE_AT] = None


def ui_record(
    table: str, record_id: str, current: dict[str, Any] | None, fields: dict[str, Any], now: int
) -> dict[str, Any]:
    """Baut ``data`` nach einer Teiländerung: vorhandenes ``data`` (sonst Vorgaben) + Felder.

    Unbekannte Felder einer neueren App im vorhandenen ``data`` bleiben erhalten.
    """
    data = {**ui_defaults(table), **(current or {})}
    for key in DEVICE_ONLY_FIELDS:
        data.pop(key, None)
    if table == ITEMS_TABLE:
        _apply_checked(data, fields, now)
    elif table == "todos":
        _apply_done(data, fields, now)
    data.update(fields)
    if table == TARGETS_TABLE:
        data[TARGET_KEY] = record_id
    if table == FOODS_TABLE:
        data["source"] = FOOD_OWN_SOURCE
    data[F_ID] = record_id
    data[F_UPDATED_AT] = now
    data[F_DELETED] = False
    return data


def ui_price(record_id: str, current: dict[str, Any] | None, fields: Any, now: int) -> dict[str, Any]:
    """Preis aus der Weboberfläche: neue und geänderte Preise laufen durch ``new_price``."""
    incoming = _strip_envelope(record_id, fields)
    merged: dict[str, Any] = {}
    if current is not None:
        for key in UI_FIELDS[PRICES_TABLE]:
            value = current.get(key)
            # ``new_price`` erwartet Texte; ein fehlender Text der App gilt als Vorgabe.
            if value is not None or key in ("barcode", "quantity"):
                merged[key] = value
    merged.update(incoming)
    data = new_price(record_id, merged, now)
    if current is not None:
        data = {**{k: v for k, v in current.items() if k not in DEVICE_ONLY_FIELDS}, **data}
    return data
