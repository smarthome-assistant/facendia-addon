# Offizielles Home-Assistant-Basisimage mit Python (Alpine, mehrere Architekturen).
# Fester FROM-Eintrag: Der Supervisor übergibt BUILD_FROM seit 2026.04 nicht mehr.
FROM ghcr.io/home-assistant/base-python:3.13-alpine3.24

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/opt/facendia

RUN pip3 install --no-cache-dir "aiohttp>=3.9,<4"

# Der Dienst-Code samt Weboberfläche (facendia_dienst/web) wird von sync_dienst.ps1 aus
# dienst\facendia_dienst hierher kopiert.
COPY facendia_dienst /opt/facendia/facendia_dienst
COPY run.sh /run.sh
# Zeilenenden absichern (Bearbeitung unter Windows) und ausführbar machen.
RUN sed -i 's/\r$//' /run.sh && chmod a+x /run.sh

CMD ["/run.sh"]
