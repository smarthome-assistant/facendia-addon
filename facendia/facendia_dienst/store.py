"""SQLite-Ablage des Dienstes.

Eine Tabelle ``records`` für alle Haushalt-Tabellen. Jeder Schreibvorgang bekommt
eine fortlaufende Server-Folgenummer (``seq``); der Cursor eines Geräts ist die
größte Folgenummer, die es schon gesehen hat.

Eine Löschmarke an einer Liste oder einem Rezept setzt der Speicher in derselben Transaktion auch
an die Kinder (``schema.CASCADE_DELETE``), jede mit eigener Folgenummer. Gesundheitsdaten lassen sich
mit ``purge_tables`` physisch entfernen; die Folgenummern laufen danach trotzdem weiter
(Tabelle ``meta``, Schlüssel ``seq_floor``), damit kein Gerät eine spätere Änderung verpasst.

Seit 0.7.0 trägt jeder Datensatz einen Besitzer (``owner``, Teil des Primärschlüssels). Haushaltsdaten
haben ``owner = ''``; Gesundheitsdaten gehören, wenn das Add-on nach Personen trennt, der Person
(Schlüssel = Name klein geschrieben). So kollidieren gleiche Kennungen zweier Personen nicht
(``targets``: Kennung = Schlüssel des Ziels). Ältere Ablagen baut ``_migrate_owner`` beim Öffnen um.

Seit 0.8.3 hat jede Ablage eine feste Zufallskennung (``meta``, Schlüssel ``instance``), beim ersten Öffnen
erzeugt. Ping und Sync nennen sie; die App erkennt daran eine neu aufgesetzte Ablage, auch wenn deren
Folgenummern schon über dem alten Cursor liegen.
"""

from __future__ import annotations

import contextlib
import json
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Any, Iterable, Iterator

from . import schema

ORIGIN_SERVICE = "facendia-dienst"


def now_ms() -> int:
    return int(time.time() * 1000)


class Store:
    def __init__(self, path: Path | str) -> None:
        self._db = sqlite3.connect(str(path), isolation_level=None)
        self._db.row_factory = sqlite3.Row
        if str(path) != ":memory:":
            self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA synchronous=NORMAL")
        # Gelöschte Inhalte mit Nullen überschreiben statt sie als freie Seiten in der Datei zu lassen.
        # Betrifft nur echte DELETEs (Löschweg Gesundheitsdaten, Open-Prices-Ersatz), nicht Löschmarken.
        self._db.execute("PRAGMA secure_delete=ON")
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS records (
                tbl        TEXT    NOT NULL,
                owner      TEXT    NOT NULL DEFAULT '',
                id         TEXT    NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted    INTEGER NOT NULL,
                data       TEXT    NOT NULL,
                seq        INTEGER NOT NULL,
                origin     TEXT    NOT NULL,
                PRIMARY KEY (tbl, owner, id)
            );
            -- Fremde Preise aus Open Prices (ODbL): eigene Tabelle, kein Abgleich.
            CREATE TABLE IF NOT EXISTS open_prices (
                id         INTEGER PRIMARY KEY,
                barcode    TEXT    NOT NULL,
                data       TEXT    NOT NULL,
                fetched_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS open_prices_barcode ON open_prices (barcode);
            -- Kleinwerte des Speichers, z. B. die höchste je vergebene Folgenummer (seq_floor).
            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT    PRIMARY KEY,
                value INTEGER NOT NULL
            );
            -- KI-Zugriff (seit 0.12.0): Freigaben, Anleitung und gespeicherte Antworten je HA-Benutzer, kein Abgleich.
            CREATE TABLE IF NOT EXISTS ki_access (
                user  TEXT PRIMARY KEY,
                kinds TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ki_skill (
                user TEXT PRIMARY KEY,
                text TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ki_notes (
                id       TEXT    PRIMARY KEY,
                user     TEXT    NOT NULL,
                at       INTEGER NOT NULL,
                health   INTEGER NOT NULL,
                source   TEXT    NOT NULL,
                scope    TEXT    NOT NULL,
                question TEXT    NOT NULL,
                text     TEXT    NOT NULL
            );
            """
        )
        self._migrate_owner()
        self._db.execute("CREATE UNIQUE INDEX IF NOT EXISTS records_seq ON records (seq)")
        self._db.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('instance', ?)", (secrets.randbits(63),)
        )
        row = self._db.execute("SELECT value FROM meta WHERE key = 'instance'").fetchone()
        self.instance = f"{int(row['value']):016x}"

    def _migrate_owner(self) -> None:
        """Baut eine Ablage von vor 0.7.0 (Primärschlüssel ``(tbl, id)``) auf ``(tbl, owner, id)`` um.

        Alle vorhandenen Datensätze bekommen ``owner = ''``; Folgenummern und Inhalte bleiben gleich.
        Läuft in einer Transaktion, bricht also nie halb ab.
        """
        columns = {row["name"] for row in self._db.execute("PRAGMA table_info(records)")}
        if "owner" in columns:
            return
        self._db.execute("BEGIN IMMEDIATE")
        try:
            self._db.execute(
                """
                CREATE TABLE records_neu (
                    tbl        TEXT    NOT NULL,
                    owner      TEXT    NOT NULL DEFAULT '',
                    id         TEXT    NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted    INTEGER NOT NULL,
                    data       TEXT    NOT NULL,
                    seq        INTEGER NOT NULL,
                    origin     TEXT    NOT NULL,
                    PRIMARY KEY (tbl, owner, id)
                )
                """
            )
            self._db.execute(
                "INSERT INTO records_neu (tbl, owner, id, updated_at, deleted, data, seq, origin) "
                "SELECT tbl, '', id, updated_at, deleted, data, seq, origin FROM records"
            )
            self._db.execute("DROP TABLE records")
            self._db.execute("ALTER TABLE records_neu RENAME TO records")
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise

    def close(self) -> None:
        self._db.close()

    # --- intern ------------------------------------------------------------

    @staticmethod
    def _to_record(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "table": row["tbl"],
            "id": row["id"],
            "updatedAt": row["updated_at"],
            "deleted": bool(row["deleted"]),
            "data": json.loads(row["data"]),
        }

    def _max_seq(self) -> int:
        """Höchste vergebene Folgenummer – auch wenn deren Datensatz inzwischen entfernt ist."""
        return self._db.execute(
            """
            SELECT MAX(
                (SELECT COALESCE(MAX(seq), 0) FROM records),
                (SELECT COALESCE(MAX(value), 0) FROM meta WHERE key = 'seq_floor')
            )
            """
        ).fetchone()[0]

    def _row(self, table: str, record_id: str, owner: str = "") -> sqlite3.Row | None:
        return self._db.execute(
            "SELECT * FROM records WHERE tbl = ? AND owner = ? AND id = ?",
            (table, owner, record_id),
        ).fetchone()

    def _write(
        self,
        table: str,
        record_id: str,
        updated_at: int,
        deleted: bool,
        data: dict[str, Any],
        origin: str,
        owner: str = "",
    ) -> None:
        self._db.execute(
            """
            INSERT INTO records (tbl, owner, id, updated_at, deleted, data, seq, origin)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tbl, owner, id) DO UPDATE SET
                updated_at = excluded.updated_at,
                deleted    = excluded.deleted,
                data       = excluded.data,
                seq        = excluded.seq,
                origin     = excluded.origin
            """,
            (
                table,
                owner,
                record_id,
                updated_at,
                1 if deleted else 0,
                json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                self._max_seq() + 1,
                origin,
            ),
        )

    def _cascade(self, parents: Iterable[tuple[str, str]]) -> int:
        """Setzt Löschmarken an alle noch aktiven Kinder der gelöschten ``parents`` (Tabelle, Kennung).

        Läuft innerhalb der Transaktion des Aufrufers. Ein Elternteil zählt nur, wenn er nach allen
        Änderungen der Transaktion wirklich gelöscht ist. Kinder mit Löschmarke bleiben unberührt.
        Das ``updatedAt`` des Kindes ist mindestens das des Elternteils und größer als sein eigenes,
        damit die Löschung auf jedem Gerät gewinnt. Liefert die Zahl der neu markierten Kinder.
        """
        queue = list(parents)
        done: set[tuple[str, str]] = set()
        count = 0
        while queue:
            key = queue.pop(0)
            if key in done or key[0] not in schema.CASCADE_DELETE:
                continue
            done.add(key)
            parent = self._row(*key)
            if parent is None or not parent["deleted"]:
                continue
            for child_table, ref in schema.CASCADE_DELETE[key[0]]:
                rows = self._db.execute(
                    "SELECT * FROM records WHERE tbl = ? AND owner = '' AND deleted = 0",
                    (child_table,),
                ).fetchall()
                for row in rows:
                    data = json.loads(row["data"])
                    if not isinstance(data, dict) or data.get(ref) != key[1]:
                        continue
                    stamp = max(parent["updated_at"], row["updated_at"] + 1)
                    self._write(
                        child_table,
                        row["id"],
                        stamp,
                        True,
                        schema.deleted_record(data, stamp),
                        ORIGIN_SERVICE,
                    )
                    count += 1
                    queue.append((child_table, row["id"]))
        return count

    @contextlib.contextmanager
    def transaction(self) -> Iterator[None]:
        """Alles oder nichts: mehrere Schreibvorgänge in einer Transaktion (verschachtelt zählt nur die äußere).

        Darin darf nicht gewartet werden (kein ``await``): Die Verbindung ist für alle Anfragen dieselbe.
        """
        if self._db.in_transaction:
            yield
            return
        self._db.execute("BEGIN IMMEDIATE")
        try:
            yield
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise

    def stand(self) -> str:
        """Kennung des Datenstands: ändert sich mit jedem Schreiben und Löschen."""
        count = self._db.execute("SELECT COUNT(*) FROM records").fetchone()[0]
        return f"{self.instance}.{self._max_seq()}.{count}"

    # --- Abgleich ----------------------------------------------------------

    def sync(
        self,
        device_id: str,
        cursor: int,
        changes: Iterable[dict[str, Any]],
        owner: str = "",
    ) -> tuple[int, list[dict[str, Any]]]:
        """Übernimmt ``changes`` und liefert (neuer Cursor, Änderungen für das Gerät).

        ``owner`` ist die Person der Anfrage (``''`` = keine bzw. keine Trennung). Gesundheitsdaten
        werden unter ihr gespeichert, Haushaltsdaten immer unter ``''``. Zurück gehen nur Datensätze
        mit ``owner`` ``''`` oder gleich ``owner`` – Gesundheitsdaten anderer Personen nie.

        Konfliktregel: Das größere ``updatedAt`` gewinnt; bei Gleichstand bleibt
        der Server-Stand. Zurück gehen alle Datensätze mit Folgenummer > Cursor,
        die nicht aus genau dieser Anfrage stammen. Verliert eine Änderung des
        Geräts, bekommt es den Server-Stand in jedem Fall zurück (auch wenn er
        vor dem Cursor liegt), damit beide Seiten gleich bleiben.
        """
        accepted: set[tuple[str, str]] = set()
        rejected: set[tuple[str, str]] = set()
        deleted_parents: list[tuple[str, str]] = []
        self._db.execute("BEGIN IMMEDIATE")
        try:
            for change in changes:
                key = (change["table"], change["id"])
                record_owner = self.owner_for(change["table"], owner)
                row = self._row(*key, record_owner)
                if row is None or change["updatedAt"] > row["updated_at"]:
                    self._write(
                        change["table"],
                        change["id"],
                        change["updatedAt"],
                        change["deleted"],
                        change["data"],
                        device_id,
                        record_owner,
                    )
                    accepted.add(key)
                    rejected.discard(key)
                    if change["deleted"] and key[0] in schema.CASCADE_DELETE:
                        deleted_parents.append(key)
                elif key not in accepted:
                    rejected.add(key)

            # Erst nach allen Änderungen der Anfrage: Kinder, die das Gerät selbst schon gelöscht
            # mitgeschickt hat, sind dann markiert und werden nicht noch einmal angefasst. Die neu
            # markierten Kinder stehen nicht in ``accepted`` und gehen deshalb auch an dieses Gerät.
            self._cascade(deleted_parents)

            new_cursor = self._max_seq()
            # Cursor aus einer anderen (z. B. neu angelegten) Ablage: alles liefern.
            since = cursor if cursor <= new_cursor else 0
            out: list[dict[str, Any]] = []
            seen: set[tuple[str, str]] = set()
            for row in self._db.execute(
                "SELECT * FROM records WHERE seq > ? AND owner IN ('', ?) ORDER BY seq",
                (since, owner),
            ):
                key = (row["tbl"], row["id"])
                if key in accepted:
                    continue
                seen.add(key)
                out.append(self._to_record(row))
            for key in sorted(rejected - seen):
                row = self._row(*key, self.owner_for(key[0], owner))
                if row is not None:
                    out.append(self._to_record(row))
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        return new_cursor, out

    # --- Besitzer ------------------------------------------------------------

    @staticmethod
    def owner_for(table: str, owner: str) -> str:
        """Besitzer, unter dem ein Datensatz von ``table`` liegt: Haushaltsdaten immer ``''``."""
        return owner if table in schema.HEALTH_TABLES else ""

    def assign_unowned(self, tables: Iterable[str], owner: str) -> int:
        """Gibt alle Datensätze der ``tables`` ohne Besitzer an ``owner`` (Einschalten der Trennung).

        Liegt unter ``owner`` schon ein Datensatz mit derselben Kennung, bleibt der neuere
        (größeres ``updatedAt``; bei Gleichstand der schon zugeordnete). Folgenummern bleiben gleich:
        Die Geräte haben diese Datensätze schon. Liefert die Zahl der zugeordneten Datensätze.
        """
        names = sorted(set(tables))
        if not owner or not names:
            return 0
        marks = ",".join("?" for _ in names)
        count = 0
        self._db.execute("BEGIN IMMEDIATE")
        try:
            rows = self._db.execute(
                f"SELECT tbl, id, updated_at FROM records WHERE owner = '' AND tbl IN ({marks})",
                names,
            ).fetchall()
            for row in rows:
                existing = self._row(row["tbl"], row["id"], owner)
                if existing is not None:
                    if existing["updated_at"] >= row["updated_at"]:
                        self._db.execute(
                            "DELETE FROM records WHERE tbl = ? AND owner = '' AND id = ?",
                            (row["tbl"], row["id"]),
                        )
                        continue
                    self._db.execute(
                        "DELETE FROM records WHERE tbl = ? AND owner = ? AND id = ?",
                        (row["tbl"], owner, row["id"]),
                    )
                self._db.execute(
                    "UPDATE records SET owner = ? WHERE tbl = ? AND owner = '' AND id = ?",
                    (owner, row["tbl"], row["id"]),
                )
                count += 1
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        return count

    # --- Komfort-Endpunkte ---------------------------------------------------

    def get(self, table: str, record_id: str, owner: str = "") -> dict[str, Any] | None:
        row = self._row(table, record_id, self.owner_for(table, owner))
        return None if row is None else self._to_record(row)

    def list_active(self, table: str, owner: str = "") -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM records WHERE tbl = ? AND owner = ? AND deleted = 0",
            (table, self.owner_for(table, owner)),
        )
        return [self._to_record(row) for row in rows]

    def next_updated_at(self, table: str, record_id: str, owner: str = "") -> int:
        """Zeitstempel für eine Änderung durch den Dienst, die sicher gewinnt."""
        row = self._row(table, record_id, self.owner_for(table, owner))
        now = now_ms()
        return now if row is None else max(now, row["updated_at"] + 1)

    def put(
        self,
        table: str,
        record_id: str,
        updated_at: int,
        deleted: bool,
        data: dict[str, Any],
        owner: str = "",
    ) -> dict[str, Any]:
        """Schreibt einen Datensatz im Namen des Dienstes (Komfort-Endpunkte, Weboberfläche).

        Eine Löschmarke an einer Liste oder einem Rezept erreicht in derselben Transaktion die Kinder.
        ``owner`` gilt nur für Gesundheitsdaten (siehe ``owner_for``).
        """
        owner = self.owner_for(table, owner)
        with self.transaction():
            self._write(table, record_id, updated_at, deleted, data, ORIGIN_SERVICE, owner)
            if deleted and not owner:
                self._cascade([(table, record_id)])
        record = self.get(table, record_id, owner)
        assert record is not None
        return record

    # --- Löschweg Gesundheitsdaten ---------------------------------------------

    def purge_tables(self, tables: Iterable[str], owner: str | None = None) -> int:
        """Entfernt alle Datensätze der ``tables`` physisch (keine Löschmarken) und gibt den Platz frei.

        ``owner`` = ``None``: aller Besitzer; sonst nur die dieses Besitzers (einer Person).

        Eine Verlaufs- oder Protokolltabelle gibt es nicht: ``records`` hält je Datensatz nur den
        letzten Stand, danach steht also keine Kopie mehr in der Ablage. ``secure_delete`` (beim Öffnen
        gesetzt) überschreibt die Inhalte in den Seiten mit Nullen; ``VACUUM`` baut die Datei neu und
        verkleinert sie; ``wal_checkpoint(TRUNCATE)`` leert danach die WAL-Datei, in der sonst ältere
        Fassungen der Seiten stehen könnten. Die höchste Folgenummer bleibt in ``meta`` erhalten.
        Liefert die Zahl der entfernten Datensätze.
        """
        names = sorted(set(tables))
        if not names:
            return 0
        marks = ",".join("?" for _ in names)
        self._db.execute("BEGIN IMMEDIATE")
        try:
            self._db.execute(
                "INSERT INTO meta (key, value) VALUES ('seq_floor', ?) "
                "ON CONFLICT (key) DO UPDATE SET value = MAX(value, excluded.value)",
                (self._max_seq(),),
            )
            if owner is None:
                count = self._db.execute(
                    f"DELETE FROM records WHERE tbl IN ({marks})", names
                ).rowcount
            else:
                count = self._db.execute(
                    f"DELETE FROM records WHERE tbl IN ({marks}) AND owner = ?", [*names, owner]
                ).rowcount
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        self._db.execute("VACUUM")
        self._db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
        return count

    def count_tables(self, tables: Iterable[str], owner: str | None = None) -> int:
        """Zahl aller gespeicherten Datensätze der ``tables``, auch der mit Löschmarke.

        ``owner`` = ``None``: aller Besitzer; sonst nur die dieses Besitzers.
        """
        names = sorted(set(tables))
        if not names:
            return 0
        marks = ",".join("?" for _ in names)
        if owner is None:
            return self._db.execute(
                f"SELECT COUNT(*) FROM records WHERE tbl IN ({marks})", names
            ).fetchone()[0]
        return self._db.execute(
            f"SELECT COUNT(*) FROM records WHERE tbl IN ({marks}) AND owner = ?", [*names, owner]
        ).fetchone()[0]

    # --- KI-Zugriff ------------------------------------------------------------

    def ki_released(self, user: str) -> list[str]:
        """Vom Benutzer freigegebene Datenarten; ab Werk keine."""
        row = self._db.execute("SELECT kinds FROM ki_access WHERE user = ?", (user,)).fetchone()
        return [] if row is None else [k for k in row["kinds"].split(",") if k]

    def set_ki_released(self, user: str, kinds: Iterable[str]) -> None:
        self._db.execute(
            "INSERT INTO ki_access (user, kinds) VALUES (?, ?) ON CONFLICT (user) DO UPDATE SET kinds = excluded.kinds",
            (user, ",".join(kinds)),
        )

    def ki_skill(self, user: str) -> str | None:
        """Eigene Anweisung des Benutzers, sonst None (= Vorgabe)."""
        row = self._db.execute("SELECT text FROM ki_skill WHERE user = ?", (user,)).fetchone()
        return None if row is None else row["text"]

    def set_ki_skill(self, user: str, text: str | None) -> None:
        if text is None:
            self._db.execute("DELETE FROM ki_skill WHERE user = ?", (user,))
        else:
            self._db.execute(
                "INSERT INTO ki_skill (user, text) VALUES (?, ?) ON CONFLICT (user) DO UPDATE SET text = excluded.text",
                (user, text),
            )

    def ki_notes(self, user: str, health: bool) -> list[dict[str, Any]]:
        """Gespeicherte Antworten des Benutzers, neueste zuerst; mit Gesundheitsdaten nur, wenn ``health``."""
        rows = self._db.execute(
            "SELECT id, at, source, scope, question, text FROM ki_notes WHERE user = ? AND health <= ? "
            "ORDER BY at DESC, id",
            (user, 1 if health else 0),
        )
        return [dict(row) for row in rows]

    def add_ki_note(
        self, user: str, *, health: bool, source: str, scope: str, question: str, text: str
    ) -> None:
        self._db.execute(
            "INSERT INTO ki_notes (id, user, at, health, source, scope, question, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (secrets.token_hex(16), user, now_ms(), 1 if health else 0, source, scope, question, text),
        )

    def delete_ki_note(self, user: str, note_id: str) -> bool:
        return self._db.execute("DELETE FROM ki_notes WHERE user = ? AND id = ?", (user, note_id)).rowcount > 0

    def purge_ki_health(self, users: Iterable[str] | None = None) -> int:
        """Löscht gespeicherte Antworten aus Gesundheitsdaten: aller Benutzer oder nur der genannten."""
        if users is None:
            return self._db.execute("DELETE FROM ki_notes WHERE health = 1").rowcount
        return sum(
            self._db.execute("DELETE FROM ki_notes WHERE health = 1 AND user = ?", (user,)).rowcount for user in users
        )

    # --- Open Prices (fremde Preise, getrennt) ---------------------------------

    def replace_open_prices(
        self, barcode: str, prices: Iterable[dict[str, Any]], fetched_at: int
    ) -> None:
        """Ein neuer Abruf ersetzt alle gespeicherten Preise des Barcodes."""
        self._db.execute("BEGIN IMMEDIATE")
        try:
            self._db.execute("DELETE FROM open_prices WHERE barcode = ?", (barcode,))
            for price in prices:
                self._db.execute(
                    "INSERT OR REPLACE INTO open_prices (id, barcode, data, fetched_at) VALUES (?, ?, ?, ?)",
                    (
                        price["id"],
                        barcode,
                        json.dumps(price, ensure_ascii=False, separators=(",", ":")),
                        fetched_at,
                    ),
                )
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise

    def open_prices(self, barcode: str) -> list[dict[str, Any]]:
        """Gespeicherte Preise eines Barcodes, neueste zuerst, je mit ``fetchedAt``."""
        rows = self._db.execute(
            "SELECT data, fetched_at FROM open_prices WHERE barcode = ?", (barcode,)
        )
        prices = [{**json.loads(row["data"]), "fetchedAt": row["fetched_at"]} for row in rows]
        prices.sort(key=lambda price: (price["date"], price["id"]), reverse=True)
        return prices
