import { DomainError } from "./errors.ts";

/**
 * R08 key images: the radiologist marks the images that carry the finding (a nodule, a fracture line) with a short label and simple annotations, and they
 * travel with the report content, so they are sealed with the text and appear in the released report. Positions are normalised to the image (0 to 1) so
 * they do not depend on the viewer's zoom. Only images of the examination's own study are accepted (checked by the product). Never pixel data here.
 */
export type AnnotationKind = "ARROW" | "ELLIPSE" | "TEXT";
export interface KeyImageAnnotation { kind: AnnotationKind; x: number; y: number; w?: number; h?: number; text?: string }
export interface KeyImage { studyInstanceUid: string; seriesInstanceUid: string; sopInstanceUid: string; frame?: number; label: string; annotations?: KeyImageAnnotation[] }
const UID = /^[0-9]+(\.[0-9]+)*$/;
const bad = (m: string) => new DomainError("INVALID_KEY_IMAGES", m);
const unit = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

/** Checks and normalises the key images of a report: at most 12, UIDs of the allowed studies, one entry per image and frame, labels up to 120 characters. */
export function checkKeyImages(list: unknown, allowedStudyUids: readonly string[]): KeyImage[] {
  if (!Array.isArray(list)) throw bad("keyImages must be a list");
  if (list.length > 12) throw bad("at most 12 key images per report");
  const seen = new Set<string>();
  return list.map((k: Record<string, unknown>, i) => {
    for (const f of ["studyInstanceUid", "seriesInstanceUid", "sopInstanceUid"] as const) if (typeof k?.[f] !== "string" || !UID.test(k[f] as string) || (k[f] as string).length > 64) throw bad(`key image ${i + 1}: ${f} must be a DICOM UID`);
    if (!allowedStudyUids.includes(k.studyInstanceUid as string)) throw new DomainError("KEY_IMAGE_NOT_IN_STUDY", `key image ${i + 1} is not from this examination's study`);
    if (k.frame !== undefined && (!Number.isInteger(k.frame) || (k.frame as number) < 1 || (k.frame as number) > 10_000)) throw bad(`key image ${i + 1}: frame is 1 or more`);
    if (typeof k.label !== "string" || !k.label.trim() || k.label.length > 120) throw bad(`key image ${i + 1}: a label of up to 120 characters is required`);
    const key = `${k.sopInstanceUid}#${k.frame ?? 1}`; if (seen.has(key)) throw bad(`key image ${i + 1} is listed twice`); seen.add(key);
    const anns = (k.annotations ?? []) as Record<string, unknown>[];
    if (!Array.isArray(anns) || anns.length > 10) throw bad(`key image ${i + 1}: at most 10 annotations`);
    const annotations = anns.map((a, j) => {
      if (!["ARROW", "ELLIPSE", "TEXT"].includes(a?.kind as string) || !unit(a.x) || !unit(a.y)) throw bad(`key image ${i + 1}, annotation ${j + 1}: kind ARROW, ELLIPSE or TEXT at x, y between 0 and 1`);
      if (a.kind === "ELLIPSE" && (!unit(a.w) || !unit(a.h))) throw bad(`key image ${i + 1}, annotation ${j + 1}: an ellipse needs w and h between 0 and 1`);
      if (a.text !== undefined && (typeof a.text !== "string" || a.text.length > 80)) throw bad(`key image ${i + 1}, annotation ${j + 1}: text up to 80 characters`);
      if (a.kind === "TEXT" && !(a.text as string | undefined)?.trim()) throw bad(`key image ${i + 1}, annotation ${j + 1}: a text annotation needs text`);
      return { kind: a.kind as AnnotationKind, x: a.x as number, y: a.y as number, ...(a.kind === "ELLIPSE" ? { w: a.w as number, h: a.h as number } : {}), ...(typeof a.text === "string" && a.text.trim() ? { text: a.text.trim() } : {}) };
    });
    return { studyInstanceUid: k.studyInstanceUid as string, seriesInstanceUid: k.seriesInstanceUid as string, sopInstanceUid: k.sopInstanceUid as string, ...(k.frame !== undefined ? { frame: k.frame as number } : {}), label: (k.label as string).trim(), ...(annotations.length ? { annotations } : {}) };
  });
}
