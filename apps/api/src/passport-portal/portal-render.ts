import qrcode from "qrcode-generator";
import type { PublicPortal } from "./portal-profile.core.ts";
import { formatPrice, isRtl, LOCALE_LABEL, PORTAL_LOCALES, PORTAL_STRINGS, safeColor, safeLogoSrc, telHref, type PortalLocale } from "./portal-strings.ts";

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Inline SVG QR code (error correction M). Server side, so the page needs no script to show it. */
export function qrSvg(text: string, label: string): string {
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(), m = 4; let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m},${r + m}h1v1h-1z`;
  const size = n + 2 * m;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="240" height="240" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const head = (locale: PortalLocale, title: string, robots: string, color: string) =>
  `<!doctype html><html lang="${locale}" dir="${isRtl(locale) ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="${robots}"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#111;background:#fff}.w{max-width:42rem;margin:0 auto;padding:1.5rem 1rem}
.sk{position:absolute;inset-inline-start:-999px}.sk:focus{position:static;text-decoration:underline}
.lg{display:flex;justify-content:flex-end;gap:.25rem;margin-bottom:1rem}.lg a,.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px;padding:0 .75rem;border:1px solid #888;border-radius:6px;color:#111;background:#fff;text-decoration:none;font:inherit;font-size:.9rem;cursor:pointer}
.lg a[aria-current=true]{background:${color};border-color:${color};color:#fff}
h1{font-size:1.6rem;margin:0}h2{font-size:1.15rem;margin:1.5rem 0 .5rem}header{display:flex;align-items:center;gap:.75rem;border-bottom:4px solid ${color};padding-bottom:1rem}header h1{color:${color}}
header img{width:56px;height:56px;object-fit:contain;border-radius:6px}ul{list-style:none;margin:0;padding:0;border:1px solid #ccc;border-radius:6px}li{display:flex;justify-content:space-between;gap:.75rem;padding:.75rem;border-bottom:1px solid #ddd}li:last-child{border:0}.pr{color:#555;font-size:.9rem}
.call{display:inline-flex;align-items:center;min-height:44px;padding:0 1rem;border-radius:6px;background:${color};color:#fff;text-decoration:none}.qr{text-align:center;margin-top:2rem;break-inside:avoid}.ft{margin-top:2rem;text-align:center;font-size:.8rem;color:#555}p{white-space:pre-line}
@media print{.lg,.nop{display:none}}</style></head>`;

/** The one answer for an unknown slug, a draft, an unpublished portal and a flag-OFF organisation: byte-identical, never indexed. */
export function renderNotFound(locale: PortalLocale): string {
  const s = PORTAL_STRINGS[locale];
  return `${head(locale, s.notFound, "noindex,nofollow", "#4338CA")}<body><div class="w"><main id="portal-main"><p role="status" style="text-align:center;padding:4rem 0">${esc(s.notFound)}</p></main></div></body></html>`;
}

/** The public branded page, from the published projection only. `pageUrl` is the QR payload (slug and source label; no person data). */
export function renderPortal(p: PublicPortal, locale: PortalLocale, pageUrl: string): string {
  const s = PORTAL_STRINGS[locale], color = safeColor(p.brand.primaryColor), logo = safeLogoSrc(p.brand.logo), tel = telHref(p.contact);
  const langs = PORTAL_LOCALES.map((l) => `<a href="?lang=${l}" lang="${l}" hreflang="${l}"${l === locale ? ' aria-current="true"' : ""}>${esc(LOCALE_LABEL[l])}</a>`).join("");
  const services = p.services.length ? `<section aria-labelledby="pp-s"><h2 id="pp-s">${esc(s.services)}</h2><ul>${p.services.map((x) => `<li><span>${esc(x.name)}</span><span class="pr">${x.price ? esc(formatPrice(x.price.minor, x.price.currency, locale)) : esc(s.priceOnRequest)}</span></li>`).join("")}</ul></section>` : "";
  const block = (id: string, h: string, body: string | null) => (body ? `<section aria-labelledby="${id}"><h2 id="${id}">${esc(h)}</h2><p>${esc(body)}</p></section>` : "");
  const contact = p.contact ? `<section aria-labelledby="pp-c"><h2 id="pp-c">${esc(s.contact)}</h2>${tel ? `<a class="call" href="${esc(tel)}">${esc(s.call)}: ${esc(p.contact)}</a>` : `<p>${esc(p.contact)}</p>`}</section>` : "";
  return `${head(locale, p.displayName, "index,follow", color)}<body><div class="w"><a class="sk" href="#portal-main">${esc(s.skip)}</a><nav class="lg" aria-label="${esc(s.language)}">${langs}</nav><main id="portal-main"><article>
<header>${logo ? `<img src="${esc(logo)}" alt="" referrerpolicy="no-referrer">` : ""}<h1>${esc(p.displayName)}</h1></header>${services}${block("pp-h", s.hours, p.hours)}${block("pp-d", s.directions, p.directions)}${contact}
<section class="qr" aria-label="${esc(s.qrTitle)}">${qrSvg(pageUrl, s.qrTitle)}<p>${esc(s.qrTitle)}</p><button type="button" class="btn nop" id="pp-print">${esc(s.print)}</button></section>
${p.brand.poweredByKiorly ? `<footer class="ft">${esc(s.poweredBy)}</footer>` : ""}</article></main></div><script src="/app/portal-print.js"></script></body></html>`;
}
