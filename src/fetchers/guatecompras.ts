// Guatemala vía Guatecompras (OCDS — Estándar de Datos para las
// Contrataciones Abiertas, https://ocds.guatecompras.gt/).
//
// A diferencia de SICOP (CR) y PanamaCompra (PA), Guatecompras NO tiene una
// API de búsqueda en vivo que devuelva solo lo vigente: publica un ZIP por
// mes con TODOS los procesos del país (~15 MB comprimidos). Descomprimir y
// filtrar eso en cada corrida del Worker no entra en el límite de cómputo
// del plan gratuito de Cloudflare (10 ms de CPU por invocación).
//
// Por eso el trabajo pesado se hace aparte, en GitHub Actions (sin ese
// límite — ver .github/workflows/actualizar_guatecompras.yml y
// scripts/actualizar_guatecompras.py), que deja un archivo chiquito y ya
// filtrado: data/guatecompras_vigentes.json. Este fetcher solo lo importa y
// lo convierte al esquema común — mismo patrón que usa OBSERVA con sus
// indicador_*.json.
//
// Se vuelve a chequear la fecha de cierre acá (y no solo confiar en el
// archivo) por si el robot diario se atrasó: mejor mostrar de menos que
// mostrar algo que ya cerró.

import { makeLicitacion, type Licitacion } from "../schema";
import type { FetcherEnv } from "./base";
import data from "../../data/guatecompras_vigentes.json";

interface GuatecomprasItem {
  ocid: string;
  entity: string;
  title: string;
  summary: string;
  publish_date: string | null;
  close_date: string | null;
  source_url: string;
}

interface GuatecomprasData {
  actualizado: string | null;
  licitaciones: GuatecomprasItem[];
}

export async function fetchGuatecompras(_env: FetcherEnv): Promise<Licitacion[]> {
  const { licitaciones } = data as GuatecomprasData;
  const ahora = Date.now();

  const out: Licitacion[] = [];
  for (const item of licitaciones) {
    if (!item.ocid || !item.title) continue;
    if (item.close_date) {
      const cierre = Date.parse(item.close_date);
      if (!isNaN(cierre) && cierre < ahora) continue; // ya cerró; el archivo puede estar un día atrasado
    }
    out.push(
      makeLicitacion({
        source: "guatecompras",
        source_id: item.ocid,
        country: "GT",
        entity: item.entity || "Guatemala — Sector público",
        title: item.title,
        summary: item.summary,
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
