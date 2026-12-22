// Familia visual PlanoExactoCR — piezas compartidas por todas las páginas
// de esta app (digest, ficha de cartel, páginas de suscripción).
//
// El sistema visual vive en UN solo archivo, servido desde planoexactocr.com:
//   https://planoexactocr.com/assets/familia.css
// Papel, tinta, tipografía, radios y componentes son idénticos en las 8 apps;
// cada app solo declara su acento con <html data-app="…">. No se copia a mano:
// si cambia allá, cambia acá. Las fuentes (Archivo, IBM Plex Sans, Jost) las
// carga fuentes.js, también compartido.
//
// A esta app le corresponde el acento "cielo" (#4189C9 claro / #61B3FC
// oscuro), que es el que ya tiene asignado en la portada de planoexactocr.com.
// En la familia esta app se llama "mesoamérica" (sin un nombre en clave
// aparte); "mesoameri.ca" es su dirección.
//
// El modo oscuro ya viene resuelto en familia.css: sigue la preferencia del
// sistema por defecto, y se puede forzar con data-theme="dark" | "light".
// Acá solo agregamos el botón para cambiarlo a mano y el guardado de esa
// decisión, con la misma llave ("px-theme") que el resto de la familia, para
// que quien ponga oscuro en una app lo encuentre oscuro en las demás.

const FAMILIA_CSS = "https://planoexactocr.com/assets/familia.css";
const FAMILIA_FUENTES = "https://planoexactocr.com/assets/fuentes.js";
const LOGO_CLARO = "https://planoexactocr.com/assets/img/logo-mark.svg";
const LOGO_OSCURO = "https://planoexactocr.com/assets/img/logo-mark-oscuro.svg";
const PORTADA = "https://planoexactocr.com/";

export const ACENTO = "cielo"; // acento de mesoamérica en la familia
export const APP_NOMBRE = "mesoamérica"; // nombre de la app dentro de la familia

// Apertura del documento. El script va INLINE y antes de cualquier estilo a
// propósito: si se cargara después, la página aparecería un instante en claro
// antes de pasar a oscuro (el "parpadeo blanco").
export function htmlAbre(): string {
  return `<!doctype html><html lang="es" data-app="${ACENTO}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<script>try{var t=localStorage.getItem('px-theme');if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
<link rel="stylesheet" href="${FAMILIA_CSS}">
<script src="${FAMILIA_FUENTES}"></script>`;
}

// Bloque de marca de la familia: el logo de PlanoExacto (idéntico en las 8
// apps, con su versión para fondo oscuro), al lado el nombre PlanoExactoCR y
// debajo el nombre de esta app en su acento. Siempre enlaza a la portada.
export function marcaFamilia(): string {
  return `<a class="marca-familia" href="${PORTADA}" title="Ir a todas las apps de PlanoExacto" aria-label="PlanoExactoCR — ir a todas las apps"><img class="lg-claro" src="${LOGO_CLARO}" alt="" width="60" height="47"><img class="lg-oscuro" src="${LOGO_OSCURO}" alt="" width="60" height="47"><span class="mf-txt"><span class="mf-wm">Plano<b>Exacto</b><i>CR</i></span><span class="mf-app">${APP_NOMBRE}</span></span></a>`;
}

// Botón de tema. Tres estados, igual que en el resto de la familia:
// automático (sigue al sistema) → oscuro → claro → automático.
export const BOTON_TEMA = `<button class="icnbtn" id="tTheme" type="button" title="Cambiar colores" aria-label="Cambiar colores"><svg class="ico-sol" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/></svg></button>`;

export const SCRIPT_TEMA = `<script>
(function () {
  var b = document.getElementById('tTheme');
  if (!b) return;
  b.onclick = function () {
    var d = document.documentElement;
    var next = d.dataset.theme === 'dark' ? 'light' : (d.dataset.theme === 'light' ? '' : 'dark');
    try {
      if (next) { d.dataset.theme = next; localStorage.setItem('px-theme', next); }
      else { delete d.dataset.theme; localStorage.removeItem('px-theme'); }
    } catch (e) { if (next) d.dataset.theme = next; else delete d.dataset.theme; }
  };
})();
</script>`;

// Encabezado común: marca de familia a la izquierda, botón de tema a la
// derecha. Lo usan las tres páginas para que la primera línea sea igual en
// todas (y para que el logo mande, como en el resto de la familia).
export function cabeceraFamilia(): string {
  return `<div class="cab-familia">${marcaFamilia()}${BOTON_TEMA}</div>`;
}

// Estilos propios de esta app que NO están en familia.css. Son pocos a
// propósito: lo que ya resuelve la familia no se repite acá.
// Los colores que la familia no define (el verde de "nuevo", los avisos de
// cierre, el color por fuente) usan light-dark(): familia.css declara
// color-scheme, así que cada uno toma su valor solo según el tema, sin tener
// que repetir el bloque oscuro tres veces.
export const ESTILO_CABECERA = `
  .cab-familia { display: flex; align-items: center; justify-content: space-between;
                 gap: 12px; padding: 18px 0 10px; }
`;
