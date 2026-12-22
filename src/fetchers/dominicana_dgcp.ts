// República Dominicana vía la API de datos abiertos de la DGCP (Dirección
// General de Contrataciones Públicas).
//
// Endpoint: GET https://datosabiertos.dgcp.gob.do/api-dgcp/v1/procesos
// Sin autenticación. Documentación (Swagger):
//   https://datosabiertos.dgcp.gob.do/api-dgcp/docs/index.html
//
// Es la fuente más cómoda de todas las que tenemos: filtra del lado del
// servidor (estado + rango de fechas de publicación) y devuelve hasta 1000
// registros por página, así que una sola llamada alcanza para la ventana
// completa — igual que PanamaCompra, sin necesidad del robot de GitHub
// Actions que sí necesitan Guatemala y Honduras.
//
// Además es la fuente que más datos trae por proceso: monto estimado con su
// divisa, fecha de cierre de recepción de ofertas, fecha de apertura de
// sobres, duración del contrato y un enlace directo a la ficha pública (no
// hay que reconstruir la URL como en Panamá).
//
// Estado: el catálogo real usa textos, no códigos. "Proceso publicado" es el
// único que corresponde a un proceso recibiendo ofertas; los demás que
// aparecen son "Proceso adjudicado y celebrado", "Proceso con etapa
// cerrada", "Sobres abiertos o aperturados", "Sobres estan abriendose",
// "Proceso desierto" y "Cancelado". Aun así se vuelve a verificar la fecha
// de cierre acá, porque el portal deja procesos en "publicado" un rato
// después de que venció el plazo.
//
// Monto: la mayoría viene en pesos dominicanos (DOP). El digest solo sabe
// formatear colones y dólares, así que el monto en DOP se agrega al resumen
// como texto ("RD$…") y solo se llena montoUSD cuando la divisa es USD.

import { makeLicitacion, type Licitacion } from "../schema";
import { sleep, type FetcherEnv } from "./base";

const API_URL = "https://datosabiertos.dgcp.gob.do/api-dgcp/v1/procesos";
const ESTADO_PUBLICADO = "Proceso publicado";

const WINDOW_DAYS = 60; // misma ventana de publicación que SICOP y Panamá
const PAGE_SIZE = 1000; // tope que permite la API
const MAX_PAGES = 3; // red de seguridad: ~3000 procesos publicados en 60 días
const REQ_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;

interface ApiProceso {
  codigo_proceso?: string;
  unidad_compra?: string;
  modalidad?: string;
  tipo_excepcion?: string;
  titulo?: string;
  descripcion?: string;
  estado_proceso?: string;
  divisa?: string;
  monto_estimado?: number;
  fecha_publicacion?: string;
  fecha_fin_recepcion_ofertas?: string;
  fecha_apertura_ofertas?: string;
  objeto_proceso?: string;
  subobjeto_proceso?: string;
  duracion_contrato?: string;
  area_requiriente?: string;
  url?: string;
}

interface ApiResponse {
  code?: number;
  hasError?: boolean;
  totalResults?: number;
  page?: number;
  limit?: number;
  pages?: number;
  payload?: { content?: ApiProceso[] };
}

export async function fetchDominicanaDgcp(env: FetcherEnv): Promise<Licitacion[]> {
  const desde = isoDate(new Date(Date.now() - WINDOW_DAYS * 86_400_000));
  const ahora = Date.now();

  const out: Licitacion[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url =
      `${API_URL}?limit=${PAGE_SIZE}&page=${page}` +
      `&estado=${encodeURIComponent(ESTADO_PUBLICADO)}&startdate=${desde}`;

    const data = await getJsonWithRetry<ApiResponse>(url, env);
    const registros = data.payload?.content ?? [];
    if (registros.length === 0) break;

    for (const r of registros) {
      const lic = toLicitacion(r, ahora);
      if (lic && !seen.has(lic.source_id)) {
        seen.add(lic.source_id);
        out.push(lic);
      }
    }

    const totalPaginas = data.pages ?? 1;
    if (page >= totalPaginas) break;
    if (page === MAX_PAGES && totalPaginas > MAX_PAGES) {
      console.warn(
        `dominicana_dgcp: hay ${totalPaginas} páginas y solo se leyeron ${MAX_PAGES}; ` +
          `puede haber licitaciones sin traer.`
      );
    }
  }

  return out;
}

function toLicitacion(r: ApiProceso, ahora: number): Licitacion | null {
  const codigo = (r.codigo_proceso ?? "").trim();
  const titulo = (r.titulo ?? "").trim();
  if (!codigo || !titulo) return null;

  // El plazo de ofertas ya venció, aunque el portal todavía lo liste como
  // "Proceso publicado".
  const cierreRaw = (r.fecha_fin_recepcion_ofertas ?? "").trim();
  if (cierreRaw) {
    const cierre = Date.parse(cierreRaw);
    if (!isNaN(cierre) && cierre < ahora) return null;
  }

  const divisa = (r.divisa ?? "").trim().toUpperCase();
  const monto = typeof r.monto_estimado === "number" && r.monto_estimado > 0 ? r.monto_estimado : null;

  const resumenPartes = [
    (r.modalidad ?? "").trim(),
    (r.objeto_proceso ?? "").trim(),
    // El digest no sabe formatear DOP, así que el monto en pesos va como texto.
    monto != null && divisa && divisa !== "USD" ? montoTexto(monto, divisa) : "",
  ];
  const resumen = resumenPartes.filter(Boolean).join(" · ");

  return makeLicitacion({
    source: "dominicana_dgcp",
    source_id: codigo,
    country: "DO",
    entity: (r.unidad_compra ?? "").trim() || "República Dominicana — Sector público",
    title: titulo,
    summary: resumen,
    status: "vigente",
    publish_date: (r.fecha_publicacion ?? "").slice(0, 10) || null,
    close_date: cierreRaw || null,
    source_url: limpiarUrl(r.url),
    raw: {
      codigo_proceso: codigo,
      descripcion: (r.descripcion ?? "").trim(),
      estado: r.estado_proceso,
      area: r.area_requiriente,
      divisa: divisa || null,
      monto: monto,
      _enriched: {
        montoUSD: divisa === "USD" ? monto : null,
        tipoProceso: (r.modalidad ?? "").trim() || undefined,
        modalidad: (r.subobjeto_proceso ?? "").trim() || undefined,
        apertura: (r.fecha_apertura_ofertas ?? "").trim() || null,
        duracionContrato: (r.duracion_contrato ?? "").trim() || undefined,
      },
    },
  });
}

function montoTexto(monto: number, divisa: string): string {
  const simbolo = divisa === "DOP" ? "RD$" : `${divisa} `;
  const miles = Math.round(monto).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${simbolo}${miles}`;
}

// El campo url del API viene con doble barra después del dominio
// ("…gob.do//Public/…"). Funciona igual, pero se ve mal en el correo.
function limpiarUrl(url?: string): string {
  const u = (url ?? "").trim();
  if (!u) return "https://comunidad.comprasdominicana.gob.do/";
  return u.replace(/([^:])\/{2,}/g, "$1/");
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ---- GET JSON con timeout + reintentos ----
// Es una sola llamada por corrida: si falla, el día queda en cero para RD.
// Los reintentos cubren tropiezos puntuales del servidor.
async function getJson<T>(url: string, env: FetcherEnv): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), REQ_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      signal: ac.signal,
      headers: { Accept: "application/json", "User-Agent": env.USER_AGENT },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function getJsonWithRetry<T>(url: string, env: FetcherEnv): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await getJson<T>(url, env);
    } catch (e) {
      lastError = e;
      console.warn(`dominicana_dgcp intento ${attempt}/${MAX_ATTEMPTS} falló: ${(e as Error).message}`);
      if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}
