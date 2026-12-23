// Acceso por correo para entrar al sitio — mismo mecanismo que las demás apps de la
// familia PlanoExacto (OBSERVA, PULSO, Atlas, Calibrador, Escucha). No hay contraseñas:
// quien quiere entrar escribe su correo, recibe un enlace de un solo uso que vale 20
// minutos, y al abrirlo queda probado que el correo es suyo. La cuenta nace pendiente
// (activo=0) y solo el admin de PlanoExactoCR la activa a mano desde su panel.
//
// Copia adaptada de app-acceso.js (repo principal PlanoExactoCR): acá la tabla de
// cuentas vive en la misma base D1 compartida "planoexactocr-usuarios" que usan las
// demás apps, pero con el binding "DB_CUENTAS" (en vez de "DB", que esta app ya usa
// para su propia base de licitaciones, mesoamerica-db). Así el admin de
// planoexactocr.com la administra desde el mismo panel que el resto.

export interface AccesoEnv {
  DB_CUENTAS: D1Database;
  RESEND_API_KEY?: string;
  CORREO_DE?: string;
  DOMINIO?: string;
  AVISOS_A?: string;
}

export interface AccesoCfg {
  app: string;
  cookie: string;
  marca: string;
  etiqueta: string;
  acento: string;
  sub: string;
  icono?: string;
}

interface UsuarioRow {
  id: number;
  correo: string;
  nombre: string | null;
  activo: number;
  probado: number;
  creado: string | null;
  ultimo: string | null;
  nota: string | null;
}

const enc = new TextEncoder();
const b64u = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const igual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const azar = (n: number): string => b64u(crypto.getRandomValues(new Uint8Array(n)));
export const CORREO_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const DURACION_ENLACE = 20 * 60 * 1000; // el enlace del correo vale 20 minutos
const DURACION_SESION = 60 * 60 * 24 * 30; // la sesión dura 30 días
const MAX_ENLACES = 4; // por correo cada 15 minutos
const MAX_NUEVAS_POR_HORA = 20; // cuentas nuevas cada hora

// Nombres que son publicidad, no nombres. Se descartan en vez de rechazar el
// registro, para no dejar fuera a alguien por tener un nombre raro.
const NOMBRE_BASURA =
  /https?:\/\/|www\.|@|[<>{}[\]|\\]|\.(com|net|org|io|cc|ru|xyz|top|click|shop|live)\b/i;

function leerCookie(request: Request, n: string): string | null {
  const c = request.headers.get("cookie") || "";
  const m = c.match(new RegExp("(?:^|;\\s*)" + n + "=([^;]+)"));
  return m ? m[1] : null;
}
const galleta = (n: string, v: string, edad: number): string =>
  `${n}=${v}; Path=/; Max-Age=${edad}; HttpOnly; Secure; SameSite=Lax`;

async function hmac(clave: string, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(clave),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

const TABLA = "mesoamerica_usuarios";

let listo: Promise<void> | null = null;
export async function initDB(env: AccesoEnv): Promise<void> {
  if (listo) return listo;
  return (listo = (async () => {
    await env.DB_CUENTAS.prepare(
      "CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT)",
    ).run().catch(() => {});
    await env.DB_CUENTAS.prepare(
      `CREATE TABLE IF NOT EXISTS ${TABLA} (
        id INTEGER PRIMARY KEY AUTOINCREMENT, correo TEXT UNIQUE NOT NULL, nombre TEXT,
        hash TEXT NOT NULL DEFAULT '', sal TEXT NOT NULL DEFAULT '',
        activo INTEGER NOT NULL DEFAULT 0, probado INTEGER NOT NULL DEFAULT 0,
        creado TEXT, ultimo TEXT, nota TEXT)`,
    ).run().catch(() => {});
    await env.DB_CUENTAS.prepare(
      "CREATE TABLE IF NOT EXISTS enlaces_apps (t TEXT PRIMARY KEY, app TEXT NOT NULL, correo TEXT NOT NULL, vence INTEGER NOT NULL)",
    ).run().catch(() => {});
    await env.DB_CUENTAS.prepare(
      "CREATE TABLE IF NOT EXISTS intentos_apps (app TEXT NOT NULL, correo TEXT NOT NULL, ts INTEGER NOT NULL)",
    ).run().catch(() => {});
  })().catch((e) => {
    listo = null;
    throw e;
  }));
}

async function secreto(env: AccesoEnv, app: string): Promise<string> {
  const k = "secreto_" + app;
  let row = await env.DB_CUENTAS.prepare("SELECT v FROM config WHERE k = ?").bind(k).first<{ v: string }>();
  if (!row) {
    await env.DB_CUENTAS.prepare("INSERT OR IGNORE INTO config (k, v) VALUES (?, ?)").bind(k, azar(32)).run();
    row = await env.DB_CUENTAS.prepare("SELECT v FROM config WHERE k = ?").bind(k).first<{ v: string }>();
  }
  return row!.v;
}

// ---------- sesión ----------

export async function crearSesion(env: AccesoEnv, app: string, cookieName: string, u: UsuarioRow): Promise<string> {
  const sec = await secreto(env, app);
  const exp = Date.now() + DURACION_SESION * 1000;
  const payload = u.id + "." + exp;
  const firma = b64u(await hmac(sec, payload));
  return galleta(cookieName, payload + "." + firma, DURACION_SESION);
}
export const borrarSesion = (cookieName: string): string => galleta(cookieName, "", 0);

export async function usuarioActual(env: AccesoEnv, app: string, cookieName: string, request: Request): Promise<UsuarioRow | null> {
  const v = leerCookie(request, cookieName);
  if (!v) return null;
  const partes = v.split(".");
  if (partes.length !== 3) return null;
  const [id, exp, firma] = partes;
  if (!id || !exp || Date.now() > Number(exp)) return null;
  const sec = await secreto(env, app);
  const esperada = b64u(await hmac(sec, id + "." + exp));
  if (!igual(firma, esperada)) return null;
  const us = await env.DB_CUENTAS.prepare(`SELECT * FROM ${TABLA} WHERE id = ?`).bind(Number(id)).first<UsuarioRow>();
  return us || null;
}

// ---------- correo ----------

const esc = (s: unknown): string =>
  String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

async function enviarCorreo(env: AccesoEnv, para: string, asunto: string, texto: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false;
  const de = env.CORREO_DE || "PlanoExactoCR <hola@planoexactocr.com>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: de, to: para, subject: asunto, text: texto, html, reply_to: "hola@planoexactocr.com" }),
  }).catch(() => null);
  return !!(r && r.ok);
}

// Mismo valor --a-l de cada acento en assets/familia.css (repo planoexactocr). Si
// familia.css cambia de tono algún día, hay que actualizar también esta copia (los
// correos no pueden leer el CSS de la web).
const ACENTOS: Record<string, string> = {
  guayaba: "#C06376", ocre: "#BA7031", oliva: "#8E881F", musgo: "#71913A",
  helecho: "#4D9858", mineral: "#159B75", pacifico: "#08988F", laguna: "#0F95A4",
  caribe: "#0691BB", cielo: "#4189C9", anil: "#6580CD", jacaranda: "#8177C9",
  guaria: "#996FBC", orquidea: "#AB68A9", pitahaya: "#B96491",
};

export interface Marca {
  color: string;
  icono: string | null;
  etiqueta: string;
}

// cfg → { color, icono } para encabezar los correos con la identidad de la app.
// icono es el nombre del PNG en https://planoexactocr.com/assets/img/ (correo-icono-*.png).
export function marcaDe(cfg: AccesoCfg): Marca {
  return { color: ACENTOS[cfg.acento] || "#1d6f4f", icono: cfg.icono || null, etiqueta: cfg.etiqueta || cfg.marca || "" };
}

function correoHTML(titulo: string, parrafos: (string | undefined)[], textoBoton: string, enlace?: string, marca?: Marca): string {
  const color = marca?.color || "#1d6f4f";
  const ps = parrafos
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#333">${esc(p)}</p>`)
    .join("");
  const boton = enlace
    ? `<p style="margin:24px 0"><a href="${esc(enlace)}" style="display:inline-block;padding:12px 22px;background:${color};color:#fff;border-radius:8px;text-decoration:none;font-size:15px">${esc(textoBoton)}</a></p>
       <p style="margin:0;font-size:13px;line-height:1.6;color:#777">Si el botón no funciona, copiá y pegá esta dirección en tu navegador:<br>${esc(enlace)}</p>`
    : "";
  const encabezado = marca?.icono
    ? `<table role="presentation" style="margin:0 0 20px"><tr>
         <td style="vertical-align:middle;padding-right:12px"><img src="https://planoexactocr.com/assets/img/${esc(marca.icono)}" width="40" height="40" alt="" style="display:block;border-radius:10px"></td>
         <td style="vertical-align:middle;font-size:13px;letter-spacing:.5px;text-transform:uppercase;color:${color};font-weight:700">${esc(marca.etiqueta || "")}</td>
       </tr></table>`
    : "";
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;border-top:4px solid ${color}">
    ${encabezado}<h1 style="margin:0 0 18px;font-size:19px;font-weight:600;color:#111">${esc(titulo)}</h1>${ps}${boton}
    <p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #e5e5e5;font-size:12px;color:#999">PlanoExactoCR</p></div>`;
}

// Aviso al admin cuando alguien nuevo pide entrar. No bloquea el flujo si falla.
async function avisarAdmin(env: AccesoEnv, etiqueta: string, correo: string, nombre: string, marca?: Marca): Promise<void> {
  if (!env.AVISOS_A) return;
  const panel = "https://" + (env.DOMINIO || "planoexactocr.com") + "/admin";
  await enviarCorreo(
    env,
    env.AVISOS_A,
    `[${etiqueta}] ${correo} pidió entrar`,
    `${nombre ? nombre + " (" + correo + ")" : correo} pidió entrar a ${etiqueta}.\n\nQuedó pendiente de activación. Actívalo en: ${panel}`,
    correoHTML(
      "Alguien pidió entrar a " + etiqueta,
      [(nombre ? nombre + " — " : "") + correo, "La cuenta quedó pendiente hasta que la actives."],
      "Abrir el panel",
      panel,
      marca,
    ),
  ).catch(() => {});
}

// ---------- pedir el enlace ----------

type ResultadoEnlace = { ok: true } | { error: string };

// Siempre responde lo mismo exista o no la cuenta, para no revelar quién está registrado.
export async function pedirEnlace(
  env: AccesoEnv,
  app: string,
  datos: { correo?: string; nombre?: string },
  base: string,
  etiqueta: string,
  marca?: Marca,
): Promise<ResultadoEnlace> {
  let correo = String(datos.correo || "").trim().toLowerCase().slice(0, 120);
  let nombre = String(datos.nombre || "").trim().slice(0, 80);
  if (NOMBRE_BASURA.test(nombre)) nombre = "";
  if (!CORREO_OK.test(correo)) return { error: "Revisá el correo: parece incompleto." };
  if (!env.RESEND_API_KEY) return { error: "El ingreso por correo todavía no está disponible. Escribinos a hola@planoexactocr.com." };

  const desde = Date.now() - 15 * 60 * 1000;
  await env.DB_CUENTAS.prepare("DELETE FROM intentos_apps WHERE ts < ?").bind(desde).run().catch(() => {});
  const n = await env.DB_CUENTAS.prepare("SELECT COUNT(*) AS n FROM intentos_apps WHERE app = ? AND correo = ?")
    .bind(app, "enlace:" + correo)
    .first<{ n: number }>();
  if (n && n.n >= MAX_ENLACES) return { error: "Ya te enviamos varios enlaces. Revisá tu correo (y la carpeta de spam) o esperá unos minutos." };
  await env.DB_CUENTAS.prepare("INSERT INTO intentos_apps (app, correo, ts) VALUES (?, ?, ?)").bind(app, "enlace:" + correo, Date.now()).run();

  const ahora = new Date().toISOString();
  let us = await env.DB_CUENTAS.prepare(`SELECT id, nombre, activo FROM ${TABLA} WHERE correo = ?`).bind(correo).first<Pick<UsuarioRow, "id" | "nombre" | "activo">>();
  let nueva = false;
  if (!us) {
    const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recientes = await env.DB_CUENTAS.prepare(`SELECT COUNT(*) AS n FROM ${TABLA} WHERE creado > ?`).bind(haceUnaHora).first<{ n: number }>();
    if (recientes && recientes.n >= MAX_NUEVAS_POR_HORA) {
      return { error: "Estamos recibiendo muchas solicitudes nuevas. Probá de nuevo en un rato." };
    }
    await env.DB_CUENTAS.prepare(`INSERT INTO ${TABLA} (correo, nombre, hash, sal, creado, ultimo) VALUES (?,?,'','',?,?)`)
      .bind(correo, nombre, ahora, ahora)
      .run();
    nueva = true;
  } else if (nombre && !us.nombre) {
    await env.DB_CUENTAS.prepare(`UPDATE ${TABLA} SET nombre = ? WHERE id = ?`).bind(nombre, us.id).run();
  }

  const t = azar(24);
  await env.DB_CUENTAS.prepare("DELETE FROM enlaces_apps WHERE vence < ?").bind(Date.now()).run().catch(() => {});
  await env.DB_CUENTAS.prepare("INSERT INTO enlaces_apps (t, app, correo, vence) VALUES (?,?,?,?)").bind(t, app, correo, Date.now() + DURACION_ENLACE).run();
  const enlace = base + "/auth/correo?t=" + t;

  const ok = await enviarCorreo(
    env,
    correo,
    `Tu enlace para entrar a ${etiqueta}`,
    `Para entrar a ${etiqueta} abrí este enlace (vale 20 minutos y sirve una sola vez):\n${enlace}\n\nSi no lo pediste, ignorá este correo.`,
    correoHTML(
      "Tu enlace para entrar",
      [
        "Hacé clic en el botón para entrar a " + etiqueta + ". El enlace vale 20 minutos y sirve una sola vez.",
        "Si es tu primera vez, con este paso queda registrada tu solicitud.",
      ],
      "Entrar a " + etiqueta,
      enlace,
      marca,
    ),
  );
  if (!ok) return { error: "No pudimos enviar el correo. Intentá de nuevo en un momento." };

  if (nueva) await avisarAdmin(env, etiqueta, correo, nombre, marca).catch(() => {});
  return { ok: true };
}

// ---------- pantallas y rutas ----------

interface EstadoPagina {
  enviado?: string;
  pendiente?: string;
  error?: string;
}

function paginaAcceso(cfg: AccesoCfg, estado: EstadoPagina): string {
  const { marca, acento, sub } = cfg;
  const cuerpo = estado.enviado
    ? `<h1>Revisá tu correo</h1>
       <div class="aviso">Le mandamos un enlace a <b>${esc(estado.enviado)}</b>. Vale 20 minutos y sirve una sola vez.</div>
       <p class="alt">¿No te llegó? Mirá la carpeta de spam, o <a href="/entrar">pedí otro</a>.</p>`
    : estado.pendiente
      ? `<h1>Tu solicitud quedó registrada</h1>
         <div class="aviso">Confirmamos que <b>${esc(estado.pendiente)}</b> es tuyo. Ahora falta que te demos acceso a mano: te avisamos por correo apenas esté listo.</div>`
      : `<h1>Entrar a ${esc(marca)}</h1>
         <p class="sub">${esc(sub)}</p>
         ${estado.error ? `<div class="err">${esc(estado.error)}</div>` : ""}
         <form method="POST" action="/api/cuenta/enlace">
           <div class="campo"><label for="correo">Tu correo</label><input id="correo" type="email" name="correo" required autofocus autocomplete="email"></div>
           <div class="campo"><label for="nombre">Tu nombre <span class="opc">(opcional)</span></label><input id="nombre" type="text" name="nombre" autocomplete="name"></div>
           <button class="btn" type="submit">Enviarme el enlace</button>
         </form>
         <p class="alt">No hay contraseñas: te llega un enlace al correo. Si es tu primera vez, queda registrada tu solicitud y te damos acceso a mano.</p>`;
  return `<!doctype html>
<html lang="es" data-app="${esc(acento)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Entrar · ${esc(marca)}</title>
<link rel="icon" type="image/svg+xml" href="https://planoexactocr.com/assets/img/favicon-mesoamerica.svg">
<link rel="stylesheet" href="https://planoexactocr.com/assets/familia.css">
<style>
  body{display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
  .caja{width:100%;max-width:380px}
  .caja h1{font-size:22px;margin:0 0 4px}
  .caja p.sub{color:var(--muted);margin:0 0 20px;font-size:14px}
  .campo{margin-bottom:14px}
  .campo label{display:block;font-size:13px;font-weight:600;margin-bottom:5px}
  .campo .opc{font-weight:400;color:var(--muted)}
  .campo input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--line);font-size:15px;background:var(--panel);color:inherit}
  .btn{width:100%;padding:11px;border-radius:10px;border:none;background:var(--accent);color:var(--accent-ink);font-weight:700;font-size:15px;cursor:pointer}
  .aviso{background:color-mix(in oklab, var(--accent) 10%, var(--panel));border:1px solid var(--line);border-radius:10px;padding:12px 14px;font-size:14px;line-height:1.5;margin-bottom:16px}
  .err{background:#fde8e8;color:#8a1f1f;border-radius:10px;padding:10px 12px;font-size:13.5px;margin-bottom:16px}
  .alt{margin-top:16px;font-size:13px;color:var(--muted);line-height:1.5}
  .alt a{color:var(--accent-text);font-weight:600;text-decoration:none}
  .marca-familia{display:flex;justify-content:center;margin:0 0 26px}
</style>
</head>
<body>
<div class="caja">
  <a class="marca-familia" href="https://planoexactocr.com/" title="Ir a todas las apps de PlanoExacto" aria-label="PlanoExactoCR — ir a todas las apps"><img class="lg-claro" src="https://planoexactocr.com/assets/img/logo-mark.svg" alt="" width="60" height="47"><img class="lg-oscuro" src="https://planoexactocr.com/assets/img/logo-mark-oscuro.svg" alt="" width="60" height="47"><span class="mf-txt"><span class="mf-wm">Plano<b>Exacto</b><i>CR</i></span><span class="mf-app">${esc(marca)}</span></span></a>
  ${cuerpo}
</div>
</body>
</html>`;
}

const htmlResp = (cuerpo: string, status?: number): Response =>
  new Response(cuerpo, { status: status || 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

async function leerForm(request: Request): Promise<Record<string, string>> {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) return (await request.json().catch(() => ({}))) as Record<string, string>;
  const fd = await request.formData().catch(() => null);
  if (!fd) return {};
  const o: Record<string, string> = {};
  for (const [k, v] of fd.entries()) o[k] = String(v);
  return o;
}

// Atiende /entrar, /salir, /auth/correo y /api/cuenta/enlace. Devuelve null si la ruta
// no es de acceso, para que el Worker siga con lo suyo.
export async function manejarAcceso(request: Request, env: AccesoEnv, cfg: AccesoCfg): Promise<Response | null> {
  const u = new URL(request.url);
  const p = u.pathname;

  if (p === "/entrar" || p === "/registro") return htmlResp(paginaAcceso(cfg, {}));
  if (p === "/salir") return new Response(null, { status: 303, headers: { Location: "/entrar", "Set-Cookie": borrarSesion(cfg.cookie) } });

  if (p === "/api/cuenta/enlace" && request.method === "POST") {
    const b = await leerForm(request);
    const r = await pedirEnlace(env, cfg.app, b, u.origin, cfg.etiqueta, marcaDe(cfg));
    if ("error" in r) return htmlResp(paginaAcceso(cfg, { error: r.error }), 400);
    return htmlResp(paginaAcceso(cfg, { enviado: String(b.correo || "").trim().toLowerCase() }));
  }

  if (p === "/auth/correo") {
    const r = await usarEnlace(env, cfg.app, cfg.cookie, u.searchParams.get("t"));
    if ("cookie" in r) return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": r.cookie } });
    if ("pendiente" in r) return htmlResp(paginaAcceso(cfg, { pendiente: r.correo }));
    return htmlResp(paginaAcceso(cfg, { error: r.error }), 400);
  }

  return null;
}

// Candado: devuelve el usuario si la cuenta está activa, o una redirección a /entrar.
export async function exigirCuenta(request: Request, env: AccesoEnv, cfg: AccesoCfg): Promise<{ us: UsuarioRow | null; redir?: Response }> {
  const us = await usuarioActual(env, cfg.app, cfg.cookie, request);
  if (us && us.activo) return { us };
  return { us: null, redir: new Response(null, { status: 302, headers: { Location: "/entrar", "cache-control": "no-store" } }) };
}

// ---------- usar el enlace ----------

type ResultadoEnlaceUso =
  | { ok: true; cookie: string }
  | { pendiente: true; correo: string }
  | { error: string };

// Devuelve ok+cookie si la cuenta ya está activa, pendiente si todavía no, o error si
// el enlace no sirve. En los tres casos el enlace queda consumido.
export async function usarEnlace(env: AccesoEnv, app: string, cookieName: string, t: string | null): Promise<ResultadoEnlaceUso> {
  const token = String(t || "").slice(0, 64);
  if (!token) return { error: "El enlace no es válido." };
  const row = await env.DB_CUENTAS.prepare("SELECT * FROM enlaces_apps WHERE t = ?").bind(token).first<{ t: string; app: string; correo: string; vence: number }>();
  await env.DB_CUENTAS.prepare("DELETE FROM enlaces_apps WHERE t = ? OR vence < ?").bind(token, Date.now()).run().catch(() => {});
  if (!row || row.app !== app || row.vence < Date.now()) return { error: "El enlace venció o ya se usó. Pedí uno nuevo." };

  const us = await env.DB_CUENTAS.prepare(`SELECT * FROM ${TABLA} WHERE correo = ?`).bind(row.correo).first<UsuarioRow>();
  if (!us) return { error: "No encontramos la solicitud. Pedí el enlace de nuevo." };

  await env.DB_CUENTAS.prepare(`UPDATE ${TABLA} SET probado = 1 WHERE id = ?`).bind(us.id).run().catch(() => {});
  await env.DB_CUENTAS.prepare("DELETE FROM intentos_apps WHERE app = ? AND correo = ?").bind(app, "enlace:" + row.correo).run().catch(() => {});

  if (!us.activo) return { pendiente: true, correo: us.correo };
  await env.DB_CUENTAS.prepare(`UPDATE ${TABLA} SET ultimo = ? WHERE id = ?`).bind(new Date().toISOString(), us.id).run();
  return { ok: true, cookie: await crearSesion(env, app, cookieName, us) };
}
