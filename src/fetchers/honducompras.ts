// Honduras vía HonduCompras / ONCAE (Oficina Normativa de Contratación y
// Adquisiciones del Estado) — OCDS (Estándar de Datos para las
// Contrataciones Abiertas).
//
// Mismo caso que Guatemala: ONCAE NO tiene una API de búsqueda en vivo,
// publica un ZIP anual con TODOS los procesos del país. Descomprimir y
// filtrar eso en cada corrida del Worker no entra en el límite de cómputo
// del plan gratuito de Cloudflare (10 ms de CPU por invocación).
//
// Por eso el trabajo pesado se hace aparte, en GitHub Actions (ver
// .github/workflows/actualizar_honducompras.yml y
// scripts/actualizar_honducompras.py), que deja un archivo chiquito y ya
// filtrado: data/honducompras_vigentes.json. Este fetcher solo lo importa y
// lo convierte al esquema común.
//
// El servidor de ONCAE es intermitente (una IP directa del gobierno, sin
// CDN) — si un día está caído, el robot diario simplemente no actualiza el
// archivo y se queda el de la corrida anterior (ver el script). Por eso acá
// también se vuelve a chequear la fecha de cierre, por si ese archivo
// quedó más atrasado de lo normal: mejor mostrar de menos que mostrar algo
// que ya cerró.

import { makeLicitacion, type Licitacion } from "../schema";
import type { FetcherEnv } from "./base";
import data from "../../data/honducompras_vigentes.json";

interface HonducomprasItem {
  ocid: string;
  entity: string;
  title: string;
  summary: string;
  tender_id: string | null;
  publish_date: string | null;
  close_date: string | null;
  source_url: string;
}

interface HonducomprasData {
  actualizado: string | null;
  licitaciones: HonducomprasItem[];
}

export async function fetchHonducompras(_env: FetcherEnv): Promise<Licitacion[]> {
  const { licitaciones } = data as HonducomprasData;
  const ahora = Date.now();

  const out: Licitacion[] = [];
  for (const item of licitaciones) {
    if (!item.ocid || !item.title) continue;
    if (item.close_date) {
      const cierre = Date.parse(item.close_date);
      if (!isNaN(cierre) && cierre < ahora) continue; // ya cerró; el archivo puede estar atrasado
    }
    const resumen = item.tender_id
      ? [item.summary, `Proceso ${item.tender_id}`].filter(Boolean).join(" · ")
      : item.summary;
    out.push(
      makeLicitacion({
        source: "honducompras",
        source_id: item.ocid,
        country: "HN",
        entity: item.entity || "Honduras — Sector público",
        title: item.title,
        summary: resumen,
        status: "vigente",
        publish_date: item.publish_date,
        close_date: item.close_date,
        source_url: item.source_url,
        raw: item,
      })
    );
  }
  return out;
}
