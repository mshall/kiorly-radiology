/** Public branded portal strings (same keys and wording as the Clinic page). fr and es are MACHINE_DRAFT (not reviewed by a native speaker). Pure data. */
export type PortalLocale = "ar" | "en" | "fr" | "es";
export const PORTAL_LOCALES: readonly PortalLocale[] = ["ar", "en", "fr", "es"];

export interface PortalStrings {
  notFound: string; services: string; hours: string; directions: string; contact: string; priceOnRequest: string;
  poweredBy: string; print: string; qrTitle: string; language: string; call: string; skip: string;
}

export const PORTAL_STRINGS: Record<PortalLocale, PortalStrings> = {
  ar: { notFound: "هذه الصفحة غير متاحة.", services: "الخدمات", hours: "مواعيد العمل", directions: "الوصول إلينا", contact: "للتواصل", priceOnRequest: "السعر عند الطلب", poweredBy: "بدعم من Kiorly", print: "طباعة رمز QR", qrTitle: "امسح الرمز لفتح هذه الصفحة", language: "اللغة", call: "اتصل", skip: "تخطَّ إلى المحتوى" },
  en: { notFound: "This page is not available.", services: "Services", hours: "Opening hours", directions: "Getting here", contact: "Contact", priceOnRequest: "Price on request", poweredBy: "Powered by Kiorly", print: "Print QR code", qrTitle: "Scan to open this page", language: "Language", call: "Call", skip: "Skip to content" },
  fr: { notFound: "Cette page n'est pas disponible.", services: "Services", hours: "Horaires d'ouverture", directions: "Comment venir", contact: "Contact", priceOnRequest: "Prix sur demande", poweredBy: "Propulsé par Kiorly", print: "Imprimer le code QR", qrTitle: "Scannez pour ouvrir cette page", language: "Langue", call: "Appeler", skip: "Aller au contenu" },
  es: { notFound: "Esta página no está disponible.", services: "Servicios", hours: "Horario", directions: "Cómo llegar", contact: "Contacto", priceOnRequest: "Precio a consultar", poweredBy: "Con tecnología de Kiorly", print: "Imprimir código QR", qrTitle: "Escanee para abrir esta página", language: "Idioma", call: "Llamar", skip: "Saltar al contenido" },
};

export const LOCALE_LABEL: Record<PortalLocale, string> = { ar: "العربية", en: "English", fr: "Français", es: "Español" };
export const isRtl = (l: PortalLocale): boolean => l === "ar";
const known = (v: string): v is PortalLocale => (PORTAL_LOCALES as readonly string[]).includes(v);
/** ?lang= wins, then the first usable Accept-Language entry, else English. */
export function pickLocale(query: string | null | undefined, acceptLanguage: string | null | undefined): PortalLocale {
  const q = String(query ?? "").slice(0, 2).toLowerCase(); if (known(q)) return q;
  for (const part of String(acceptLanguage ?? "").split(",").slice(0, 8)) { const l = part.trim().slice(0, 2).toLowerCase(); if (known(l)) return l; }
  return "en";
}

/** Only a plain phone number becomes a tel: link; anything else stays text. */
export const telHref = (contact: string | null | undefined): string | null => {
  const c = (contact ?? "").trim();
  return /^\+?[0-9 ()-]{7,20}$/.test(c) ? `tel:${c.replace(/[^0-9+]/g, "")}` : null;
};
/** A brand logo is only rendered from this site (an uploaded asset path). */
export const safeLogoSrc = (p: string | null | undefined): string | null => (p && /^\/(?!\/)[^\s\\"'<>]*$/.test(p) ? p : null);
export const safeColor = (c: unknown): string => (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c) ? c : "#4338CA");
export const formatPrice = (minor: number, currency: string, locale: PortalLocale): string => {
  try { return new Intl.NumberFormat(locale === "ar" ? "ar-EG" : locale, { style: "currency", currency }).format(minor / 100); } catch { return `${(minor / 100).toFixed(2)} ${currency}`; }
};
