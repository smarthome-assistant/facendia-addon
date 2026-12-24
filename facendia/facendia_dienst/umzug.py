"""Übernahme der Ablage aus der Zeit vor dem Namenswechsel (bis 20.11.2026 „Haknook“).

Gibt es die eigene Datenbank noch nicht, sucht der Dienst in den genannten Ordnern nach der alten
Datei ``haknook.sqlite3`` (samt WAL-Datei) und übernimmt eine Kopie. Die Quelle bleibt unverändert.
Liegt die eigene Datenbank schon vor, passiert nichts. Darum ist ein zweiter Start ohne Wirkung.
"""

from __future__ import annotations

import logging
import shutil
import sqlite3
from collections.abc import Iterable
from pathlib import Path

ALTER_DB_NAME = "haknook.sqlite3"
ALTER_TOKEN_NAME = "token"

log = logging.getLogger("facendia_dienst")


def alte_ablage_uebernehmen(db_path: Path, quellen: Iterable[Path], token_name: str = "token") -> Path | None:
    """Kopiert die alte Datenbank nach ``db_path``, wenn diese fehlt. Gibt die Quelle zurück oder ``None``."""
    if db_path.exists():
        return None
    for ordner in quellen:
        alt = Path(ordner) / ALTER_DB_NAME
        if not alt.is_file():
            continue
        db_path.parent.mkdir(parents=True, exist_ok=True)
        zwischen = db_path.with_name(db_path.name + ".umzug")
        zwischen_wal = Path(str(zwischen) + "-wal")
        for rest in (zwischen, zwischen_wal, Path(str(zwischen) + "-shm")):
            rest.unlink(missing_ok=True)
        shutil.copyfile(alt, zwischen)
        alt_wal = Path(str(alt) + "-wal")
        if alt_wal.is_file():
            shutil.copyfile(alt_wal, zwischen_wal)
        # Offene Änderungen aus der WAL-Datei in die Hauptdatei schreiben und die Datei prüfen.
        try:
            db = sqlite3.connect(str(zwischen))
            try:
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
                ok = db.execute("PRAGMA integrity_check").fetchone()[0]
            finally:
                db.close()
        except sqlite3.DatabaseError as fehler:
            ok = str(fehler)
        if ok != "ok":
            for rest in (zwischen, zwischen_wal, Path(str(zwischen) + "-shm")):
                rest.unlink(missing_ok=True)
            log.warning("Alte Datenbank in %s ist beschädigt (%s) und wird nicht übernommen.", ordner, ok)
            continue
        for rest in (zwischen_wal, Path(str(zwischen) + "-shm")):
            rest.unlink(missing_ok=True)
        zwischen.replace(db_path)
        alt_token = Path(ordner) / ALTER_TOKEN_NAME
        neu_token = db_path.parent / token_name
        if alt_token.is_file() and not neu_token.exists():
            shutil.copyfile(alt_token, neu_token)
        log.info("Ablage aus der Zeit vor dem Namenswechsel übernommen (aus %s).", ordner)
        return Path(ordner)
    return None
