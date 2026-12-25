"""Weboberfläche für Home Assistant (Ingress, seit 0.5.0).

Zweiter aiohttp-Server im selben Prozess, auf ``FACENDIA_INGRESS_PORT`` (Vorgabe 8100). Er hat
keine Token-Prüfung: Unter Home Assistant OS meldet der Supervisor den Nutzer an und reicht die
Anfrage von ``172.30.32.2`` weiter. Jede andere Absender-Adresse bekommt 403 (weitere Adressen
nur über ``FACENDIA_INGRESS_ALLOW``).

Gesundheitstabellen gibt es hier nur, wenn die Option „gesundheitsdaten“ an ist UND der
Benutzername aus ``X-Remote-User-Name`` (setzt der Supervisor) in ``gesundheitsdaten_benutzer``
steht. Trennt das Add-on nach Personen (``gesundheitsdaten_personen``, seit 0.7.0), muss der
Benutzername stattdessen einer Person zugeordnet sein; der Nutzer sieht und ändert dann nur die
Gesundheitsdaten seiner Person. Der Abgleich der App über Port 8099 hängt davon nicht ab.

Ingress entfernt den Pfad-Präfix (``/api/hassio_ingress/<token>``); die Seite nutzt deshalb nur
relative Adressen. Aufrufe:

    GET    /                    web/index.html
    GET    /static/{datei}      Dateien aus web/ (nur flache Namen)
    GET    /ui/api/info         {"version", "health", "healthOption", "user", "tables"}
    GET    /ui/api/state?tables=a,b
                                {"tables": {"a": [Datensatz, …]}}, ohne gelöschte
    PUT    /ui/api/{table}/{id} Teiländerung, Antwort = Datensatz (201 neu, 200 geändert)
    DELETE /ui/api/{table}/{id} Löschmarke, 204 (bei Liste/Rezept auch an Einträgen/Zutaten)
    GET    /ui/api/ki           KI-Zugriff (nur mit Option „ki_zugriff“): Datenarten, Freigaben, Skill, gespeicherte
                                Antworten des Benutzers
    PUT    /ui/api/ki/access    {"kinds": […], "healthConnect": bool}: Datenarten für die eigene KI freigeben
    PUT    /ui/api/ki/skill     {"text": … oder null (= Vorgabe)}
    GET    /ui/api/ki/preview   ?from=…&to=…: was die KI aus den freigegebenen Datenarten lesen kann
    POST   /ui/api/ki/notes     {"source", "question", "text"} mit Datum speichern; DELETE …/notes/{id}
    POST   /ui/api/health/purge {"deleted": n}; alle Gesundheitsdaten physisch löschen,
                                nur für freigegebene Benutzer (sonst 403)

Geschrieben wird über ``Store.put`` wie bei den Komfort-Endpunkten: jede Änderung bekommt eine
neue Folgenummer und erreicht die Geräte beim nächsten Abgleich. Inhalte (vor allem
Gesundheitswerte) kommen nie ins Protokoll.
"""

from __future__ import annotations

import hashlib
import ipaddress
import logging
import re
import traceback
from pathlib import Path
from typing import Any

from aiohttp import web

from . import __version__, ki, schema
from .app import (
    ApiError,
    CONFIG_KEY,
    STORE_KEY,
    Handler,
    _error,
    _is_int,
    _json,
    _read_json,
    no_person_error,
    purge_health,
)
from .config import Config, Person
from .store import Store

_LOG = logging.getLogger(__name__)

WEB_DIR = Path(__file__).resolve().parent / "web"
WEB_DIR_KEY: web.AppKey[Path] = web.AppKey("web_dir", Path)

UI_API = "/ui/api"
_STATIC_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
CONTENT_TYPES: dict[str, tuple[str, str | None]] = {
    ".html": ("text/html", "utf-8"),
    ".js": ("text/javascript", "utf-8"),
    ".mjs": ("text/javascript", "utf-8"),
    ".css": ("text/css", "utf-8"),
    ".json": ("application/json", "utf-8"),
    ".webmanifest": ("application/manifest+json", "utf-8"),
    ".svg": ("image/svg+xml", None),
    ".png": ("image/png", None),
    ".ico": ("image/x-icon", None),
    ".woff2": ("font/woff2", None),
    ".txt": ("text/plain", "utf-8"),
    ".tsv": ("text/tab-separated-values", "utf-8"),
}
CSP = (
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
    "frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
)
# Verweise, die beim Anlegen und Ändern auf einen vorhandenen Datensatz zeigen müssen.
_REFERENCES: dict[str, tuple[str, str]] = {
    schema.ITEMS_TABLE: (schema.ITEM_LIST_REF, schema.LISTS_TABLE),
    "recipe_ingredients": ("recipeId", "recipes"),
}


# --- Zugang -----------------------------------------------------------------------


def peer_address(request: web.Request) -> str | None:
    """Absender der TCP-Verbindung (nie aus Kopfzeilen wie X-Forwarded-For)."""
    transport = request.transport
    peer = transport.get_extra_info("peername") if transport is not None else None
    host = peer[0] if isinstance(peer, (tuple, list)) and peer else None
    if not isinstance(host, str):
        return None
    try:
        address = ipaddress.ip_address(host.split("%", 1)[0])
    except ValueError:
        return None
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return str(address)


def make_guard_middleware(allowed: tuple[str, ...]) -> Any:
    allowed_set = frozenset(allowed)

    @web.middleware
    async def guard_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
        peer = peer_address(request)
        if peer is None or peer not in allowed_set:
            _LOG.warning("Weboberfläche: Anfrage von nicht erlaubter Adresse %s abgelehnt.", peer)
            return _error(403, "forbidden", "Nur über Home Assistant (Ingress) erreichbar.")
        # Schreibende Aufrufe nur von der eigenen Seite (Schutz vor fremden Seiten im Browser).
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            site = request.headers.get("Sec-Fetch-Site")
            if site is not None and site not in ("same-origin", "none"):
                return _error(403, "forbidden", "Fremde Seiten dürfen hier nichts ändern.")
        return await handler(request)

    return guard_middleware


@web.middleware
async def headers_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
    response = await handler(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = CSP
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers.setdefault("Cache-Control", "no-store")
    return response


@web.middleware
async def ingress_error_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Wie ``app.error_middleware``, aber das Protokoll nennt nur Art und Ort eines Fehlers."""
    try:
        return await handler(request)
    except ApiError as err:
        return _error(err.status, err.code, err.message)
    except schema.FieldError as err:
        return _error(400, "invalid_field", str(err))
    except web.HTTPRequestEntityTooLarge:
        response = _error(413, "too_large", "Die Anfrage ist zu groß.")
        response.force_close()
        return response
    except web.HTTPException as err:
        if err.status >= 400:
            return _error(err.status, "http_error", err.reason or "Fehler")
        raise
    except Exception as err:  # noqa: BLE001 - keine Einzelheiten nach außen, keine Inhalte ins Protokoll
        route = request.match_info.route.resource
        where = route.canonical if route is not None else "?"
        _LOG.error(
            "Weboberfläche: unerwarteter Fehler %s bei %s %s\n%s",
            type(err).__name__,
            request.method,
            where,
            "".join(traceback.format_tb(err.__traceback__)),
        )
        return _error(500, "internal", "Interner Fehler.")


# --- Oberfläche -------------------------------------------------------------------


def _file_response(request: web.Request, path: Path) -> web.Response:
    """Datei mit Prüfsumme: Der Browser fragt nach, bekommt Unverändertes aber nicht noch einmal geschickt."""
    content_type, charset = CONTENT_TYPES[path.suffix.lower()]
    body = path.read_bytes()
    etag = hashlib.sha256(body).hexdigest()[:20]
    if any(tag.value in (etag, "*") for tag in request.if_none_match or ()):
        response = web.Response(status=304)
    else:
        response = web.Response(body=body, content_type=content_type, charset=charset)
    response.etag = etag
    response.headers["Cache-Control"] = "no-cache"
    return response


async def index(request: web.Request) -> web.Response:
    path = request.app[WEB_DIR_KEY] / "index.html"
    if not path.is_file():
        raise ApiError(404, "not_found", "Die Weboberfläche fehlt in diesem Add-on.")
    return _file_response(request, path)


async def static(request: web.Request) -> web.Response:
    name = request.match_info["name"]
    web_dir = request.app[WEB_DIR_KEY]
    if (
        _STATIC_NAME.fullmatch(name) is None
        or ".." in name
        or Path(name).suffix.lower() not in CONTENT_TYPES
    ):
        raise ApiError(404, "not_found", "Datei nicht gefunden.")
    path = (web_dir / name).resolve()
    if path.parent != web_dir.resolve() or not path.is_file():
        raise ApiError(404, "not_found", "Datei nicht gefunden.")
    return _file_response(request, path)


# --- UI-API -----------------------------------------------------------------------


# Köpfe, die der Supervisor bei Ingress für den angemeldeten Nutzer setzt (supervisor/const.py).
# Vom Browser mitgeschickte Köpfe dieses Namens entfernt der Supervisor vorher.
HEADER_USER_NAME = "X-Remote-User-Name"
HEADER_USER_DISPLAY_NAME = "X-Remote-User-Display-Name"


def ui_person(request: web.Request) -> Person | None:
    """Person des angemeldeten HA-Benutzers (nur bei Trennung nach Personen)."""
    config = request.app[CONFIG_KEY]
    if not config.separate:
        return None
    return config.person_for_user(request.headers.get(HEADER_USER_NAME))


def ui_owner(request: web.Request) -> str:
    """Besitzer der Gesundheitsdaten in der Ablage für diesen Benutzer (``''`` ohne Trennung)."""
    person = ui_person(request)
    return person.key if person is not None else ""


def health_permitted(request: web.Request) -> bool:
    """Gesundheitstabellen in der Oberfläche: Option an UND Benutzername in der Liste der Option
    ``gesundheitsdaten_benutzer`` (ohne Groß/Klein) bzw. – bei Trennung nach Personen – einer
    Person zugeordnet. Fehlt der Kopf, ist niemand berechtigt."""
    return request.app[CONFIG_KEY].health_for_user(request.headers.get(HEADER_USER_NAME))


def allowed_tables(request: web.Request) -> frozenset[str]:
    if health_permitted(request):
        return schema.SYNC_TABLES | schema.HEALTH_TABLES
    return schema.SYNC_TABLES


def _checked_table(request: web.Request, table: str) -> str:
    if table not in allowed_tables(request):
        raise ApiError(400, "table_forbidden", "Diese Tabelle ist hier nicht freigegeben.")
    return table


def _checked_id(record_id: str) -> str:
    if not schema.valid_ui_id(record_id):
        raise ApiError(400, "invalid_id", "Die Kennung ist ungültig.")
    return record_id


def _sort_key(entry: dict[str, Any]) -> tuple[int, str, str]:
    order = entry.get(schema.F_SORT_ORDER)
    if not _is_int(order):
        order = 0
    label = entry.get("name") or entry.get("title") or entry.get("date") or ""
    return (order, str(label).casefold(), str(entry.get(schema.F_ID, "")))


async def info(request: web.Request) -> web.Response:
    config = request.app[CONFIG_KEY]
    user = (
        request.headers.get(HEADER_USER_DISPLAY_NAME, "").strip()
        or request.headers.get(HEADER_USER_NAME, "").strip()
        or None
    )
    person = ui_person(request)
    return _json(
        {
            "version": __version__,
            # Darf dieser Nutzer Gesundheitsdaten in der Oberfläche sehen?
            "health": health_permitted(request),
            # Ist die Option „gesundheitsdaten“ an (unabhängig vom Nutzer)?
            "healthOption": config.health,
            # Trennung nach Personen (seit 0.7.0) und die Person dieses Nutzers.
            "persons": config.separate,
            "person": person.name if person is not None else None,
            "user": user,
            # KI-Zugriff über Home Assistant eingeschaltet (seit 0.12.0)?
            "ki": config.ki,
            "tables": sorted(allowed_tables(request)),
        }
    )


async def state(request: web.Request) -> web.Response:
    store = request.app[STORE_KEY]
    raw = request.query.get("tables")
    if raw is None:
        wanted = sorted(allowed_tables(request))
    else:
        wanted = []
        for part in raw.split(","):
            part = part.strip()
            if part and part not in wanted:
                wanted.append(_checked_table(request, part))
    owner = ui_owner(request)
    # „Nichts Neues“: Die Seite schickt den Stand ihres letzten Abrufs mit. Er gilt nur für dieselben Tabellen,
    # dieselbe Person und dieselbe Fassung des Dienstes.
    key = "|".join((__version__, store.stand(), owner, ",".join(sorted(wanted))))
    stand = hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]
    if request.query.get("stand") == stand:
        return _json({"stand": stand, "unchanged": True})
    out: dict[str, list[dict[str, Any]]] = {}
    for table in wanted:
        records = [schema.ui_view(table, record) for record in store.list_active(table, owner)]
        records.sort(key=_sort_key)
        out[table] = records
    return _json({"stand": stand, "tables": out})


def _check_reference(
    store: Store, table: str, data: dict[str, Any], fields: dict[str, Any], is_new: bool
) -> None:
    reference = _REFERENCES.get(table)
    if reference is None:
        return
    field, target = reference
    if not is_new and field not in fields:
        return
    record = store.get(target, str(data.get(field, "")))
    if record is None or record["deleted"]:
        raise schema.FieldError(f"Feld {field!r} verweist auf keinen vorhandenen Datensatz.")


def _next_sort_order(store: Store, list_id: str) -> int:
    orders = [
        record["data"].get(schema.F_SORT_ORDER)
        for record in store.list_active(schema.ITEMS_TABLE)
        if record["data"].get(schema.ITEM_LIST_REF) == list_id
    ]
    return max((order for order in orders if _is_int(order)), default=-1) + 1


def _put(request: web.Request, table: str, record_id: str, body: Any) -> tuple[dict[str, Any], bool]:
    """Prüft und schreibt einen Datensatz; liefert die Ausgabeform und ob er neu ist."""
    store = request.app[STORE_KEY]
    table = _checked_table(request, table)
    record_id = _checked_id(record_id)
    owner = ui_owner(request)  # wirkt nur bei Gesundheitstabellen (Store.owner_for)
    existing = store.get(table, record_id, owner)
    # Eine Löschmarke zählt wie „nicht vorhanden“ (z. B. ein Zielwert wird neu gesetzt).
    current = None if existing is None or existing["deleted"] else existing["data"]
    is_new = current is None

    if table == schema.FOODS_TABLE:
        if current is not None and current.get("source") != schema.FOOD_OWN_SOURCE:
            raise ApiError(400, "read_only", "Nur eigene Lebensmittel lassen sich hier ändern.")
        if is_new and not record_id.startswith(schema.FOOD_OWN_PREFIX):
            raise ApiError(400, "invalid_id", "Eigene Lebensmittel brauchen eine Kennung 'EIGEN:…'.")

    now = store.next_updated_at(table, record_id, owner)
    if table == schema.PRICES_TABLE:
        data = schema.ui_price(record_id, current, body, now)
    else:
        fields = schema.validate_ui_fields(table, record_id, body, is_new=is_new)
        if table == schema.ITEMS_TABLE and is_new and schema.F_SORT_ORDER not in fields:
            fields[schema.F_SORT_ORDER] = _next_sort_order(store, fields[schema.ITEM_LIST_REF])
        data = schema.ui_record(table, record_id, current, fields, now)
        _check_reference(store, table, data, fields, is_new)
    record = store.put(table, record_id, now, False, data, owner)
    return schema.ui_view(table, record), is_new


async def put_record(request: web.Request) -> web.Response:
    body = await _read_json(request)
    record, is_new = _put(request, request.match_info["table"], request.match_info["id"], body)
    return _json(record, 201 if is_new else 200)


def _delete(request: web.Request, table: str, record_id: str) -> None:
    store = request.app[STORE_KEY]
    table = _checked_table(request, table)
    record_id = _checked_id(record_id)
    if table == schema.FOODS_TABLE:
        # Die App übergeht Löschmarken für Lebensmittel; deshalb hier gar nicht erst anbieten.
        raise ApiError(400, "read_only", "Lebensmittel lassen sich nicht löschen.")
    owner = ui_owner(request)
    current = store.get(table, record_id, owner)
    if current is None or current["deleted"]:
        raise ApiError(404, "not_found", "Datensatz nicht gefunden.")
    now = store.next_updated_at(table, record_id, owner)
    # Kinder (Einträge einer Liste, Zutaten eines Rezepts) markiert der Speicher in derselben Transaktion.
    store.put(table, record_id, now, True, schema.deleted_record(current["data"], now), owner)


async def delete_record(request: web.Request) -> web.Response:
    _delete(request, request.match_info["table"], request.match_info["id"])
    return web.Response(status=204)


MAX_BATCH = 1000


async def batch(request: web.Request) -> web.Response:
    """Mehrere Änderungen auf einmal, alles oder nichts (seit 0.11.0).

    ``{"ops":[{"table":…,"id":…,"fields":{…}}, {"table":…,"id":…,"delete":true}]}`` ->
    ``{"records":[<Datensatz oder null bei Löschung>, …]}`` in derselben Reihenfolge. Es gelten dieselben Prüfungen
    wie bei Einzeländerungen; spätere Änderungen sehen die früheren (z. B. Zutaten eines neuen Rezepts). Eine
    Löschung, deren Datensatz schon weg ist (z. B. auf dem Handy gelöscht), zählt als erledigt.
    """
    body = await _read_json(request)
    ops = body.get("ops") if isinstance(body, dict) else None
    if not isinstance(ops, list) or not ops or len(ops) > MAX_BATCH:
        raise ApiError(400, "invalid_request", f"'ops' muss 1 bis {MAX_BATCH} Änderungen enthalten.")
    records: list[dict[str, Any] | None] = []
    with request.app[STORE_KEY].transaction():
        for op in ops:
            if not isinstance(op, dict) or not isinstance(op.get("table"), str) or not isinstance(op.get("id"), str):
                raise ApiError(400, "invalid_request", "Eine Änderung ist unvollständig.")
            if op.get("delete") is True:
                try:
                    _delete(request, op["table"], op["id"])
                except ApiError as err:
                    if err.status != 404:
                        raise
                records.append(None)
            else:
                records.append(_put(request, op["table"], op["id"], op.get("fields"))[0])
    return _json({"records": records})


async def health_purge(request: web.Request) -> web.Response:
    """Gesundheitsdaten im Add-on physisch löschen; nur für freigegebene Benutzer.

    Bei Trennung nach Personen nur die der eigenen Person, sonst alle.
    """
    config = request.app[CONFIG_KEY]
    if config.separate and config.health and ui_person(request) is None:
        raise no_person_error()
    if not health_permitted(request):
        raise ApiError(403, "health_forbidden", "Gesundheitsdaten sind für diesen Benutzer nicht freigegeben.")
    return _json({"deleted": purge_health(request.app[STORE_KEY], ui_person(request))})


# --- KI-Zugriff ---------------------------------------------------------------------


def _ki_user(request: web.Request) -> str:
    if not request.app[CONFIG_KEY].ki:
        raise ApiError(403, "ki_disabled", "Der KI-Zugriff ist im Add-on ausgeschaltet (Option ki_zugriff).")
    user = request.headers.get(HEADER_USER_NAME, "").strip().casefold()
    if not user:
        raise ApiError(403, "user_unknown", "Home Assistant hat keinen Benutzer gemeldet.")
    return user


def _ki_kinds(request: web.Request, user: str) -> tuple[str, ...]:
    return ki.allowed_kinds(request.app[STORE_KEY].ki_released(user), health_permitted(request))


def _ki_health_connect(request: web.Request, user: str) -> bool:
    return ki.health_connect_released(request.app[STORE_KEY].ki_released(user), health_permitted(request))


async def ki_get(request: web.Request) -> web.Response:
    user = _ki_user(request)
    health = health_permitted(request)
    store = request.app[STORE_KEY]
    own = store.ki_skill(user)
    return _json(
        {
            "kinds": [{"id": k, "title": t, "health": h} for k, (t, h) in ki.KINDS.items() if health or not h],
            "released": list(_ki_kinds(request, user)),
            "healthConnect": _ki_health_connect(request, user),
            "skill": own or ki.DEFAULT_SKILL,
            "skillOwn": own is not None,
            "notes": store.ki_notes(user, health),
        }
    )


async def ki_access(request: web.Request) -> web.Response:
    user = _ki_user(request)
    body = await _read_json(request)
    kinds = ki.parse_kinds(body.get("kinds") if isinstance(body, dict) else None, health_permitted(request))
    # Ohne ausdrückliches „true“ bleibt Health Connect gesperrt; ohne Körperwerte entfällt der Zusatz.
    extra = (ki.HEALTH_CONNECT,) if body.get("healthConnect") is True and "koerper" in kinds else ()
    request.app[STORE_KEY].set_ki_released(user, kinds + extra)
    return _json({"released": list(kinds), "healthConnect": bool(extra)})


async def ki_skill(request: web.Request) -> web.Response:
    user = _ki_user(request)
    body = await _read_json(request)
    text = body.get("text") if isinstance(body, dict) else ""
    if text is not None and (not isinstance(text, str) or not text.strip() or len(text) > ki.MAX_SKILL):
        raise ApiError(400, "invalid_request", f"Der Skill muss 1 bis {ki.MAX_SKILL} Zeichen lang sein.")
    if text is not None and text.strip() == ki.DEFAULT_SKILL:
        text = None  # wieder die Vorgabe, dann kommen spätere Verbesserungen an
    request.app[STORE_KEY].set_ki_skill(user, None if text is None else text.strip())
    return web.Response(status=204)


async def ki_preview(request: web.Request) -> web.Response:
    user = _ki_user(request)
    since, until = ki.parse_period(request.query.get("from"), request.query.get("to"))
    kinds = _ki_kinds(request, user)
    text = ki.build_data(request.app[STORE_KEY], ui_owner(request), ki.Selection(kinds, since, until, _ki_health_connect(request, user))) if kinds else ""
    return _json({"text": text})


async def ki_note_save(request: web.Request) -> web.Response:
    user = _ki_user(request)
    body = await _read_json(request)
    fields = {k: body.get(k, "") if isinstance(body, dict) else None for k in ("source", "question", "text")}
    if any(not isinstance(v, str) for v in fields.values()):
        raise ApiError(400, "invalid_request", "Die Antwort ist unvollständig.")
    fields = {k: v.strip() for k, v in fields.items()}
    if not fields["text"] or len(fields["text"]) > ki.MAX_TEXT or len(fields["question"]) > 2_000 or len(fields["source"]) > 100:
        raise ApiError(400, "invalid_request", "Der Text fehlt oder ist zu lang.")
    health = health_permitted(request)
    store = request.app[STORE_KEY]
    # Woraus die KI geantwortet hat, weiß das Add-on nicht. Mit freigegebenen Gesundheitsdaten zählt die Antwort dazu.
    from_health = any(ki.KINDS[k][1] for k in _ki_kinds(request, user))
    store.add_ki_note(user, health=from_health, scope="", **fields)
    return _json({"notes": store.ki_notes(user, health)}, 201)


async def ki_note_delete(request: web.Request) -> web.Response:
    if not request.app[STORE_KEY].delete_ki_note(_ki_user(request), request.match_info["id"]):
        raise ApiError(404, "not_found", "Antwort nicht gefunden.")
    return web.Response(status=204)


# --- Aufbau -----------------------------------------------------------------------


def create_ingress_app(config: Config, store: Store, web_dir: Path | None = None) -> web.Application:
    """Server der Weboberfläche. ``store`` gehört dem Aufrufer (wird hier nicht geschlossen)."""
    app = web.Application(
        middlewares=[
            headers_middleware,
            make_guard_middleware(config.ingress_allow),
            ingress_error_middleware,
        ],
        client_max_size=config.max_body,
    )
    app[STORE_KEY] = store
    app[CONFIG_KEY] = config
    app[WEB_DIR_KEY] = (web_dir or WEB_DIR).resolve()
    app.router.add_get("/", index)
    app.router.add_get("/index.html", index)
    app.router.add_get("/static/{name}", static)
    app.router.add_get(f"{UI_API}/info", info)
    app.router.add_get(f"{UI_API}/state", state)
    app.router.add_post(f"{UI_API}/health/purge", health_purge)
    app.router.add_post(f"{UI_API}/batch", batch)
    # Vor den allgemeinen Wegen /{table}/{id}, sonst gälte „ki“ als Tabelle.
    app.router.add_get(f"{UI_API}/ki", ki_get)
    app.router.add_put(f"{UI_API}/ki/skill", ki_skill)
    app.router.add_put(f"{UI_API}/ki/access", ki_access)
    app.router.add_get(f"{UI_API}/ki/preview", ki_preview)
    app.router.add_post(f"{UI_API}/ki/notes", ki_note_save)
    app.router.add_delete(f"{UI_API}/ki/notes/{{id}}", ki_note_delete)
    app.router.add_put(f"{UI_API}/{{table}}/{{id}}", put_record)
    app.router.add_delete(f"{UI_API}/{{table}}/{{id}}", delete_record)
    return app
