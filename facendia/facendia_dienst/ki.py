"""KI-Zugriff: Daten und Anleitung für die KI des Nutzers in Home Assistant (seit 0.12.0, Option ``ki_zugriff``, Vorgabe aus).

Das Add-on ruft keine KI auf. Es stellt nur bereit: die vom Nutzer freigegebenen Datenarten zum Lesen und eine änderbare
Anleitung (den „Skill“). Die Facendia-Integration meldet beides bei Home Assistant als Werkzeug für KI-Assistenten an. Der
Nutzer stellt seine Frage in seiner KI; die Antwort entsteht und erscheint dort.

Grenzen: nur lesen. Jede Datenart ist ab Werk gesperrt, jeder Home-Assistant-Benutzer gibt nur für sich frei. Es gibt
Aufzeichnungen, keine Grenzwerte, keine Einstufung und keine Verlaufsdeutung. Körperwerte aus Health Connect gibt es nur mit
einer eigenen, ab Werk ausgeschalteten Freigabe (Googles Regeln zur eingeschränkten Nutzung). Inhalte kommen nie ins Protokoll.
"""

from __future__ import annotations

import datetime
import re
from dataclasses import dataclass
from typing import Any

from . import schema
from .store import Store

MAX_TEXT = 200_000
MAX_SKILL = 8_000
MAX_DAYS = 3_660

# Kennung -> (Titel, Gesundheitsdaten?)
KINDS: dict[str, tuple[str, bool]] = {
    "plan": ("Essensplan", False),
    "einkaeufe": ("Einkäufe", False),
    "tagessummen": ("Tagebuch: Summe je Tag", True),
    "lebensmittel": ("Tagebuch: einzelne Lebensmittel", True),
    "koerper": ("Körperwerte", True),
    "labor": ("Laborwerte", True),
    "ziele": ("Eigene Zielwerte", True),
}

# Zusatz zu „koerper“, wird wie eine Datenart je Benutzer gespeichert: auch Werte, die aus Health Connect stammen.
HEALTH_CONNECT = "health_connect"

DEFAULT_SKILL = """\
Du hilfst mir, meine eigenen Aufzeichnungen aus Facendia zu überblicken. Antworte auf Deutsch, klar und knapp.

So gehst du vor:
1. Lies nur, was du für meine Frage brauchst. Nenne ich keinen Zeitraum, nimm die letzten 30 Tage.
2. Beantworte zuerst meine Frage.
3. Beschreibe, was in den Aufzeichnungen steht, und nenne Zahlen mit Datum.
4. Sag, wo Angaben fehlen. „–“ heißt unbekannt, nicht 0. „*“ heißt, dass die Summe unvollständig ist.
5. Mach höchstens drei alltagstaugliche Vorschläge zu Einkauf, Planung oder Kochen, wenn sie zu meiner Frage passen.

Grenzen:
- Erfinde nichts. Was nicht in den Aufzeichnungen steht, weißt du nicht.
- Gib Körper- und Laborwerte nur wieder. Stelle keine Diagnose, stufe Werte nicht ein und schließe nicht auf Krankheiten oder Risiken.
- Mach keine Vorschläge zu Medikamenten, Behandlung oder Zielwerten. Verweise dafür auf eine Ärztin oder einen Arzt."""


# --- Text --------------------------------------------------------------------------

_MEALS = {"FRUEH": "Früh", "MITTAG": "Mittag", "ABEND": "Abend", "SNACK": "Snack"}
_MEAL_ORDER = {key: index for index, key in enumerate(_MEALS)}
_COLUMNS = (
    ("kcal", "kcal", 0),
    ("proteinG", "Eiweiß g", 1),
    ("fatG", "Fett g", 1),
    ("sfaG", "gesättigte Fettsäuren g", 1),
    ("carbsG", "Kohlenhydrate g", 1),
    ("sugarG", "Zucker g", 1),
    ("fiberG", "Ballaststoffe g", 1),
    ("cholesterolMg", "Cholesterin mg", 0),
    ("saltG", "Salz g", 1),
)
_BODY = {
    "GEWICHT": ("Gewicht", "kg", 1),
    "TAILLE": ("Taillenumfang", "cm", 1),
    "RUHEPULS": ("Ruhepuls", "Schläge/min", 0),
    "SCHRITTE": ("Schritte am Tag", "Schritte", 0),
    "KOERPERFETT": ("Körperfett", "%", 1),
}
_LAB = {
    "LDL": "LDL-Cholesterin",
    "HDL": "HDL-Cholesterin",
    "GESAMTCHOLESTERIN": "Gesamtcholesterin",
    "TRIGLYCERIDE": "Triglyceride",
    "NON_HDL": "Non-HDL-Cholesterin",
    "LPA": "Lipoprotein(a)",
    "HBA1C": "HbA1c",
    "NUECHTERNGLUKOSE": "Nüchternglukose",
}
_TARGETS = {
    "KCAL_TAG": "Energie je Tag",
    "PROTEIN_G_TAG": "Eiweiß je Tag",
    "SFA_G_TAG": "Gesättigte Fettsäuren je Tag",
    "SFA_PROZENT_ENERGIE": "Gesättigte Fettsäuren, Anteil an der Energie",
    "FIBER_G_TAG": "Ballaststoffe je Tag",
    "CHOLESTERIN_MG_TAG": "Cholesterin je Tag",
    "SALZ_G_TAG": "Salz je Tag",
}


def _num(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _fmt(value: float, digits: int = 2) -> str:
    text = f"{value:.{digits}f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return ("0" if text == "-0" else text).replace(".", ",")


def _line(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _day(value: Any) -> datetime.date | None:
    try:
        return datetime.date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _day_ms(value: Any) -> datetime.date | None:
    try:
        return datetime.datetime.fromtimestamp(float(value) / 1000).date()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def _de(day: datetime.date) -> str:
    return day.strftime("%d.%m.%Y")


@dataclass(frozen=True)
class Selection:
    kinds: tuple[str, ...]
    since: datetime.date
    until: datetime.date
    health_connect: bool = False

    @property
    def period(self) -> str:
        return f"{_de(self.since)} bis {_de(self.until)}"


def allowed_kinds(released: Any, health: bool) -> tuple[str, ...]:
    """Freigegebene Datenarten in fester Reihenfolge; Gesundheitsdaten nur für dafür berechtigte Benutzer."""
    return tuple(k for k, (_, is_health) in KINDS.items() if k in released and (health or not is_health))


def health_connect_released(released: Any, health: bool) -> bool:
    """Zusatzfreigabe für Werte aus Health Connect; wirkt nur zusammen mit den Körperwerten."""
    return HEALTH_CONNECT in released and "koerper" in allowed_kinds(released, health)


def parse_kinds(value: Any, health: bool) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(k, str) or k not in KINDS for k in value):
        raise schema.FieldError("Unbekannte Datenart.")
    if not health and any(KINDS[k][1] for k in value):
        raise schema.FieldError("Gesundheitsdaten sind für diesen Benutzer nicht freigegeben.")
    return allowed_kinds(value, health)


def parse_period(since: Any, until: Any) -> tuple[datetime.date, datetime.date]:
    first, last = _day(since), _day(until)
    if first is None or last is None or first > last or (last - first).days > MAX_DAYS:
        raise schema.FieldError("Der Zeitraum ist ungültig (JJJJ-MM-TT, Anfang vor Ende).")
    return first, last


def build_data(store: Store, owner: str, sel: Selection) -> str:
    """Die gewählten Aufzeichnungen als Text. Liest nur die gewählten Tabellen."""

    def rows(table: str) -> list[dict[str, Any]]:
        return [record["data"] for record in store.list_active(table, owner)]

    def within(day: datetime.date | None) -> bool:
        return day is not None and sel.since <= day <= sel.until

    def dated(found: list[tuple[datetime.date, str]]) -> list[str]:
        return [f"{_de(day)}: {_line(text)}" for day, text in sorted(found, key=lambda x: x[0])]

    def plan() -> list[str]:
        titles = {r["id"]: r["data"].get("title", "") for r in store.list_active("recipes")}
        found = [
            (day, _MEAL_ORDER.get(d.get("slot"), 9), _MEALS.get(d.get("slot"), ""), titles.get(d.get("recipeId")) or d.get("text"))
            for d in rows("meal_plan")
            if within(day := _day(d.get("date")))
        ]
        found.sort(key=lambda x: x[:2])
        return [f"{_de(day)}, {meal}: {_line(what)}" for day, _, meal, what in found if _line(what)]

    def purchases() -> list[str]:
        # Abgehakte Artikel der Listen (mit Menge) und Artikel mit erfasstem Preis, je Tag ohne Doppelte.
        by_day: dict[datetime.date, dict[str, str]] = {}
        for d in rows("list_items"):
            if d.get("checked") and within(day := _day_ms(d.get("checkedAt"))) and (name := _line(d.get("name"))):
                amount = _line(d.get("quantity"))
                by_day.setdefault(day, {})[name.casefold()] = f"{name} ({amount})" if amount else name
        for d in rows(schema.PRICES_TABLE):
            if within(day := _day(d.get("date"))) and (name := _line(d.get("name"))):
                by_day.setdefault(day, {}).setdefault(name.casefold(), name)
        if not by_day:
            return []
        return [
            "Abgehakte Artikel der Einkaufslisten und Artikel mit erfasstem Preis. Von jedem Listenartikel ist nur das letzte "
            "Abhaken bekannt; steht er wieder offen auf der Liste oder wurde er entfernt, fehlt er hier.",
            *dated([(day, ", ".join(names.values())) for day, names in by_day.items()]),
        ]

    diary = [
        (day, d) for d in (rows("diary_entries") if {"tagessummen", "lebensmittel"} & set(sel.kinds) else []) if within(day := _day(d.get("date")))
    ]
    diary.sort(key=lambda x: (x[0], _MEAL_ORDER.get(x[1].get("meal"), 9)))

    def sums() -> list[str]:
        if not diary:
            return []
        out = [
            "– = unbekannt (nicht 0), * = bei mindestens einem Lebensmittel fehlt der Wert. Tage ohne Eintrag fehlen.",
            "Datum; " + "; ".join(title for _, title, _ in _COLUMNS),
        ]
        days: dict[datetime.date, list[dict[str, Any]]] = {}
        for day, d in diary:
            days.setdefault(day, []).append(d)
        for day, entries in days.items():
            cells = []
            for key, _, digits in _COLUMNS:
                values = [_num(e.get(key)) for e in entries]
                known = [v for v in values if v is not None]
                cells.append("–" if not known else _fmt(sum(known), digits) + ("*" if len(known) < len(values) else ""))
            out.append(f"{_de(day)}; " + "; ".join(cells))
        return out

    def foods() -> list[str]:
        groups: dict[tuple[datetime.date, str], list[str]] = {}
        for day, d in diary:
            groups.setdefault((day, _MEALS.get(d.get("meal"), "")), []).append(f"{_line(d.get('name'))} {_fmt(_num(d.get('grams')) or 0, 0)} g")
        return [f"{_de(day)}, {meal}: " + "; ".join(items) for (day, meal), items in groups.items()]

    def body_values() -> list[str]:
        # Feste Erlaubnisliste der Arten; Werte aus Health Connect nur mit eigener Freigabe.
        values = [d for d in rows("body_measurements") if sel.health_connect or d.get("source") != "HEALTH_CONNECT"]
        lower = {(d.get("at"), d.get("source")): _num(d.get("value")) for d in values if d.get("type") == "BLUTDRUCK_DIA"}
        found = []
        for d in values:
            day, value, kind = _day_ms(d.get("at")), _num(d.get("value")), d.get("type")
            if value is None or not within(day):
                continue
            if kind == "BLUTDRUCK_SYS":
                dia = lower.get((d.get("at"), d.get("source")))
                found.append((day, f"Blutdruck: {_fmt(value, 0)}/{'–' if dia is None else _fmt(dia, 0)} mmHg"))
            elif kind in _BODY:
                title, unit, digits = _BODY[kind]
                found.append((day, f"{title}: {_fmt(value, digits)} {unit}"))
        return dated(found)

    def labs() -> list[str]:
        # Notiz und Praxis bzw. Ärztin/Arzt bleiben draußen: Sie gehören nicht zum Wert und nennen Dritte.
        found = []
        for d in rows("lab_values"):
            day, value = _day(d.get("date")), _num(d.get("value"))
            if value is not None and within(day):
                ref = _line(d.get("refRange"))
                text = f"{_LAB.get(d.get('type'), d.get('type'))}: {_fmt(value)} {d.get('unit', '')}"
                found.append((day, text + (f" (Normbereich laut Befund: {ref})" if ref else "")))
        return dated(found)

    def targets() -> list[str]:
        out = []
        for d in rows("targets"):
            key, value = str(d.get("key", "")), _num(d.get("value"))
            if value is not None:
                name = _TARGETS.get(key) or (_BODY[key][0] if key in _BODY else None) or _LAB.get(key) or key.removeprefix("LABOR:")
                if name:
                    out.append(_line(f"{name}: {_fmt(value)} {d.get('unit', '')}"))
        return sorted(out)

    builders = {
        "plan": plan, "einkaeufe": purchases, "tagessummen": sums, "lebensmittel": foods,
        "koerper": body_values, "labor": labs, "ziele": targets,
    }
    parts = [f"Aufzeichnungen aus Facendia, Zeitraum: {sel.period}."]
    for kind in sel.kinds:
        lines = builders[kind]()
        parts.append(f"## {KINDS[kind][0]}\n" + ("\n".join(lines) if lines else "Keine Einträge."))
    return "\n\n".join(parts)
