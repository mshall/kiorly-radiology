import { toothInfo, formatTooth, palmerDisplay } from "./numbering.ts";
import type { Numbering, Surface } from "./numbering.ts";
import type { Condition } from "./odontogram.ts";
import type { Specialty } from "./specialties.ts";

/** Egypt localization (Arabic first, English). FDI is the default numbering in Egypt; EGP; Arabic-Indic digits optional. */
export type Locale = "ar" | "en";
const NAME_EN = ["", "central incisor", "lateral incisor", "canine", "first premolar", "second premolar", "first molar", "second molar", "third molar"];
const NAME_AR = ["", "القاطعة المركزية", "القاطعة الجانبية", "الناب", "الضاحك الأول", "الضاحك الثاني", "الضرس الأول", "الضرس الثاني", "ضرس العقل"];
const PRIM_EN = ["", "central incisor", "lateral incisor", "canine", "first molar", "second molar"];
const PRIM_AR = ["", "القاطعة المركزية", "القاطعة الجانبية", "الناب", "الضرس الأول", "الضرس الثاني"];

export function toothName(fdi: number, locale: Locale): string {
  const t = toothInfo(fdi);
  if (locale === "en") return `${t.arch === "UPPER" ? "Upper" : "Lower"} ${t.side === "RIGHT" ? "right" : "left"} ${t.primary ? "primary " : ""}${(t.primary ? PRIM_EN : NAME_EN)[t.position]}`;
  // Arch and side in brackets avoids gender agreement errors between tooth nouns.
  return `${(t.primary ? PRIM_AR : NAME_AR)[t.position]}${t.primary ? " اللبنية" : ""} (الفك ${t.arch === "UPPER" ? "العلوي" : "السفلي"}، الجهة ${t.side === "RIGHT" ? "اليمنى" : "اليسرى"})`;
}
export function toothLabel(fdi: number, numbering: Numbering, locale: Locale, arabicDigits = false): string {
  const code = numbering === "PALMER" ? palmerDisplay(fdi) : formatTooth(fdi, numbering);
  return `${locale === "ar" && arabicDigits ? toArabicDigits(code) : code} · ${toothName(fdi, locale)}`;
}
export const SURFACE_NAMES: Readonly<Record<Surface, { en: string; ar: string }>> = {
  M: { en: "Mesial", ar: "إنسي" }, D: { en: "Distal", ar: "وحشي" }, B: { en: "Buccal / labial", ar: "دهليزي" }, L: { en: "Lingual", ar: "لساني" },
  P: { en: "Palatal", ar: "حنكي" }, O: { en: "Occlusal", ar: "إطباقي" }, I: { en: "Incisal", ar: "قاطع" },
};
export const CONDITION_NAMES: Readonly<Record<Condition, { en: string; ar: string }>> = {
  CARIES: { en: "Caries", ar: "تسوس" }, RESTORATION: { en: "Restoration", ar: "حشو" }, SEALANT: { en: "Sealant", ar: "حشو وقائي" }, FRACTURE: { en: "Fracture", ar: "كسر" },
  WEAR: { en: "Wear", ar: "تآكل" }, CROWN: { en: "Crown", ar: "تاج" }, VENEER: { en: "Veneer", ar: "قشرة" }, ROOT_CANAL_TREATED: { en: "Root canal treated", ar: "معالج عصبيًا" },
  IMPLANT: { en: "Implant", ar: "زرعة" }, PONTIC: { en: "Bridge pontic", ar: "سن جسر" }, MISSING: { en: "Missing", ar: "مفقود" }, UNERUPTED: { en: "Unerupted", ar: "لم يبزغ" },
  PARTIALLY_ERUPTED: { en: "Partially erupted", ar: "بازغ جزئيًا" }, IMPACTED: { en: "Impacted", ar: "منطمر" }, RETAINED_ROOT: { en: "Retained root", ar: "جذر متبقٍ" },
  PERIAPICAL_LESION: { en: "Periapical lesion", ar: "آفة حول الذروة" }, DISCOLORATION: { en: "Discoloration", ar: "تغير اللون" },
};
export const SPECIALTY_NAMES: Readonly<Record<Specialty, { en: string; ar: string }>> = {
  GENERAL: { en: "General dentistry", ar: "طب الأسنان العام" }, ORTHODONTICS: { en: "Orthodontics", ar: "تقويم الأسنان" }, ENDODONTICS: { en: "Endodontics", ar: "علاج الجذور" },
  PERIODONTICS: { en: "Periodontics", ar: "علاج اللثة" }, IMPLANTOLOGY: { en: "Implantology", ar: "زراعة الأسنان" }, PROSTHODONTICS: { en: "Prosthodontics", ar: "التركيبات" },
  PEDIATRIC: { en: "Pediatric dentistry", ar: "طب أسنان الأطفال" }, ORAL_SURGERY: { en: "Oral surgery", ar: "جراحة الفم" },
};
export function toArabicDigits(s: string): string { return s.replace(/[0-9]/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)] as string); }
/** EGP amounts from minor units (piastres), using the platform's Intl formatting. */
export function formatEgp(minor: number, locale: Locale): string { return new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency: "EGP" }).format(minor / 100); }
