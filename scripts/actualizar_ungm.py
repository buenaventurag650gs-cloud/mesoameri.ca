#!/usr/bin/env python3
"""Actualiza data/ungm_vigentes.json con los avisos de compras de Naciones
Unidas (UNGM) que siguen abiertos para nuestros países.

Qué es UNGM: el portal común de compras del sistema ONU. Publican ahí más de
30 organismos (PNUD, UNOPS, FAO, UNICEF, OIT, OIM, OMS/OPS, CEPAL…). El
fetcher que ya teníamos de PNUD cubre solo uno de ellos; esto trae el resto.

Por qué un robot aparte y no un fetcher en vivo (igual que Guatemala y
Honduras, pero por otra razón):
  1. UNGM no tiene API. Hay que pedir la página de búsqueda, sacarle un
     token antifalsificación, y recién entonces hacer el POST de búsqueda,
     manteniendo la cookie de sesión. Tres pasos encadenados.
  2. La respuesta es HTML, no datos: unos 90 KB por página de 15 avisos.
     Toda la región son ~6 páginas (~540 KB) que hay que leer y desarmar.
     Eso no entra en los 10 ms de CPU del plan gratuito de Cloudflare.

ADVERTENCIA: esto es lectura de HTML, no una API con contrato estable. Si
UNGM rediseña su página de resultados, este script deja de encontrar los
campos y hay que ajustarlo. Por eso, si una corrida no logra leer NADA, NO
se toca el archivo: se deja el del día anterior en vez de vaciarlo (mismo
criterio que Honduras).

robots.txt de ungm.org permite leer /Public/Notice y /Public/Notice/Search
(solo bloquea la descarga masiva de documentos adjuntos, que no usamos).
"""

from __future__ import annotations

import html as html_mod
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from http.cookiejar import CookieJar

BASE = "https://www.ungm.org"
PAGINA_BUSQUEDA = f"{BASE}/Public/Notice"
ENDPOINT_BUSQUEDA = f"{BASE}/Public/Notice/Search"

# IDs de país según el selector del propio UNGM (confirmados en vivo).
PAISES = {
    2340: ("CR", "Costa Rica"),
    2377: ("GT", "Guatemala"),
    2382: ("HN", "Honduras"),
    2354: ("SV", "El Salvador"),
    2441: ("NI", "Nicaragua"),
    2449: ("PA", "Panamá"),
    2313: ("BZ", "Belice"),
    2350: ("DO", "República Dominicana"),
    2425: ("MX", "México"),
}

# Cómo viene escrito el país en la tabla de resultados → nuestro código ISO.
PAIS_TEXTO_A_ISO = {
    "costa rica": "CR",
    "guatemala": "GT",
    "honduras": "HN",
    "el salvador": "SV",
    "nicaragua": "NI",
    "panama": "PA",
    "panamá": "PA",
    "belize": "BZ",
    "belice": "BZ",
    "dominican republic": "DO",
    "mexico": "MX",
    "méxico": "MX",
    "multiple destinations": "MULTI",
}

PAGE_SIZE = 15  # tope real del endpoint: con 50 responde 400
MAX_PAGINAS = 15  # red de seguridad (~225 avisos); hoy la región usa ~6
TIMEOUT = 60
REINTENTOS = 3
ESPERA_REINTENTO = 10
PAUSA_ENTRE_PAGINAS = 1.0  # cortesía con el servidor
USER_AGENT = "mesoamerica-bot/0.1 (+contact: planoexactocr@gmail.com)"
OUT_PATH = "data/ungm_vigentes.json"

MESES = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


# ---------------------------------------------------------------- utilidades

def limpiar(texto: str) -> str:
    """Quita etiquetas HTML sobrantes, decodifica entidades (&#211; → Ó) y
    normaliza los espacios."""
    sin_tags = re.sub(r"<[^>]+>", " ", texto)
    return re.sub(r"\s+", " ", html_mod.unescape(sin_tags)).strip()


def fecha_ungm(texto: str) -> datetime | None:
    """Convierte '22-Dec-2026 23:59 (GMT -6.00)' a datetime con zona horaria.
    También acepta solo la fecha ('01-Dec-2026'), que es como viene la de
    publicación."""
    m = re.search(r"(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2}))?", texto)
    if not m:
        return None
    dia, mes_txt, año, hora, minuto = m.groups()
    mes = MESES.get(mes_txt.lower())
    if not mes:
        return None

    # El desfase horario viene aparte, como "(GMT -6.00)".
    tz = timezone.utc
    mz = re.search(r"GMT\s*([+-])\s*(\d{1,2})[.:](\d{2})", texto)
    if mz:
        signo, hh, mm = mz.groups()
        delta = timedelta(hours=int(hh), minutes=int(mm))
        tz = timezone(-delta if signo == "-" else delta)

    return datetime(
        int(año), mes, int(dia), int(hora or 0), int(minuto or 0), tzinfo=tz
    )


# ------------------------------------------------------------------ descarga

def abrir_sesion() -> tuple[urllib.request.OpenerDirector, str]:
    """Pide la página de búsqueda y devuelve el opener (que ya guarda la
    cookie de sesión) junto con el token antifalsificación que esa página
    trae escondido. UNGM rechaza con 400 cualquier búsqueda sin ese par."""
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(CookieJar())
    )
    opener.addheaders = [("User-Agent", USER_AGENT)]
    with opener.open(PAGINA_BUSQUEDA, timeout=TIMEOUT) as r:
        pagina = r.read().decode("utf-8", errors="replace")
    m = re.search(
        r'name="__RequestVerificationToken"[^>]*value="([^"]+)"', pagina
    )
    if not m:
        raise RuntimeError(
            "no se encontró el token en la página de búsqueda "
            "(¿UNGM cambió el formulario?)"
        )
    return opener, m.group(1)


def pedir_pagina(opener, token: str, indice: int) -> str:
    """Trae una página de resultados (HTML) con los filtros ya aplicados:
    solo nuestros países y solo avisos cuyo plazo todavía no venció."""
    hoy = datetime.now(timezone.utc).strftime("%d-%b-%Y")
    cuerpo = {
        "PageIndex": indice,
        "PageSize": PAGE_SIZE,
        "Title": "",
        "Description": "",
        "Reference": "",
        "PublishedFrom": "",
        "PublishedTo": hoy,
        "DeadlineFrom": hoy,  # plazo que todavía no vence
        "DeadlineTo": "",
        "Countries": list(PAISES.keys()),
        "Agencies": [],
        "UNSPSCs": [],
        "NoticeTypes": [],
        "SortField": "Deadline",
        "SortAscending": True,
        "isPicker": False,
        "IsSustainable": False,
        "IsActive": True,
        "NoticeDisplayType": None,
        "TypeOfCompetitions": [],
    }
    datos = json.dumps(cuerpo).encode("utf-8")
    req = urllib.request.Request(
        ENDPOINT_BUSQUEDA,
        data=datos,
        headers={
            "Content-Type": "application/json",
            "Accept": "*/*",
            "RequestVerificationToken": token,
            "X-Requested-With": "XMLHttpRequest",
            "User-Agent": USER_AGENT,
            "Referer": PAGINA_BUSQUEDA,
        },
    )
    with opener.open(req, timeout=TIMEOUT) as r:
        return r.read().decode("utf-8", errors="replace")


# -------------------------------------------------------------------- lector

def filas_de(html: str) -> list[str]:
    """Parte el HTML en una cadena por aviso."""
    trozos = re.split(r'<div role="row"', html)
    return ['<div role="row"' + t for t in trozos[1:]]


def leer_fila(fila: str, ahora: datetime) -> dict | None:
    m_id = re.search(r'data-noticeid="(\d+)"', fila)
    if not m_id:
        return None
    notice_id = m_id.group(1)

    m_tit = re.search(
        r'class="ungm-title ungm-title--small">(.*?)</span>', fila, re.S
    )
    titulo = limpiar(m_tit.group(1)) if m_tit else ""
    if not titulo:
        return None

    m_plazo = re.search(
        r'class="tableCell resultInfo1 deadline"[^>]*>\s*<span>(.*?)</span>',
        fila,
        re.S,
    )
    cierre = fecha_ungm(limpiar(m_plazo.group(1))) if m_plazo else None
    if cierre is None or cierre < ahora:
        return None  # sin plazo legible, o ya cerró

    m_org = re.search(
        r'class="tableCell resultAgency">\s*<span>(.*?)</span>', fila, re.S
    )
    organismo = limpiar(m_org.group(1)) if m_org else ""

    m_tipo = re.search(r"<label for='([^']*)'", fila)
    tipo = limpiar(m_tipo.group(1)) if m_tipo else ""

    m_ref = re.search(
        r'data-description="Reference">\s*<span>(.*?)</span>', fila, re.S
    )
    referencia = limpiar(m_ref.group(1)) if m_ref else ""

    # Las celdas "sueltas" (sin clase extra) son, en orden: fecha de
    # publicación, tipo de aviso y país. Tomamos la primera y la última.
    sueltas = re.findall(
        r'<div role="cell" class="tableCell">\s*<span>(.*?)</span>', fila, re.S
    )
    publicada = fecha_ungm(limpiar(sueltas[0])) if sueltas else None
    pais_txt = limpiar(sueltas[-1]) if sueltas else ""
    iso = PAIS_TEXTO_A_ISO.get(pais_txt.lower(), "MULTI")

    return {
        "notice_id": notice_id,
        "country": iso,
        "country_text": pais_txt,
        "agency": organismo,
        "title": titulo,
        "type": tipo,
        "reference": referencia,
        "publish_date": publicada.date().isoformat() if publicada else None,
        "close_date": cierre.astimezone(timezone.utc).isoformat(),
        "source_url": f"{BASE}/Public/Notice/{notice_id}",
    }


# ---------------------------------------------------------------------- main

def main() -> None:
    ahora = datetime.now(timezone.utc)

    opener = token = None
    for intento in range(1, REINTENTOS + 1):
        try:
            opener, token = abrir_sesion()
            break
        except Exception as e:  # noqa: BLE001
            print(f"  abrir sesión, intento {intento}/{REINTENTOS}: {e}")
            if intento < REINTENTOS:
                time.sleep(ESPERA_REINTENTO)
    if opener is None:
        print(
            "ADVERTENCIA: no se pudo abrir sesión con UNGM. "
            f"No se toca {OUT_PATH} — se deja el de la corrida anterior."
        )
        return

    vistos: dict[str, dict] = {}
    paginas_ok = 0

    for indice in range(MAX_PAGINAS):
        try:
            html = pedir_pagina(opener, token, indice)
        except Exception as e:  # noqa: BLE001
            print(f"  página {indice}: falló ({e}), se corta acá")
            break

        filas = filas_de(html)
        if not filas:
            break
        paginas_ok += 1

        for fila in filas:
            item = leer_fila(fila, ahora)
            if item:
                vistos[item["notice_id"]] = item

        print(f"  página {indice}: {len(filas)} avisos, {len(vistos)} vigentes acumulados")
        if len(filas) < PAGE_SIZE:
            break
        time.sleep(PAUSA_ENTRE_PAGINAS)

    if paginas_ok == 0:
        print(
            "ADVERTENCIA: no se pudo leer ninguna página. "
            f"No se toca {OUT_PATH}."
        )
        return

    if not vistos:
        # Se leyó bien pero no quedó nada: puede ser real (fin de año, poca
        # actividad) o que UNGM cambió el HTML y ya no encontramos los campos.
        # No distinguimos, así que preferimos no borrar lo que había.
        print(
            "ADVERTENCIA: se leyeron páginas pero no se extrajo ningún aviso "
            f"(¿cambió el HTML de UNGM?). No se toca {OUT_PATH}."
        )
        return

    resultado = sorted(vistos.values(), key=lambda x: x["close_date"])
    print(f"Total vigentes: {len(resultado)} (en {paginas_ok} páginas)")

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(
            {"actualizado": ahora.isoformat(), "avisos": resultado},
            f,
            ensure_ascii=False,
            indent=2,
        )
    print(f"Escrito {OUT_PATH}")


if __name__ == "__main__":
    main()
