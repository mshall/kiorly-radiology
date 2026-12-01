import { createHash } from "node:crypto";
import { DomainError } from "@kiorly/vertical-framework";

/** Clinical attachments: intraoral and extraoral photos, scanned documents, 2D radiographs exported as images or DICOM files, and 3D scans. */
export type AttachmentKind = "PHOTO" | "XRAY_IMAGE" | "DICOM_FILE" | "DOCUMENT" | "SCAN_3D";
export const ATTACHMENT_KINDS: readonly AttachmentKind[] = ["PHOTO", "XRAY_IMAGE", "DICOM_FILE", "DOCUMENT", "SCAN_3D"];
export const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
const SIGS: { mime: string; test: (b: Buffer) => boolean }[] = [
  { mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: "image/webp", test: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
  { mime: "application/pdf", test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  { mime: "application/dicom", test: (b) => b.length > 132 && b.subarray(128, 132).toString("latin1") === "DICM" },
  { mime: "model/stl", test: (b) => b.subarray(0, 5).toString("latin1") === "solid" || (b.length > 84 && b.readUInt32LE(80) * 50 + 84 === b.length) },
];
const KIND_MIMES: Record<AttachmentKind, string[]> = { PHOTO: ["image/jpeg", "image/png", "image/webp"], XRAY_IMAGE: ["image/jpeg", "image/png", "image/webp"], DICOM_FILE: ["application/dicom"], DOCUMENT: ["application/pdf", "image/jpeg", "image/png"], SCAN_3D: ["model/stl"] };
/** The type is decided from the file's own bytes, never from the name or the declared type. */
export function sniffMime(b: Buffer): string | null { return SIGS.find((s) => s.test(b))?.mime ?? null; }
export function checkAttachment(kind: AttachmentKind, declared: string, data: Buffer): { mime: string; sha256: string } {
  if (!data.length) throw new DomainError("ATTACHMENT_INVALID", "empty file");
  if (data.length > MAX_ATTACHMENT_BYTES) throw new DomainError("ATTACHMENT_TOO_LARGE", `files are at most ${MAX_ATTACHMENT_BYTES / 1048576} MB`);
  const mime = sniffMime(data);
  if (!mime) throw new DomainError("ATTACHMENT_INVALID", "unsupported or unrecognised file type");
  if (declared && declared !== mime) throw new DomainError("ATTACHMENT_INVALID", "the declared type does not match the file");
  if (!KIND_MIMES[kind].includes(mime)) throw new DomainError("ATTACHMENT_INVALID", `${kind} cannot be a ${mime} file`);
  return { mime, sha256: createHash("sha256").update(data).digest("hex") };
}
export const safeFilename = (n: string) => n.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 100) || "file";
