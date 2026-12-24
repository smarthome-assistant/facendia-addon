#!/command/with-contenv bashio
# shellcheck shell=bash
set -e

export FACENDIA_DATA_DIR="/data"
export FACENDIA_HOST="0.0.0.0"
export FACENDIA_PORT="8099"
# Weboberfläche für Ingress (muss zu ingress_port in config.yaml passen).
export FACENDIA_INGRESS_PORT="8100"
# Listen-Optionen (gesundheitsdaten_benutzer, gesundheitsdaten_personen) liest der Dienst selbst aus
# der Optionsdatei des Supervisors; so bleiben Namen mit Leerzeichen ganz und Token aus der Shell.
export FACENDIA_OPTIONS_FILE="/data/options.json"

if bashio::config.has_value 'token'; then
    # Der Wert wird nur an den Dienst gereicht und nie ausgegeben.
    FACENDIA_TOKEN="$(bashio::config 'token')"
    export FACENDIA_TOKEN
    bashio::log.info "Token aus den Add-on-Optionen wird verwendet."
else
    bashio::log.warning "Kein Token in den Optionen gesetzt. Der Dienst erzeugt einen zufälligen Token, der nicht angezeigt wird."
    bashio::log.warning "Bitte unter Konfiguration einen eigenen langen Token eintragen und das Add-on neu starten."
fi

if bashio::config.true 'gesundheitsdaten'; then
    export FACENDIA_HEALTH="1"
    bashio::log.info "Gesundheitsdaten werden angenommen (Option gesundheitsdaten). Sie liegen dann im Add-on und in der Sicherung."
else
    export FACENDIA_HEALTH="0"
    bashio::log.info "Gesundheitsdaten werden abgelehnt und bleiben auf dem Handy."
fi

bashio::log.info "Facendia-Dienst startet auf Port 8099, Weboberfläche über Ingress (Port 8100)."
exec python3 -m facendia_dienst
