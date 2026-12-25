"""HTTP-Schicht des Dienstes (aiohttp), Abgleich-Protokoll v1."""

from __future__ import annotations

import datetime
import hmac
import json
import logging
import traceback
import uuid
from typing import Any, Awaitable, Callable

from aiohttp import web

from . import PROTOCOL_VERSION, SERVICE_NAME, __version__, ki, off, openprices, schema
from .config import Config, Person
from .store import Store, now_ms

_LOG = logging.getLogger(__name__)

API = "/api/v1"
PING_PATH = f"{API}/ping"
MAX_ID_LENGTH = 100

# Holt die rohe Antwort von Open Food Facts zu einem Barcode (None = unbekannt); in Tests ersetzbar.
OffFetch = Callable[[str], Awaitable["str | None"]]

STORE_KEY: web.AppKey[Store] = web.AppKey("store", Store)
CONFIG_KEY: web.AppKey[Config] = web.AppKey("config", Config)
OFF_FETCH_KEY: web.AppKey[Any] = web.AppKey("off_fetch")
# Holt eine Seite der Antwort von Open Prices zu (Barcode, Seite); in Tests ersetzbar.
OpenPricesFetch = Callable[[str, int], Awaitable[str]]
OPEN_PRICES_FETCH_KEY: web.AppKey[Any] = web.AppKey("open_prices_fetch")

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _json(payload: Any, status: int = 200) -> web.Response:
    return web.json_response(
        payload, status=status, dumps=lambda obj: json.dumps(obj, ensure_ascii=False)
    )


def _error(status: int, code: str, message: str) -> web.Response:
    return _json({"error": code, "message": message}, status)


# --- Middlewares -------------------------------------------------------------


@web.middleware
async def error_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
    try:
        return await handler(request)
    except ApiError as err:
        return _error(err.status, err.code, err.message)
    except schema.FieldError as err:
        return _error(400, "invalid_field", str(err))
    except web.HTTPRequestEntityTooLarge:
        # Der Rest der zu großen Anfrage liegt noch auf der Leitung. Bliebe die Verbindung offen, läse der
        # Server ihn als nächste Anfrage und antwortete dem Gerät darauf mit 400 – deshalb Verbindung schließen.
        antwort = _error(413, "too_large", "Die Anfrage ist zu groß.")
        antwort.force_close()
        return antwort
    except web.HTTPException as err:
        if err.status >= 400:
            return _error(err.status, "http_error", err.reason or "Fehler")
        raise
    except Exception as err:  # noqa: BLE001 - keine Einzelheiten nach außen
        # Nur Art und Ort des Fehlers, nie die Meldung: sie könnte Inhalte (auch Gesundheitswerte) enthalten.
        _LOG.error(
            "Unerwarteter Fehler %s bei %s %s\n%s",
            type(err).__name__,
            request.method,
            request.path,
            "".join(traceback.format_tb(err.__traceback__)),
        )
        return _error(500, "internal", "Interner Fehler.")


# Anmeldename des Home-Assistant-Benutzers; setzt die Integration beim Weiterleiten
# (``/api/facendia/…``). Gilt nur zusammen mit dem Haupt-Token, den nur die Integration und der
# Hauptnutzer haben – mit dem eigenen Token einer Person wird er übergangen.
HEADER_HA_USER = "X-Facendia-Ha-User"

# Ergebnis der Anmeldung je Anfrage: (angemeldet, Person oder None). ``web.RequestKey`` gibt es erst
# in neueren aiohttp-Fassungen; das Add-on verlangt nur ``aiohttp>=3.9``.
_AUTH_KEY: Any = (
    web.RequestKey("facendia_auth", tuple) if hasattr(web, "RequestKey") else "facendia_auth"
)


def _identify(config: Config, request: web.Request) -> tuple[bool, Person | None]:
    """Prüft den Token (zeitkonstant) und ermittelt die Person. Der Kopf wird nie protokolliert."""
    given = request.headers.get("Authorization", "").encode("utf-8")
    if hmac.compare_digest(given, f"Bearer {config.token}".encode("utf-8")):
        if config.separate:
            return True, config.person_for_user(request.headers.get(HEADER_HA_USER))
        return True, None
    found: Person | None = None
    for person in config.persons:
        # Alle Personen vergleichen (nicht beim ersten Treffer aufhören): gleiche Laufzeit.
        if person.token and hmac.compare_digest(given, f"Bearer {person.token}".encode("utf-8")):
            found = person
    return (True, found) if found is not None else (False, None)


def request_person(request: web.Request) -> Person | None:
    """Person der Anfrage (nur bei Trennung nach Personen, sonst None)."""
    return request.get(_AUTH_KEY, (False, None))[1]


def health_allowed(request: web.Request) -> bool:
    """Gesundheitsdaten für diese Anfrage: Option an und – bei Trennung – eine Person erkannt."""
    config = request.app[CONFIG_KEY]
    if not config.health:
        return False
    return not config.separate or request_person(request) is not None


def request_owner(request: web.Request) -> str:
    """Besitzer der Gesundheitsdaten dieser Anfrage in der Ablage (``''`` ohne Trennung)."""
    person = request_person(request)
    return person.key if person is not None else ""


def make_auth_middleware(config: Config) -> Any:
    @web.middleware
    async def auth_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
        ok, person = _identify(config, request)
        if request.path == PING_PATH and request.method in ("GET", "HEAD"):
            # Ping geht immer; mit gültigem Token meldet er auch die Person.
            request[_AUTH_KEY] = (ok, person)
            return await handler(request)
        if not ok:
            response = _error(401, "unauthorized", "Token fehlt oder ist falsch.")
            response.headers["WWW-Authenticate"] = 'Bearer realm="facendia"'
            return response
        request[_AUTH_KEY] = (ok, person)
        return await handler(request)

    return auth_middleware


# --- Eingabeprüfung ------------------------------------------------------------


async def _read_json(request: web.Request) -> Any:
    try:
        return json.loads(await request.read())
    except (ValueError, UnicodeDecodeError):
        raise ApiError(400, "invalid_json", "Der Inhalt ist kein gültiges JSON.") from None


def _check_table(table: Any, health: bool) -> str:
    if not isinstance(table, str):
        raise ApiError(400, "invalid_change", "Feld 'table' fehlt.")
    if table in schema.HEALTH_TABLES:
        if health:
            return table
        raise ApiError(
            400,
            "table_forbidden",
            f"Die Tabelle '{table}' enthält Gesundheitsdaten. Das Add-on nimmt sie nur an, "
            "wenn die Option 'gesundheitsdaten' eingeschaltet ist und – bei Trennung nach "
            "Personen – der Zugang einer Person zugeordnet ist.",
        )
    if table not in schema.SYNC_TABLES:
        raise ApiError(400, "table_unknown", "Unbekannte Tabelle.")
    return table


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _check_change(change: Any, health: bool) -> dict[str, Any]:
    if not isinstance(change, dict):
        raise ApiError(400, "invalid_change", "Jede Änderung muss ein JSON-Objekt sein.")
    table = _check_table(change.get("table"), health)
    record_id = change.get("id")
    if not isinstance(record_id, str) or not 0 < len(record_id) <= MAX_ID_LENGTH:
        raise ApiError(400, "invalid_change", "Feld 'id' fehlt oder ist ungültig.")
    updated_at = change.get("updatedAt")
    if not _is_int(updated_at) or updated_at < 0:
        raise ApiError(400, "invalid_change", "Feld 'updatedAt' fehlt oder ist ungültig.")
    deleted = change.get("deleted", False)
    if not isinstance(deleted, bool):
        raise ApiError(400, "invalid_change", "Feld 'deleted' muss true oder false sein.")
    data = change.get("data")
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ApiError(400, "invalid_change", "Feld 'data' muss ein JSON-Objekt sein.")
    # Zielwerte: die Kennung des Datensatzes ist der Schlüssel des Ziels.
    if table == schema.TARGETS_TABLE and data.get(schema.TARGET_KEY, record_id) != record_id:
        raise ApiError(400, "invalid_change", "Bei 'targets' muss 'id' gleich 'data.key' sein.")
    return {
        "table": table,
        "id": record_id,
        "updatedAt": updated_at,
        "deleted": deleted,
        "data": data,
    }


# --- Handler -------------------------------------------------------------------


async def ping(request: web.Request) -> web.Response:
    config = request.app[CONFIG_KEY]
    person = request_person(request)
    return _json(
        {
            "name": SERVICE_NAME,
            "version": __version__,
            "protocol": PROTOCOL_VERSION,
            # Feste Kennung dieser Ablage (seit 0.8.3); ändert sie sich, beginnt die App von vorn.
            "instance": request.app[STORE_KEY].instance,
            # Nimmt das Add-on Gesundheitsdaten von diesem Aufrufer an? Option „gesundheitsdaten“ an
            # und, wenn nach Personen getrennt wird, eine Person erkannt (seit 0.7.0).
            "health": health_allowed(request),
            # Trennt das Add-on Gesundheitsdaten nach Person, und welche Person ist der Aufrufer?
            "persons": config.separate,
            "person": person.name if person is not None else None,
        }
    )


async def sync(request: web.Request) -> web.Response:
    body = await _read_json(request)
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_request", "Der Inhalt muss ein JSON-Objekt sein.")
    device_id = body.get("deviceId")
    if not isinstance(device_id, str) or not 0 < len(device_id) <= MAX_ID_LENGTH:
        raise ApiError(400, "invalid_request", "Feld 'deviceId' fehlt oder ist ungültig.")
    cursor = body.get("cursor", 0)
    if not _is_int(cursor) or cursor < 0:
        raise ApiError(400, "invalid_request", "Feld 'cursor' ist ungültig.")
    raw_changes = body.get("changes", [])
    if not isinstance(raw_changes, list):
        raise ApiError(400, "invalid_request", "Feld 'changes' muss eine Liste sein.")
    health = health_allowed(request)
    # Erst alles prüfen, dann schreiben: eine abgelehnte Anfrage ändert nichts.
    changes = [_check_change(change, health) for change in raw_changes]
    new_cursor, out = request.app[STORE_KEY].sync(
        device_id, cursor, changes, request_owner(request)
    )
    if not health:
        # Früher (bei eingeschalteter Option) gespeicherte Gesundheitsdaten gehen nicht hinaus.
        out = [entry for entry in out if entry["table"] not in schema.HEALTH_TABLES]
    return _json({"cursor": new_cursor, "changes": out, "instance": request.app[STORE_KEY].instance})


def _active_list(store: Store, list_id: str) -> dict[str, Any]:
    record = store.get(schema.LISTS_TABLE, list_id)
    if record is None or record["deleted"]:
        raise ApiError(404, "not_found", "Liste nicht gefunden.")
    return record


def _active_item(store: Store, item_id: str) -> dict[str, Any]:
    record = store.get(schema.ITEMS_TABLE, item_id)
    if record is None or record["deleted"]:
        raise ApiError(404, "not_found", "Eintrag nicht gefunden.")
    return record


def _items_of(store: Store, list_id: str) -> list[dict[str, Any]]:
    items = [
        schema.view_item(record)
        for record in store.list_active(schema.ITEMS_TABLE)
        if record["data"].get(schema.ITEM_LIST_REF) == list_id
    ]
    items.sort(key=schema.sort_key)
    return items


async def get_lists(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    lists = [schema.view_list(r) for r in store.list_active(schema.LISTS_TABLE)]
    lists.sort(key=schema.sort_key)
    return _json({"lists": lists})


async def get_items(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    list_id = request.match_info["list_id"]
    _active_list(store, list_id)
    return _json({"items": _items_of(store, list_id)})


async def post_item(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    list_id = request.match_info["list_id"]
    _active_list(store, list_id)
    fields = schema.validate_item_fields(await _read_json(request), require_name=True)
    # Steht der Artikel schon auf der Liste, wird er wieder geöffnet statt doppelt angelegt (seit 0.11.0, wie App
    # und Weboberfläche). Ein offener Eintrag geht vor, sonst der zuletzt geänderte.
    same = [i for i in _items_of(store, list_id) if str(i.get("name", "")).strip().casefold() == fields["name"].casefold()]
    if same:
        found = min(same, key=lambda i: (bool(i.get(schema.ITEM_CHECKED)), -int(i.get(schema.F_UPDATED_AT) or 0)))
        current = _active_item(store, found[schema.F_ID])["data"]
        change = {k: v for k, v in fields.items() if k != "name" and v not in ("", None)}
        change[schema.ITEM_CHECKED] = bool(fields.get(schema.ITEM_CHECKED, False))
        now = store.next_updated_at(schema.ITEMS_TABLE, found[schema.F_ID])
        data = schema.patched_item(current, change, now)
        if found.get(schema.ITEM_CHECKED):
            data["useDate"] = None  # Der alte Kochtag gehört zum letzten Einkauf.
        return _json(schema.view_item(store.put(schema.ITEMS_TABLE, found[schema.F_ID], now, False, data)))
    item_id = str(uuid.uuid4())
    now = store.next_updated_at(schema.ITEMS_TABLE, item_id)
    orders = [item.get(schema.F_SORT_ORDER) for item in _items_of(store, list_id)]
    next_order = max((o for o in orders if _is_int(o)), default=-1) + 1
    data = schema.new_item(item_id, list_id, fields, now, next_order)
    record = store.put(schema.ITEMS_TABLE, item_id, now, False, data)
    return _json(schema.view_item(record), 201)


async def patch_item(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    item_id = request.match_info["item_id"]
    current = _active_item(store, item_id)
    fields = schema.validate_item_fields(await _read_json(request), require_name=False)
    now = store.next_updated_at(schema.ITEMS_TABLE, item_id)
    data = schema.patched_item(current["data"], fields, now)
    record = store.put(schema.ITEMS_TABLE, item_id, now, False, data)
    return _json(schema.view_item(record))


async def delete_item(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    item_id = request.match_info["item_id"]
    current = _active_item(store, item_id)
    now = store.next_updated_at(schema.ITEMS_TABLE, item_id)
    store.put(
        schema.ITEMS_TABLE, item_id, now, True, schema.deleted_record(current["data"], now)
    )
    return web.Response(status=204)


# --- Aufgaben und Essensplan (seit 0.9.0) ------------------------
# Nur Haushaltsdaten: Gesundheitstabellen haben hier keinen Weg hinein oder hinaus.

TODOS_TABLE = "todos"
MEAL_PLAN_TABLE = "meal_plan"
MAX_PLAN_DAYS = 31


def _active_todo(store: Store, todo_id: str) -> dict[str, Any]:
    record = store.get(TODOS_TABLE, todo_id)
    if record is None or record["deleted"]:
        raise ApiError(404, "not_found", "Aufgabe nicht gefunden.")
    return record


def _todo_sort_key(todo: dict[str, Any]) -> tuple[bool, int, str]:
    due = todo.get("dueAt")
    return (bool(todo.get(schema.TODO_DONE)), due if _is_int(due) else 2**62, str(todo.get("title", "")))


async def get_todos(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    todos = [schema.ui_view(TODOS_TABLE, r) for r in store.list_active(TODOS_TABLE)]
    if request.query.get("open") == "1":
        todos = [t for t in todos if not t.get(schema.TODO_DONE)]
    todos.sort(key=_todo_sort_key)
    return _json({"todos": todos})


async def post_todo(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    body = await _read_json(request)
    # Eigene Kennung erlaubt (seit 0.11.0): Folge-Aufgaben haben überall dieselbe abgeleitete Kennung, damit sie
    # nicht doppelt entstehen. Gibt es sie schon, bleibt sie unverändert.
    wanted = body.get(schema.F_ID) if isinstance(body, dict) else None
    if wanted is not None and (not isinstance(wanted, str) or not schema.valid_ui_id(wanted)):
        raise ApiError(400, "invalid_id", "Die Kennung ist ungültig.")
    todo_id = wanted or str(uuid.uuid4())
    if wanted:
        existing = store.get(TODOS_TABLE, todo_id)
        if existing is not None:
            return _json(schema.ui_view(TODOS_TABLE, existing))
    fields = schema.validate_ui_fields(TODOS_TABLE, todo_id, body, is_new=True)
    now = store.next_updated_at(TODOS_TABLE, todo_id)
    data = schema.ui_record(TODOS_TABLE, todo_id, None, fields, now)
    record = store.put(TODOS_TABLE, todo_id, now, False, data)
    return _json(schema.ui_view(TODOS_TABLE, record), 201)


async def patch_todo(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    todo_id = request.match_info["todo_id"]
    current = _active_todo(store, todo_id)
    fields = schema.validate_ui_fields(TODOS_TABLE, todo_id, await _read_json(request), is_new=False)
    now = store.next_updated_at(TODOS_TABLE, todo_id)
    data = schema.ui_record(TODOS_TABLE, todo_id, current["data"], fields, now)
    record = store.put(TODOS_TABLE, todo_id, now, False, data)
    return _json(schema.ui_view(TODOS_TABLE, record))


async def delete_todo(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    todo_id = request.match_info["todo_id"]
    current = _active_todo(store, todo_id)
    now = store.next_updated_at(TODOS_TABLE, todo_id)
    store.put(TODOS_TABLE, todo_id, now, True, schema.deleted_record(current["data"], now))
    return web.Response(status=204)


def _query_date(request: web.Request, key: str) -> datetime.date | None:
    value = request.query.get(key)
    if value is None:
        return None
    try:
        if len(value) != 10:
            raise ValueError
        return datetime.date.fromisoformat(value)
    except ValueError:
        raise ApiError(400, "invalid_date", f"'{key}' muss ein Datum der Form JJJJ-MM-TT sein.") from None


async def get_meal_plan(request: web.Request) -> web.Response:
    """Einträge von ``from`` bis ``to`` (je einschließlich); ``date`` = ein Tag. Mit Rezepttitel."""
    day = _query_date(request, "date")
    start = _query_date(request, "from") or day
    end = _query_date(request, "to") or day or start
    if start is None or end is None:
        raise ApiError(400, "invalid_date", "Angabe 'date' oder 'from'/'to' fehlt.")
    if end < start or (end - start).days >= MAX_PLAN_DAYS:
        raise ApiError(400, "invalid_date", f"Der Zeitraum muss 1 bis {MAX_PLAN_DAYS} Tage umfassen.")
    store = request.app[STORE_KEY]
    first, last = start.isoformat(), end.isoformat()
    entries = [
        schema.ui_view(MEAL_PLAN_TABLE, r)
        for r in store.list_active(MEAL_PLAN_TABLE)
        if first <= str(r["data"].get("date", "")) <= last
    ]
    titles: dict[str, str] = {}
    for entry in entries:
        recipe_id = entry.get("recipeId")
        if recipe_id and recipe_id not in titles:
            recipe = store.get(schema.RECIPES_TABLE, recipe_id)
            ok = recipe is not None and not recipe["deleted"]
            titles[recipe_id] = str(recipe["data"].get("title", "")) if ok else ""
        entry["recipeTitle"] = titles.get(recipe_id or "", "") or None
    order = {slot: i for i, slot in enumerate(("FRUEH", "MITTAG", "ABEND", "SNACK"))}
    entries.sort(key=lambda e: (e.get("date", ""), order.get(e.get("slot"), 9)))
    return _json({"entries": entries})


# --- Löschweg Gesundheitsdaten (seit 0.6.0) ----------------------------------------


def purge_health(store: Store, person: Person | None = None) -> int:
    """Entfernt Gesundheitsdaten physisch aus der Ablage; gemeinsam für App und Weboberfläche.

    Ohne ``person`` alle, sonst nur die dieser Person. Das Protokoll nennt nur die Anzahl, nie
    Inhalte oder Namen.
    """
    owner = None if person is None else person.key
    # Zuerst die KI-Antworten: purge_tables baut die Datei danach neu und überschreibt den Platz.
    count = store.purge_ki_health(None if person is None else person.users)
    count += store.purge_tables(schema.HEALTH_TABLES, owner)
    _LOG.info(
        "Gesundheitsdaten im Add-on gelöscht (%s): %d Datensätze.",
        "alle" if person is None else "eine Person",
        count,
    )
    return count


def no_person_error() -> ApiError:
    return ApiError(
        403,
        "person_unknown",
        "Das Add-on trennt Gesundheitsdaten nach Person, dieser Zugang ist aber keiner Person "
        "zugeordnet (Option 'gesundheitsdaten_personen').",
    )


# --- KI-Zugriff (nur lesen) --------------------------------------------------


def _ki_user(request: web.Request) -> tuple[str, bool]:
    """(Benutzer, Gesundheitsdaten erlaubt?) für den KI-Zugriff der Integration.

    Zählt nur mit dem Haupt-Token und dem von der Integration gemeldeten Home-Assistant-Benutzer. Ohne Benutzer
    (Sprachgerät, Automation) gibt es nichts, denn die Freigaben gelten je Benutzer.
    """
    config = request.app[CONFIG_KEY]
    if not config.ki:
        raise ApiError(403, "ki_disabled", "Der KI-Zugriff ist im Add-on ausgeschaltet (Option 'ki_zugriff').")
    main = hmac.compare_digest(
        request.headers.get("Authorization", "").encode("utf-8"), f"Bearer {config.token}".encode("utf-8")
    )
    user = request.headers.get(HEADER_HA_USER, "").strip().casefold()
    if not main or not user:
        raise ApiError(403, "user_unknown", "Der KI-Zugriff braucht einen angemeldeten Home-Assistant-Benutzer.")
    return user, config.health_for_user(user)


async def get_ki(request: web.Request) -> web.Response:
    """Anleitung und freigegebene Datenarten dieses Benutzers."""
    user, health = _ki_user(request)
    store = request.app[STORE_KEY]
    kinds = ki.allowed_kinds(store.ki_released(user), health)
    return _json({"skill": store.ki_skill(user) or ki.DEFAULT_SKILL, "kinds": [{"id": k, "title": ki.KINDS[k][0]} for k in kinds]})


async def get_ki_data(request: web.Request) -> web.Response:
    """Aufzeichnungen einer freigegebenen Datenart: ``?kind=plan&from=JJJJ-MM-TT&to=JJJJ-MM-TT``."""
    user, health = _ki_user(request)
    store = request.app[STORE_KEY]
    kind = request.query.get("kind", "")
    released = store.ki_released(user)
    if kind not in ki.allowed_kinds(released, health):
        raise ApiError(403, "ki_not_released", "Diese Datenart hat der Benutzer nicht für die KI freigegeben.")
    since, until = ki.parse_period(request.query.get("from"), request.query.get("to"))
    text = ki.build_data(store, request_owner(request), ki.Selection((kind,), since, until, ki.health_connect_released(released, health)))
    if len(text) > ki.MAX_TEXT:
        raise ApiError(400, "too_long", "Das sind zu viele Daten. Bitte einen kürzeren Zeitraum wählen.")
    return _json({"kind": kind, "text": text})


async def post_health_purge(request: web.Request) -> web.Response:
    """``POST /api/v1/health/purge`` mit leerem Inhalt oder ``{}`` -> ``{"deleted": n}``.

    Wirkt auch bei ausgeschalteter Option „gesundheitsdaten“ – genau dann wird er gebraucht.
    Bei Trennung nach Personen löscht er nur die Daten der eigenen Person; ohne Person 403.
    """
    raw = await request.read()
    if raw.strip():
        body = await _read_json(request)
        if not isinstance(body, dict):
            raise ApiError(400, "invalid_request", "Der Inhalt muss ein JSON-Objekt sein.")
    config = request.app[CONFIG_KEY]
    person = request_person(request)
    if config.separate and person is None:
        raise no_person_error()
    return _json({"deleted": purge_health(request.app[STORE_KEY], person)})


def assign_existing_health(store: Store, config: Config) -> int:
    """Bei Trennung nach Personen: Gesundheitsdaten ohne Person gehören der ersten Person der Liste.

    Läuft bei jedem Start; ohne solche Daten tut es nichts.
    """
    if not config.separate:
        return 0
    count = store.assign_unowned(schema.HEALTH_TABLES, config.persons[0].key)
    if count:
        _LOG.info(
            "Gesundheitsdaten ohne Person der ersten Person der Liste zugeordnet: %d Datensätze.",
            count,
        )
    return count


# --- Lebensmittel und Preise -----------------------------------------------------


def _food_by_barcode(store: Store, barcode: str) -> dict[str, Any] | None:
    for record in store.list_active(schema.FOODS_TABLE):
        if record["data"].get(schema.FOOD_BARCODE) == barcode:
            return record
    return None


async def get_foods(request: web.Request) -> web.Response:
    """Produkte des Haushalts (gescannt oder selbst angelegt), wahlweise nur ein Barcode."""
    store = request.app[STORE_KEY]
    barcode = request.query.get("barcode")
    foods = [
        schema.view_food(record)
        for record in store.list_active(schema.FOODS_TABLE)
        if barcode is None or record["data"].get(schema.FOOD_BARCODE) == barcode
    ]
    foods.sort(key=lambda food: str(food.get("name", "")).casefold())
    return _json({"foods": foods})


async def post_food_barcode(request: web.Request) -> web.Response:
    """Legt ein Produkt über seinen Barcode an: erst die eigene Ablage, sonst Open Food Facts.

    Nur dieser eine Barcode wird abgefragt. ``?refresh=1`` holt ein vorhandenes Produkt neu;
    die Zuordnung zum BLS bleibt dabei erhalten.
    """
    store = request.app[STORE_KEY]
    barcode = request.match_info["barcode"]
    if not off.is_barcode(barcode):
        raise ApiError(400, "invalid_barcode", "Der Barcode muss aus 6 bis 14 Ziffern bestehen.")
    refresh = request.query.get("refresh") == "1"
    known = _food_by_barcode(store, barcode)
    if known is not None and not refresh:
        return _json(schema.view_food(known))
    try:
        body = await request.app[OFF_FETCH_KEY](barcode)
        food_id = off.food_id(barcode)
        now = store.next_updated_at(schema.FOODS_TABLE, food_id)
        data = None if body is None else off.parse_product(body, barcode, now)
    except off.OffUnavailable:
        raise ApiError(
            502, "off_unavailable", "Open Food Facts ist gerade nicht erreichbar."
        ) from None
    if data is None:
        raise ApiError(404, "off_unknown", "Open Food Facts kennt diesen Barcode nicht.")
    current = store.get(schema.FOODS_TABLE, food_id)
    if current is not None:
        data[schema.FOOD_BLS_REF] = current["data"].get(schema.FOOD_BLS_REF)
    record = store.put(schema.FOODS_TABLE, food_id, now, False, data)
    return _json(schema.view_food(record), 200 if current is not None else 201)


async def get_prices(request: web.Request) -> web.Response:
    """Preis-Historie des Haushalts, neueste zuerst; wahlweise nach Barcode oder Name."""
    store = request.app[STORE_KEY]
    barcode = request.query.get("barcode")
    name = request.query.get("name")
    wanted = None if name is None else name.strip().casefold()
    prices = []
    for record in store.list_active(schema.PRICES_TABLE):
        data = record["data"]
        if barcode is not None and data.get("barcode") != barcode:
            continue
        if wanted is not None and str(data.get("name", "")).strip().casefold() != wanted:
            continue
        prices.append(schema.view_price(record))
    prices.sort(key=lambda price: (str(price.get("date", "")), price[schema.F_UPDATED_AT]), reverse=True)
    return _json({"prices": prices})


async def post_price(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    price_id = str(uuid.uuid4())
    now = store.next_updated_at(schema.PRICES_TABLE, price_id)
    data = schema.new_price(price_id, await _read_json(request), now)
    record = store.put(schema.PRICES_TABLE, price_id, now, False, data)
    return _json(schema.view_price(record), 201)


# --- Open Prices (fremde Preise, getrennt von den Preisen des Haushalts) ------------


def _open_prices_view(store: Store, barcode: str) -> dict[str, Any]:
    return {"prices": store.open_prices(barcode), "attribution": openprices.ATTRIBUTION}


def _checked_barcode(barcode: str | None) -> str:
    if barcode is None or not off.is_barcode(barcode):
        raise ApiError(400, "invalid_barcode", "Der Barcode muss aus 6 bis 14 Ziffern bestehen.")
    return barcode


async def get_open_prices(request: web.Request) -> web.Response:
    """Gespeicherte Preise aus Open Prices zu einem Barcode, ohne Abruf im Netz."""
    barcode = _checked_barcode(request.query.get("barcode"))
    return _json(_open_prices_view(request.app[STORE_KEY], barcode))


async def post_open_prices_barcode(request: web.Request) -> web.Response:
    """Holt die Preise genau dieses Barcodes bei Open Prices und ersetzt die gespeicherten."""
    store = request.app[STORE_KEY]
    barcode = _checked_barcode(request.match_info["barcode"])
    fetch = request.app[OPEN_PRICES_FETCH_KEY]
    found: dict[int, dict[str, Any]] = {}
    try:
        page, pages = 1, 1
        while page <= pages and page <= openprices.MAX_PAGES:
            prices, pages = openprices.parse_page(await fetch(barcode, page), barcode)
            for price in prices:
                found[price["id"]] = price
            page += 1
    except openprices.OpenPricesUnavailable:
        raise ApiError(
            502, "open_prices_unavailable", "Open Prices ist gerade nicht erreichbar."
        ) from None
    store.replace_open_prices(barcode, found.values(), now_ms())
    return _json(_open_prices_view(store, barcode))


# --- Aufbau --------------------------------------------------------------------


def create_app(
    config: Config,
    off_fetch: OffFetch | None = None,
    open_prices_fetch: OpenPricesFetch | None = None,
    store: Store | None = None,
) -> web.Application:
    """Abgleich-Server. Ohne ``store`` legt er die Ablage selbst an und schließt sie am Ende;
    ein übergebener ``store`` (geteilt mit der Weboberfläche) gehört dem Aufrufer."""
    app = web.Application(
        middlewares=[error_middleware, make_auth_middleware(config)],
        client_max_size=config.max_body,
    )
    app[STORE_KEY] = store if store is not None else Store(config.db_path)
    assign_existing_health(app[STORE_KEY], config)
    app[CONFIG_KEY] = config
    app[OFF_FETCH_KEY] = off_fetch or off.fetch_body
    app[OPEN_PRICES_FETCH_KEY] = open_prices_fetch or openprices.fetch_page

    if store is None:

        async def close_store(application: web.Application) -> None:
            application[STORE_KEY].close()

        app.on_cleanup.append(close_store)
    app.router.add_get(PING_PATH, ping)
    app.router.add_post(f"{API}/sync", sync)
    app.router.add_get(f"{API}/lists", get_lists)
    app.router.add_get(f"{API}/lists/{{list_id}}/items", get_items)
    app.router.add_post(f"{API}/lists/{{list_id}}/items", post_item)
    app.router.add_patch(f"{API}/items/{{item_id}}", patch_item)
    app.router.add_delete(f"{API}/items/{{item_id}}", delete_item)
    app.router.add_get(f"{API}/todos", get_todos)
    app.router.add_post(f"{API}/todos", post_todo)
    app.router.add_patch(f"{API}/todos/{{todo_id}}", patch_todo)
    app.router.add_delete(f"{API}/todos/{{todo_id}}", delete_todo)
    app.router.add_get(f"{API}/meal_plan", get_meal_plan)
    app.router.add_post(f"{API}/health/purge", post_health_purge)
    app.router.add_get(f"{API}/ki", get_ki)
    app.router.add_get(f"{API}/ki/data", get_ki_data)
    app.router.add_get(f"{API}/foods", get_foods)
    app.router.add_post(f"{API}/foods/barcode/{{barcode}}", post_food_barcode)
    app.router.add_get(f"{API}/prices", get_prices)
    app.router.add_post(f"{API}/prices", post_price)
    app.router.add_get(f"{API}/openprices", get_open_prices)
    app.router.add_post(f"{API}/openprices/barcode/{{barcode}}", post_open_prices_barcode)
    return app
