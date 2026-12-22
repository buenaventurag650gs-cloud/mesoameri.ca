// Suscripción al correo del digest, con doble opt-in:
//   1) El usuario deja su correo  → /subscribe  → se guarda "pendiente" y se le
//      envía un correo de confirmación con un enlace.
//   2) El usuario hace clic en el enlace → /confirm → queda "confirmado".
//   3) Cada correo del digest trae un enlace de baja → /unsubscribe.
//
// El doble opt-in evita que alguien suscriba a terceros y mejora la entrega
// (menos reportes de spam).

import { SCRIPT_TEMA, htmlAbre, marcaFamilia } from "./familia";

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)
  );
}

// Token aleatorio (hex de 32 chars) usando el crypto del runtime de Workers.
export function genToken(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validEmail(e: string): boolean {
  return e.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

export function confirmUrl(base: string, email: string, token: string): string {
  const b = base.replace(/\/$/, "");
  return `${b}/confirm?e=${encodeURIComponent(email)}&t=${encodeURIComponent(token)}`;
}

export function unsubscribeUrl(base: string, email: string, token: string): string {
  const b = base.replace(/\/$/, "");
  return `${b}/unsubscribe?e=${encodeURIComponent(email)}&t=${encodeURIComponent(token)}`;
}

// Correo de confirmación (doble opt-in).
export function confirmEmailHtml(base: string, email: string, token: string): string {
  const url = confirmUrl(base, email, token);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"></head>
<body style="margin:0;background:#f7f9fc;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1a2330;">
<div style="max-width:560px;margin:0 auto;padding:28px 20px;">
  <h1 style="font-size:19px;margin:0 0 10px;">Confirmá tu suscripción</h1>
  <p style="font-size:15px;line-height:1.5;color:#1a2330;margin:0 0 16px;">
    Recibimos una solicitud para enviarte el resumen de nuevas licitaciones de Costa Rica a
    <b>${esc(email)}</b>. Para empezar a recibirlo, confirmá con el botón:</p>
  <p style="margin:0 0 20px;">
    <a href="${esc(url)}" style="display:inline-block;background:#4189C9;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-size:15px;font-weight:600;">Confirmar mi correo</a>
  </p>
  <p style="font-size:13px;color:#64748b;margin:0 0 4px;">Si el botón no funciona, copiá este enlace:</p>
  <p style="font-size:13px;color:#4189C9;word-break:break-all;margin:0 0 20px;">${esc(url)}</p>
  <p style="font-size:12px;color:#94a3b8;margin:0;">Si no fuiste vos, ignorá este correo: no se enviará nada sin tu confirmación.</p>
</div></body></html>`;
}

// Páginas de respuesta del flujo de suscripción. Con la familia visual: es la
// primera pantalla que ve alguien que se acaba de suscribir, así que acá el
// logo también manda (igual que en la pantalla de entrada de OBSERVA).
export function statusPage(opts: {
  title: string;
  heading: string;
  message: string;
  base: string;
  tone?: "ok" | "info" | "error";
}): string {
  // El color del círculo sale de la familia: terracota para los errores y el
  // acento de la app para todo lo demás.
  const color = opts.tone === "error" ? "var(--terra)" : "var(--accent)";
  const base = opts.base.replace(/\/$/, "") || "/";
  return `${htmlAbre()}
<title>${esc(opts.title)} — AMIGO · mesoameri.ca</title>
<style>
  body{display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px;}
  .box{background:var(--panel);border:1px solid var(--line);border-radius:14px;
       max-width:460px;width:100%;padding:28px 26px;text-align:center;}
  .marca-familia{display:flex;justify-content:center;margin:0 0 22px}
  .dot{width:44px;height:44px;border-radius:50%;
       background:color-mix(in oklab, ${color} 16%, var(--panel));color:${color};
       display:flex;align-items:center;justify-content:center;
       margin:0 auto 14px;font-size:24px;font-weight:700;}
  h1{font:700 19px/1.25 var(--f-display);margin:0 0 8px;}
  p{color:var(--muted);margin:0 0 18px;overflow-wrap:anywhere;}
</style></head>
<body><div class="box">
  ${marcaFamilia()}
  <div class="dot">${opts.tone === "error" ? "!" : "✓"}</div>
  <h1>${esc(opts.heading)}</h1>
  <p>${esc(opts.message)}</p>
  <a class="btn pri" href="${esc(base)}/?country=CR">Ver las licitaciones</a>
</div>
${SCRIPT_TEMA}
</body></html>`;
}
