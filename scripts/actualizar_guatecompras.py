#!/usr/bin/env python3
"""Actualiza data/guatecompras_vigentes.json con las licitaciones de Guatemala
que siguen vigentes (en recepción de ofertas) ahora mismo.

Por qué este script existe (y no un fetcher en vivo en el Worker):
Guatecompras publica sus datos abiertos (OCDS) como un ZIP por mes completo
(~15 MB comprimidos, ~12 MB solo la tabla principal ya descomprimida, miles
de procesos de TODO el país, no solo los vigentes). Descomprimir y filtrar
eso en cada corrida del Worker no entra en el límite de cómputo del plan
gratuito de Cloudflare (10 ms de CPU por invocación). Así que el filtrado
pesado se hace acá, en GitHub Actions (sin ese límite), y se deja un archivo
chiquito y ya filtrado que el Worker simplemente importa — mismo patrón que
ya usa OBSERVA con sus indicador_*.json (scripts/build_indicador_zona.py).

Fuente: https://ocds.guatecompras.gt/ (Estándar de Datos para las
Contrataciones Abiertas — OCDS). Documentación: https://ocds.guatecompras.gt/api-ocds

Cómo funciona:
1. GET https://ocds.guatecompras.gt/files → lista de meses disponibles, cada
   uno con un link a un ZIP (uno por año-mes, según cuándo se PUBLICÓ la
   convocatoria — no cuándo cierra).
2. Por los últimos MESES_ATRAS meses (para no perder licitaciones largas,
   publicadas hace rato pero que todavía no cierran), se baja cada ZIP y se
   lee SOLO el archivo "records.csv" de adentro (es compiledRelease: el
   estado más reciente de cada proceso, una fila por proceso).
3. Se queda con las filas en estado "active" (= "Vigente" en
   statusDetails) cuya fecha de cierre (tenderPeriod/endDate) todavía no
   pasó.
4. Se escribe data/guatecompras_vigentes.json con esas filas, en el formato
   que espera src/fetchers/guatecompras.ts.
"""

from __future__ import annotations

import csv
import io
import json
import sys
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone

FILES_URL = "https://ocds.guatecompras.gt/files"
MESES_ATRAS = 4  # mes actual + 3 anteriores
TIMEOUT = 120  # segundos por descarga (los ZIP pesan varios MB)
USER_AGENT = "mesoamerica-bot/0.1 (+contact: planoexactocr@gmail.com)"
OUT_PATH = "data/guatecompras_vigentes.json"


def obtener_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.load(r)


def obtener_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return r.read()


def meses_a_revisar(n: int) -> list[tuple[int, int]]:
    hoy = datetime.now(timezone.utc)
    out = []
    y, m = hoy.year, hoy.month
    for _ in range(n):
        out.append((y, m))
        m -= 1
        if m == 0:
            m = 12
            y -= 1
    return out


def nog_de(tender_id: str) -> str:
    # "GT-NOG-32740530" -> "32740530"
    return tender_id.rsplit("-", 1)[-1] if tender_id else ""


def procesar_mes(year: int, month: int, ahora: datetime) -> list[dict]:
    lista = obtener_json(FILES_URL)
    entrada = next(
        (r for r in lista.get("result", []) if r.get("year") == year and r.get("month") == month),
        None,
    )
    if not entrada:
        print(f"  {year}-{month:02d}: sin archivo publicado todavía, se omite")
        return []

    url_csv = entrada["files"]["json"].replace("/file/json/", "/file/csv/")
    print(f"  {year}-{month:02d}: descargando {url_csv}")
    try:
        contenido = obtener_bytes(url_csv)
    except Exception as e:  # noqa: BLE001 — un mes que falla no debe tumbar los demás
        print(f"  {year}-{month:02d}: ERROR al descargar ({e}), se omite este mes")
        return []

    with zipfile.ZipFile(io.BytesIO(contenido)) as zf:
        with zf.open("records.csv") as f:
            texto = io.TextIOWrapper(f, encoding="cp1252", newline="")
            lector = csv.DictReader(texto)
            filas = list(lector)

    out = []
    for fila in filas:
        status = (fila.get("compiledRelease/tender/status") or "").strip()
        if status != "active":
            continue
        end_raw = (fila.get("compiledRelease/tender/tenderPeriod/endDate") or "").strip()
        if not end_raw:
            continue
        try:
            cierre = datetime.fromisoformat(end_raw)
        except ValueError:
            continue
        if cierre.tzinfo is None:
            cierre = cierre.replace(tzinfo=timezone.utc)
        if cierre < ahora:
            continue  # ya cerró, aunque el portal todavía lo marque "active"

        ocid = (fila.get("ocid") or "").strip()
        tender_id = (fila.get("compiledRelease/tender/id") or "").strip()
        entidad = (
            fila.get("compiledRelease/tender/procuringEntity/name")
            or fila.get("compiledRelease/buyer/name")
            or ""
        ).strip()
        titulo = (fila.get("compiledRelease/tender/title") or "").strip()
        if not ocid or not titulo:
            continue

        resumen_partes = [
            fila.get("compiledRelease/tender/procurementMethodDetails", "").strip(),
            fila.get("compiledRelease/tender/mainProcurementCategory", "").strip(),
        ]
        resumen = " · ".join(p for p in resumen_partes if p)

        publish_raw = (fila.get("compiledRelease/tender/datePublished") or "").strip()

        nog = nog_de(tender_id)
        out.append(
            {
                "ocid": ocid,
                "entity": entidad,
                "title": titulo,
                "summary": resumen,
                "publish_date": publish_raw[:10] if publish_raw else None,
                "close_date": end_raw or None,
                "source_url": (
                    f"https://www.guatecompras.gt/concursos/consultaDetalleCon.aspx?nog={nog}&o=1&d=1"
                    if nog
                    else "https://www.guatecompras.gt/"
                ),
            }
        )
    print(f"  {year}-{month:02d}: {len(filas)} procesos, {len(out)} vigentes")
    return out


def main() -> None:
    ahora = datetime.now(timezone.utc)
    vistos: dict[str, dict] = {}
    for year, month in meses_a_revisar(MESES_ATRAS):
        for item in procesar_mes(year, month, ahora):
            vistos[item["ocid"]] = item

    resultado = sorted(vistos.values(), key=lambda x: x["close_date"] or "")
    print(f"Total vigentes (todos los meses revisados, sin duplicados): {len(resultado)}")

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
