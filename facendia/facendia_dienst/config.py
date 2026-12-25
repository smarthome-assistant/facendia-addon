"""Konfiguration und Token des Dienstes.

Reihenfolge je Wert: Aufrufparameter, Umgebungsvariable, Optionsdatei (JSON), Vorgabe.

Umgebungsvariablen:
    FACENDIA_DATA_DIR      Datenverzeichnis (Datenbank, Token-Datei)
    FACENDIA_HOST          Adresse, an die der Dienst bindet (Vorgabe 127.0.0.1)
    FACENDIA_PORT          Port (Vorgabe 8099)
    FACENDIA_TOKEN         Bearer-Token
    FACENDIA_MAX_BODY      größte Anfrage in Bytes (Vorgabe 4 MiB)
    FACENDIA_INGRESS_PORT  Port der Weboberfläche für Home-Assistant-Ingress (Vorgabe 8100, 0 = aus)
    FACENDIA_INGRESS_ALLOW weitere erlaubte Absender-Adressen der Weboberfläche, kommagetrennt
                          (immer erlaubt: die Ingress-Adresse des Supervisors 172.30.32.2)
    FACENDIA_HEALTH        "1" = Gesundheitsdaten annehmen (Add-on-Option "gesundheitsdaten")
    FACENDIA_HEALTH_USERS  HA-Benutzernamen, kommagetrennt, die Gesundheitsdaten in der Weboberfläche
                          sehen (Add-on-Option "gesundheitsdaten_benutzer"); leer = niemand
    FACENDIA_HEALTH_PERSONS Personen als JSON-Liste (Add-on-Option "gesundheitsdaten_personen"), je
                          {"name": …, "benutzer": "a, b" oder [..], "token": …}; leer = keine Trennung
    FACENDIA_KI            "1" = KI-Zugriff erlauben (Add-on-Option "ki_zugriff", Vorgabe aus)
    FACENDIA_OPTIONS_FILE  JSON-Datei mit den Schlüsseln token, port, host, max_body,
                          ingress_port, ingress_allow, gesundheitsdaten, gesundheitsdaten_benutzer,
                          gesundheitsdaten_personen, ki_zugriff

Gesundheitsdaten nach Person getrennt (seit 0.7.0): Steht mindestens eine Person in
``gesundheitsdaten_personen``, gehören Gesundheitsdaten immer einer Person. Die Person einer Anfrage ist
der Home-Assistant-Benutzer (über die Integration oder Ingress, Abgleich mit ``benutzer``) oder der
eigene Token der Person (direkter Zugang über Port 8099). ``gesundheitsdaten_benutzer`` gilt dann nicht.

Token werden nie protokolliert.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import secrets
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

_LOG = logging.getLogger(__name__)

DEFAULT_PORT = 8099
DEFAULT_HOST = "127.0.0.1"
DEFAULT_MAX_BODY = 4 * 1024 * 1024
DEFAULT_INGRESS_PORT = 8100
# Absender aller Ingress-Anfragen unter Home Assistant OS (Supervisor-Netz hassio).
SUPERVISOR_INGRESS_ADDRESS = "172.30.32.2"
TOKEN_FILE_NAME = "token"
DB_FILE_NAME = "facendia.sqlite3"
MIN_TOKEN_LENGTH = 16
MAX_PERSON_NAME = 50


@dataclass(frozen=True)
class Person:
    """Eine Person, der Gesundheitsdaten gehören. ``key`` ist der Besitzer in der Ablage."""

    name: str
    users: frozenset[str] = frozenset()  # HA-Anmeldenamen (klein)
    token: str = ""  # eigener Token für den direkten Zugang, leer = keiner

    @property
    def key(self) -> str:
        return self.name.casefold()

    def __repr__(self) -> str:  # der Token darf in keiner Ausgabe erscheinen
        return (
            f"Person(name={self.name!r}, users={sorted(self.users)!r}, "
            f"token={'<verborgen>' if self.token else '<keiner>'})"
        )


@dataclass(frozen=True)
class Config:
    data_dir: Path
    host: str
    port: int
    max_body: int
    token: str
    token_source: str  # "umgebung", "optionen", "datei" oder "erzeugt"
    ingress_port: int = 0  # 0 = Weboberfläche aus
    ingress_allow: tuple[str, ...] = (SUPERVISOR_INGRESS_ADDRESS,)
    health: bool = False  # Gesundheitsdaten annehmen und ausgeben
    health_users: frozenset[str] = frozenset()  # HA-Benutzernamen (klein), Weboberfläche
    persons: tuple[Person, ...] = ()  # leer = Gesundheitsdaten nicht nach Person getrennt
    ki: bool = False  # KI-Zugriff über Home Assistant erlauben

    @property
    def db_path(self) -> Path:
        return self.data_dir / DB_FILE_NAME

    @property
    def separate(self) -> bool:
        """Werden Gesundheitsdaten nach Person getrennt?"""
        return bool(self.persons)

    def person_for_user(self, user: str | None) -> Person | None:
        """Person eines Home-Assistant-Anmeldenamens (ohne Groß/Klein), sonst None."""
        wanted = (user or "").strip().casefold()
        if not wanted:
            return None
        for person in self.persons:
            if wanted in person.users:
                return person
        return None

    def health_for_user(self, user: str | None) -> bool:
        """Darf dieser Home-Assistant-Benutzer Gesundheitsdaten sehen (Weboberfläche und KI-Zugriff)?"""
        if not self.health:
            return False
        if self.separate:
            return self.person_for_user(user) is not None
        name = (user or "").strip().casefold()
        return bool(name) and name in self.health_users

    def __repr__(self) -> str:  # der Token darf in keiner Ausgabe erscheinen
        return (
            f"Config(data_dir={str(self.data_dir)!r}, host={self.host!r}, "
            f"port={self.port}, max_body={self.max_body}, token=<verborgen>, "
            f"token_source={self.token_source!r}, ingress_port={self.ingress_port}, "
            f"ingress_allow={self.ingress_allow!r}, health={self.health}, "
            f"health_users={sorted(self.health_users)!r}, persons={list(self.persons)!r}, ki={self.ki})"
        )


def default_data_dir() -> Path:
    """Datenablage außerhalb des Repos."""
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "Facendia" / "dienst"
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "facendia"


def _read_options(path: str | None) -> dict[str, Any]:
    if not path:
        return {}
    try:
        with open(path, encoding="utf-8") as handle:
            options = json.load(handle)
    except FileNotFoundError:
        _LOG.warning("Optionsdatei %s nicht gefunden.", path)
        return {}
    if not isinstance(options, dict):
        raise ValueError(f"Optionsdatei {path} enthält kein JSON-Objekt.")
    return options


def _read_token_file(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return ""


def _write_token_file(path: Path, token: str) -> None:
    # Nur für den Besitzer lesbar (unter Windows gelten die Rechte des Ordners).
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(token + "\n")


def resolve_token(
    data_dir: Path, env: Mapping[str, str], options: Mapping[str, Any]
) -> tuple[str, str]:
    """Liefert (Token, Herkunft). Erzeugt beim ersten Start einen Zufallstoken."""
    token = (env.get("FACENDIA_TOKEN") or "").strip()
    if token:
        return token, "umgebung"
    option = options.get("token")
    if isinstance(option, str) and option.strip():
        return option.strip(), "optionen"
    token_file = data_dir / TOKEN_FILE_NAME
    token = _read_token_file(token_file)
    if token:
        return token, "datei"
    token = secrets.token_urlsafe(32)
    _write_token_file(token_file, token)
    return token, "erzeugt"


def _truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "ja", "on")


def _allow_list(value: Any) -> tuple[str, ...]:
    """Erlaubte Absender der Weboberfläche: immer der Supervisor, dazu die genannten Adressen."""
    if isinstance(value, (list, tuple)):
        parts = [str(part) for part in value]
    else:
        parts = str(value or "").split(",")
    allowed = [SUPERVISOR_INGRESS_ADDRESS]
    for part in parts:
        part = part.strip()
        if not part:
            continue
        try:
            address = str(ipaddress.ip_address(part))
        except ValueError:
            raise ValueError(f"FACENDIA_INGRESS_ALLOW enthält keine IP-Adresse: {part!r}") from None
        if address not in allowed:
            allowed.append(address)
    return tuple(allowed)


def _user_list(value: Any) -> frozenset[str]:
    if isinstance(value, (list, tuple)):
        parts = [str(part) for part in value if part is not None]
    else:
        parts = str(value or "").split(",")
    return frozenset(part.strip().casefold() for part in parts if part.strip())


def _person_list(value: Any, main_token: str) -> tuple[Person, ...]:
    """Liest die Personen (Liste von Objekten oder JSON-Text). Fehler beenden den Start mit Hinweis."""
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return ()
        try:
            value = json.loads(value)
        except ValueError:
            raise ValueError("FACENDIA_HEALTH_PERSONS ist kein gültiges JSON.") from None
    if value is None:
        return ()
    if not isinstance(value, (list, tuple)):
        raise ValueError("gesundheitsdaten_personen muss eine Liste sein.")
    persons: list[Person] = []
    keys: set[str] = set()
    users_seen: set[str] = set()
    tokens_seen: set[str] = {main_token}
    for index, entry in enumerate(value, start=1):
        if not isinstance(entry, dict):
            raise ValueError(f"gesundheitsdaten_personen, Eintrag {index}: kein Objekt.")
        name = str(entry.get("name") or "").strip()
        if not name or len(name) > MAX_PERSON_NAME:
            raise ValueError(
                f"gesundheitsdaten_personen, Eintrag {index}: Name fehlt oder ist länger als "
                f"{MAX_PERSON_NAME} Zeichen."
            )
        if name.casefold() in keys:
            raise ValueError(f"gesundheitsdaten_personen: Name {name!r} steht doppelt.")
        keys.add(name.casefold())
        users = _user_list(entry.get("benutzer"))
        twice = users & users_seen
        if twice:
            raise ValueError(
                f"gesundheitsdaten_personen: Benutzer {sorted(twice)[0]!r} ist mehr als einer Person zugeordnet."
            )
        users_seen |= users
        token = str(entry.get("token") or "").strip()
        if token:
            if len(token) < MIN_TOKEN_LENGTH:
                raise ValueError(
                    f"gesundheitsdaten_personen, {name}: Der Token muss mindestens "
                    f"{MIN_TOKEN_LENGTH} Zeichen lang sein."
                )
            if token in tokens_seen:
                raise ValueError(
                    f"gesundheitsdaten_personen, {name}: Der Token ist schon vergeben "
                    "(jede Person braucht einen eigenen, der Haupt-Token zählt mit)."
                )
            tokens_seen.add(token)
        persons.append(Person(name=name, users=users, token=token))
    return tuple(persons)


def load_config(
    *,
    data_dir: str | None = None,
    host: str | None = None,
    port: int | None = None,
    options_file: str | None = None,
    env: Mapping[str, str] | None = None,
) -> Config:
    env = os.environ if env is None else env
    options = _read_options(options_file or env.get("FACENDIA_OPTIONS_FILE"))

    def pick(arg: Any, env_name: str, option_name: str, default: Any) -> Any:
        if arg is not None:
            return arg
        if env.get(env_name):
            return env[env_name]
        if options.get(option_name) not in (None, ""):
            return options[option_name]
        return default

    directory = Path(data_dir or env.get("FACENDIA_DATA_DIR") or default_data_dir())
    directory.mkdir(parents=True, exist_ok=True)

    resolved_port = int(pick(port, "FACENDIA_PORT", "port", DEFAULT_PORT))
    if not 1 <= resolved_port <= 65535:
        raise ValueError("Der Port muss zwischen 1 und 65535 liegen.")
    max_body = int(pick(None, "FACENDIA_MAX_BODY", "max_body", DEFAULT_MAX_BODY))
    if max_body < 1024:
        raise ValueError("FACENDIA_MAX_BODY muss mindestens 1024 Bytes betragen.")

    ingress_port = int(pick(None, "FACENDIA_INGRESS_PORT", "ingress_port", DEFAULT_INGRESS_PORT))
    if not 0 <= ingress_port <= 65535:
        raise ValueError("FACENDIA_INGRESS_PORT muss zwischen 0 und 65535 liegen.")
    if ingress_port and ingress_port == resolved_port:
        raise ValueError("FACENDIA_INGRESS_PORT darf nicht gleich FACENDIA_PORT sein.")
    ingress_allow = _allow_list(pick(None, "FACENDIA_INGRESS_ALLOW", "ingress_allow", ""))
    health = _truthy(pick(None, "FACENDIA_HEALTH", "gesundheitsdaten", False))
    health_users = _user_list(pick(None, "FACENDIA_HEALTH_USERS", "gesundheitsdaten_benutzer", ""))

    token, source = resolve_token(directory, env, options)
    if len(token) < MIN_TOKEN_LENGTH:
        _LOG.warning(
            "Der gesetzte Token ist kürzer als %d Zeichen. Bitte einen langen "
            "Zufallswert verwenden.",
            MIN_TOKEN_LENGTH,
        )
    persons = _person_list(
        pick(None, "FACENDIA_HEALTH_PERSONS", "gesundheitsdaten_personen", ()), token
    )
    return Config(
        data_dir=directory,
        host=str(pick(host, "FACENDIA_HOST", "host", DEFAULT_HOST)),
        port=resolved_port,
        max_body=max_body,
        token=token,
        token_source=source,
        ingress_port=ingress_port,
        ingress_allow=ingress_allow,
        health=health,
        health_users=health_users,
        persons=persons,
        ki=_truthy(pick(None, "FACENDIA_KI", "ki_zugriff", False)),
    )
