"""Start des Dienstes: ``python -m facendia_dienst [--data-dir …] [--port 8099]``.

Im selben Prozess laufen zwei Server mit derselben Ablage: der Abgleich (Port 8099, Token)
und, wenn ``FACENDIA_INGRESS_PORT`` nicht 0 ist, die Weboberfläche für Home-Assistant-Ingress
(Vorgabe 8100, nur von der Supervisor-Adresse erreichbar).
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
import os
import signal
from pathlib import Path

from aiohttp import web

from . import __version__
from .app import create_app
from .config import TOKEN_FILE_NAME, Config, load_config
from .ingress import create_ingress_app
from .store import Store
from .umzug import alte_ablage_uebernehmen

ACCESS_LOG_FORMAT = '%a "%r" %s %b %Tfs'


async def serve(config: Config) -> None:
    log = logging.getLogger("facendia_dienst")
    # Namenswechsel 20.11.2026: alte Ablage einmalig übernehmen (eigener Ordner, dann FACENDIA_UMZUG_DIR).
    quellen = [config.data_dir]
    umzug = os.environ.get("FACENDIA_UMZUG_DIR", "")
    if umzug:
        quellen.append(Path(umzug))
    alte_ablage_uebernehmen(config.db_path, quellen, TOKEN_FILE_NAME)
    store = Store(config.db_path)
    runners: list[web.AppRunner] = []
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        # Unter Windows gibt es keine Signal-Handler in der Ereignisschleife; dort beendet Strg+C.
        with contextlib.suppress(NotImplementedError, RuntimeError, AttributeError):
            loop.add_signal_handler(signum, stop.set)
    try:
        runner = web.AppRunner(create_app(config, store=store), access_log_format=ACCESS_LOG_FORMAT)
        await runner.setup()
        runners.append(runner)
        await web.TCPSite(runner, config.host, config.port).start()
        log.info("Abgleich auf %s:%d.", config.host, config.port)
        if config.ingress_port:
            # Ohne Zugriffsprotokoll: die Oberfläche fragt oft nach, das Protokoll liefe sonst voll.
            ingress = web.AppRunner(create_ingress_app(config, store), access_log=None)
            await ingress.setup()
            runners.append(ingress)
            await web.TCPSite(ingress, config.host, config.ingress_port).start()
            log.info(
                "Weboberfläche (Ingress) auf %s:%d, erlaubt für %s.",
                config.host,
                config.ingress_port,
                ", ".join(config.ingress_allow),
            )
        log.info("Gesundheitsdaten: %s.", "angenommen" if config.health else "abgelehnt")
        if config.health and config.separate:
            # Nur Anzahlen, keine Namen: das Protokoll landet in Sicherungen und Fehlerberichten.
            log.info(
                "Gesundheitsdaten nach Person getrennt: %d Personen, davon %d mit eigenem Token.",
                len(config.persons),
                sum(1 for person in config.persons if person.token),
            )
        elif config.health and config.ingress_port:
            log.info(
                "Gesundheitsdaten in der Weboberfläche für %d Home-Assistant-Benutzer freigegeben.",
                len(config.health_users),
            )
        await stop.wait()
    finally:
        for runner in reversed(runners):
            await runner.cleanup()
        store.close()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="facendia_dienst", description="Facendia-Dienst (Abgleich-Protokoll v1)"
    )
    parser.add_argument("--data-dir", help="Datenverzeichnis (sonst FACENDIA_DATA_DIR)")
    parser.add_argument("--host", help="Bind-Adresse (sonst FACENDIA_HOST, Vorgabe 127.0.0.1)")
    parser.add_argument("--port", type=int, help="Port (sonst FACENDIA_PORT, Vorgabe 8099)")
    parser.add_argument("--options-file", help="JSON-Optionsdatei (sonst FACENDIA_OPTIONS_FILE)")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    log = logging.getLogger("facendia_dienst")

    config = load_config(
        data_dir=args.data_dir,
        host=args.host,
        port=args.port,
        options_file=args.options_file,
    )
    log.info("Facendia-Dienst %s, Datenverzeichnis %s", __version__, config.data_dir)
    # Nur die Herkunft des Tokens nennen, nie den Wert.
    if config.token_source == "erzeugt":
        log.warning(
            "Es war kein Token gesetzt. Ein zufälliger Token wurde erzeugt und in %s "
            "gespeichert; er wird nicht angezeigt.",
            config.data_dir / TOKEN_FILE_NAME,
        )
    else:
        log.info("Token-Herkunft: %s", config.token_source)

    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(serve(config))


if __name__ == "__main__":
    main()
