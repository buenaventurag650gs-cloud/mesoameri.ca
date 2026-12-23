// Naciones Unidas vía UNGM (United Nations Global Marketplace), el portal
// común de compras del sistema ONU: más de 30 organismos publican ahí
// (UNOPS, FAO, UNICEF, OIT, OIM, OMS/OPS, CEPAL, PNUD…).
//
// Relación con el fetcher `undp`: UNDP publica en los dos lados (su propio
// feed y UNGM). Se dejan ambos a propósito — el feed del PNUD trae más
// detalle y llega antes. Los repetidos los resuelve el dedupe del pipeline,
// que compara fuente+país+entidad+título.
//
// Igual que Guatemala y Honduras, el trabajo pesado lo hace un robot diario
// en GitHub Actions (ver scripts/actualizar_ungm.py y
// .github/workflows/actualizar_ungm.yml), porque UNGM no tiene API: hay que
// abrir sesión, sacar un token y leer ~540 KB de HTML. Acá solo se lee el
// resultado ya filtrado en data/ungm_vigentes.json.

import { makeLicitacion, type Licitacion } from "../schema";
import type { FetcherEnv } from "./base";
import data from "../../data/ungm_vigentes.json";

interface UngmItem {
  notice_id: string;
  country: string;
  country_text: string;
  agency: string;
  title: string;
  type: string;
  reference: string;
  publish_date: string | null;
  close_date: string;
  source_url: string;
}

interface UngmData {
  actualizado: string | null;
  avisos: UngmItem[];
}

// Códigos que el esquema conoce (ver COUNTRIES en src/schema.ts). Cualquier
// otra cosa cae en MULTI en vez de inventar un país.
const PAISES_VALIDOS = new Set([
  "MX", "GT", "BZ", "SV", "HN", "NI", "CR", "PA", "DO", "MULTI",
]);

export async function fetchUngm(_env: FetcherEnv): Promise<Licitacion[]> {
  const { avisos } = data as UngmData;
  const ahora = Date.now();

  const out: Licitacion[] = [];
  for (const item of avisos) {
    if (!item.notice_id || !item.title) continue;

    // El archivo puede tener un día o más de atraso si UNGM estuvo caído;
    // se vuelve a chequear para no mostrar algo ya cerrado.
    if (item.close_date) {
      const cierre = Date.parse(item.close_date);
      if (!isNaN(cierre) && cierre < ahora) continue;
    }

    const pais = PAISES_VALIDOS.has(item.country) ? item.country : "MULTI";

    // El organismo es lo que más le sirve al lector ("UNOPS", "FAO"), así
    // que va como entidad; el tipo de aviso y la referencia, al resumen.
    const resumen = [item.type, item.reference ? `Ref. ${item.reference}` : ""]
      .filter(Boolean)
      .join(" · ");

    out.push(
      makeLicitacion({
        source: "ungm",
        source_id: item.notice_id,
        country: pais,
        entity: item.agency ? `${item.agency} (ONU)` : "Naciones Unidas",
        title: item.title,
        summary: resumen,
        status: "vigente",
        publish_date: item.publish_date,
        close_date: item.close_date,
        source_url: item.source_url,
        raw: {
          ...item,
          _enriched: {
            tipoProceso: item.type || undefined,
            // Para los avisos multi-país, dejar a la vista el texto original
            // ("Multiple destinations") en lugar de perderlo.
            modalidad: item.country_text || undefined,
          },
        },
      })
    );
  }
  return out;
}
