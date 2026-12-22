#!/usr/bin/env python3
"""Actualiza data/honducompras_vigentes.json con las licitaciones de Honduras
que siguen vigentes (en recepción de ofertas) ahora mismo.

Por qué este script existe (y no un fetcher en vivo en el Worker): igual
razón que Guatemala (ver scripts/actualizar_guatecompras.py) — el archivo
anual de HonduCompras pesa varios MB con TODO el país sin filtrar, y
descomprimir + filtrar eso en cada invocación no entra en el límite de
cómputo del plan gratuito de Cloudflare. El filtrado pesado se hace acá.

Fuente: ONCAE (Oficina Normativa de Contratación y Adquisiciones del
Estado), el ente que publica los datos abiertos OCDS de Honduras. Esta es
la fuente PRIMARIA directa — no un espejo — tal como la usa el propio
scraper oficial de Open Contracting Partnership (kingfisher-collect,
spider "honduras_oncae"):
  http://181.210.15.175/datosabiertos/HC1/HC1_datos_<año>.zip
(HC1 = HonduCompras 1.0, el sistema de licitaciones/concursos — a
diferencia de DDC "Difusión Directa de Contratos", que son contratos ya
adjudicados sin fase de oferta, y CE "Catálogo Electrónico", que son
órdenes de compra, no licitaciones).

ADVERTENCIA CONOCIDA: este servidor (una IP directa del gobierno
hondureño, sin CDN) es intermitente — puede estar caído por horas o días.
Por eso: (a) cada año se descarga con reintentos y tiempo de espera
generoso, (b) si TODOS los años fallan, el script NO toca
data/honducompras_vigentes.json — se deja el archivo del día anterior tal
cual, en vez de vaciarlo. Mejor datos de ayer que ningún dato.

Cómo funciona:
1. Por cada año en AÑOS_ATRAS (actual + anteriores, por si una licitación
   publicada a fin de año pasado todavía no cierra), se baja
   HC1_datos_<año>.zip y se lee "main.csv" de adentro (una fila por
   proceso, ya con el estado más reciente — equivalente al compiledRelease
   de Guatemala pero con columnas planas, ej. "tender_status").
2. Se queda con las filas en tender_status == "active" cuya fecha de
   cierre (tender_tenderPeriod_endDate) todavía no pasó — ONCAE no
   siempre actualiza el estado apenas cierra una oferta, así que esta
   doble verificación es necesaria (se confirmó revisando datos reales).
3. Se escribe data/honducompras_vigentes.json en el formato que espera
   src/fetchers/honducompras.ts.
"""

from __future__ import annotations

import csv
import io
import json
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone

BASE_URL = "http://181.210.15.175/datosabiertos/HC1/HC1_datos_{year}.zip"
AÑOS_ATRAS = 2  # año actual + 1 anterior
TIMEOUT = 180  # segundos por descarga — el servidor es lento
REINTENTOS = 3
ESPERA_ENTRE_REINTENTOS = 15  # segundos
USER_AGENT = "mesoamerica-bot/0.1 (+contact: planoexactocr@gmail.com)"
OUT_PATH = "data/honducompras_vigentes.json"
PORTAL_URL = "https://www.honducompras.gob.hn/"


def obtener_bytes_con_reintentos(url: str) -> bytes | None:
    for intento in range(1, REINTENTOS + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001 — el servidor de ONCAE es intermitente
            print(f"    intento {intento}/{REINTENTOS} falló: {e}")
            if intento < REINTENTOS:
                time.sleep(ESPERA_ENTRE_REINTENTOS)
    return None


def años_a_revisar(n: int) -> list[int]:
    hoy = datetime.now(timezone.utc)
    return [hoy.year - i for i in range(n)]


def procesar_año(year: int, ahora: datetime) -> list[dict] | None:
    """Devuelve la lista de licitaciones vigentes de ese año, o None si no
    se pudo descargar nada (para distinguir de 'se descargó pero no había
    ninguna vigente', que es una lista vacía válida)."""
    url = BASE_URL.format(year=year)
    print(f"  {year}: descargando {url}")
    contenido = obtener_bytes_con_reintentos(url)
    if contenido is None:
        print(f"  {year}: no se pudo descargar tras {REINTENTOS} intentos, se omite este año")
        return None

    try:
        with zipfile.ZipFile(io.BytesIO(contenido)) as zf:
            with zf.open("main.csv") as f:
                texto = io.TextIOWrapper(f, encoding="utf-8", newline="")
                lector = csv.DictReader(texto)
                filas = list(lector)
    except Exception as e:  # noqa: BLE001 — zip corrupto o estructura inesperada
        print(f"  {year}: ERROR leyendo el ZIP ({e}), se omite este año")
        return None

    out = []
    for fila in filas:
        status = (fila.get("tender_status") or "").strip()
        if status != "active":
            continue
        end_raw = (fila.get("tender_tenderPeriod_endDate") or "").strip()
        if not end_raw:
            continue
        try:
            cierre = datetime.fromisoformat(end_raw)
        except ValueError:
            continue
        if cierre.tzinfo is None:
            cierre = cierre.replace(tzinfo=timezone.utc)
        if cierre < ahora:
            continue  # ya cerró, aunque ONCAE todavía lo marque "active"

        ocid = (fila.get("ocid") or "").strip()
        titulo = (fila.get("tender_title") or "").strip()
        if not ocid or not titulo:
            continue

        entidad = (
            fila.get("tender_procuringEntity_name") or fila.get("buyer_name") or ""
        ).strip()

        resumen_partes = [
            (fila.get("tender_procurementMethodDetails") or "").strip(),
            (fila.get("tender_mainProcurementCategory") or "").strip(),
        ]
        resumen = " · ".join(p for p in resumen_partes if p)

        publish_raw = (fila.get("tender_datePublished") or "").strip()
        tender_id = (fila.get("tender_id") or "").strip()

        out.append(
            {
                "ocid": ocid,
                "entity": entidad,
                "title": titulo,
                "summary": resumen,
                "tender_id": tender_id or None,
                "publish_date": publish_raw[:10] if publish_raw else None,
                "close_date": end_raw or None,
                "source_url": PORTAL_URL,
            }
        )
    print(f"  {year}: {len(filas)} procesos, {len(out)} vigentes")
    return out


def main() -> None:
    ahora = datetime.now(timezone.utc)
    vistos: dict[str, dict] = {}
    algun_año_ok = False

    for year in años_a_revisar(AÑOS_ATRAS):
        resultado_año = procesar_año(year, ahora)
        if resultado_año is None:
            continue
        algun_año_ok = True
        for item in resultado_año:
            vistos[item["ocid"]] = item

    if not algun_año_ok:
        print(
            "ADVERTENCIA: no se pudo descargar ningún año (servidor de ONCAE caído). "
            f"No se toca {OUT_PATH} — se deja el de la corrida anterior."
        )
        return

    resultado = sorted(vistos.values(), key=lambda x: x["close_date"] or "")
    print(f"Total vigentes (todos los años revisados, sin duplicados): {len(resultado)}")

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(
            {"actualizado": ahora.isoformat(), "licitaciones": resultado},
            f,
            ensure_ascii=False,
            indent=2,
        )
    print(f"Escrito {OUT_PATH}")


if __name__ == "__main__":
    main()
