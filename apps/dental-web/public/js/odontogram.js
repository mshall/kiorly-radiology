import { h } from "./ui.js";
import { t, lang, digits } from "./i18n.js";

/**
 * Interactive odontogram (SVG). Draws permanent, primary or mixed dentition. A tooth is a square split into four trapezoids and a centre:
 * the outer four are the facial, oral, mesial and distal surfaces (mesial always faces the midline), the centre is occlusal or incisal.
 * Conditions are shown by pattern AND by label, never by colour alone. Keyboard: arrows move between teeth, Enter or Space selects; the side panel
 * offers the same surface choices as checkboxes. The component only draws and reports; saving belongs to the caller.
 */
const GLYPH = { CROWN: "Cr", VENEER: "Vn", ROOT_CANAL_TREATED: "RCT", IMPLANT: "Imp", PONTIC: "Pon", UNERUPTED: "Un", PARTIALLY_ERUPTED: "pEr", IMPACTED: "Ip", RETAINED_ROOT: "RR", PERIAPICAL_LESION: "PA", DISCOLORATION: "Dc" };
const ROWS = {
  PERMANENT: [{ teeth: [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28], arch: "UPPER" }, { teeth: [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38], arch: "LOWER" }],
  PRIMARY: [{ teeth: [55, 54, 53, 52, 51, 61, 62, 63, 64, 65], arch: "UPPER" }, { teeth: [85, 84, 83, 82, 81, 71, 72, 73, 74, 75], arch: "LOWER" }],
};
const PATTERNS = { caries: "p-caries", restoration: "p-rest", sealant: "p-seal", fracture: "p-frac", wear: "p-wear" };

export function toothLabel(cat, fdi, numbering) { const x = cat.byFdi[fdi]; return digits(numbering === "UNIVERSAL" ? x.universal : numbering === "PALMER" ? x.palmerDisplay : String(fdi)); }
export function indexCatalog(cat) { cat.byFdi = Object.fromEntries(cat.teeth.map((x) => [x.fdi, x])); return cat; }
export const toothName = (cat, fdi) => cat.byFdi[fdi][lang() === "ar" ? "nameAr" : "nameEn"];
export const summarise = (cat, fdi, fs) => fs.length ? fs.map((f) => `${cat.conditions[f.condition][lang()]}${f.surfaces?.length ? ` (${f.surfaces.join("")})` : ""}`).join("; ") : t("chart.healthy");

function polygons(S) {
  const a = S * 0.3, b = S * 0.7;
  return { top: `0,0 ${S},0 ${b},${a} ${a},${a}`, bottom: `0,${S} ${S},${S} ${b},${b} ${a},${b}`, left: `0,0 ${a},${a} ${a},${b} 0,${S}`, right: `${S},0 ${b},${a} ${b},${b} ${S},${S}`, center: `${a},${a} ${b},${a} ${b},${b} ${a},${b}` };
}
export function patterns() {
  const stroke = (id, c, body) => h("pattern", { id, width: "6", height: "6", patternUnits: "userSpaceOnUse" }, h("rect", { width: "6", height: "6", fill: "var(--tooth)" }), body(c));
  return h("defs", {},
    stroke("p-caries", "var(--c-caries)", (c) => h("path", { d: "M0 6L6 0", stroke: c, "stroke-width": "2.2" })),
    stroke("p-rest", "var(--c-rest)", () => h("rect", { width: "6", height: "6", fill: "var(--c-rest)" })),
    stroke("p-seal", "var(--c-seal)", (c) => h("circle", { cx: "3", cy: "3", r: "1.7", fill: c })),
    stroke("p-frac", "var(--c-frac)", (c) => h("path", { d: "M3 0V6", stroke: c, "stroke-width": "1.8" })),
    stroke("p-wear", "var(--c-wear)", (c) => h("path", { d: "M0 0L6 6", stroke: c, "stroke-width": "1.4" })));
}

export function legend(cat) {
  const sw = { CARIES: "sw-caries", RESTORATION: "sw-rest", SEALANT: "sw-seal", FRACTURE: "sw-frac", WEAR: "sw-wear" };
  return h("div", { class: "legend", "aria-label": t("chart.legend") }, cat.surfaceConditions.map((c) => h("span", {}, h("i", { class: sw[c] }), cat.conditions[c][lang()])), h("span", {}, "Cr/Vn/RCT/Imp/Pon/Un/Ip/RR/PA/Dc = ", t("chart.wholeTooth")), h("span", {}, "✕ = ", cat.conditions.MISSING[lang()]));
}

export function Odontogram(o) {
  const { cat, dentition, onTooth, onSurface } = o; const st = { numbering: o.numbering ?? "FDI", findings: o.findings ?? {}, selected: o.selected ?? null, surfaces: new Set(o.surfaces ?? []), readOnly: !!o.readOnly };
  const svg = h("svg", { class: "odo-svg", viewBox: `0 0 1000 ${dentition === "MIXED" ? 640 : 380}`, role: "group", "aria-label": t("chart.title") });
  const toothEls = new Map();
  function draw() {
    svg.replaceChildren(patterns()); toothEls.clear();
    const rows = dentition === "MIXED" ? [{ ...ROWS.PERMANENT[0], scale: 1, y: 50 }, { ...ROWS.PRIMARY[0], scale: 0.8, y: 190 }, { ...ROWS.PRIMARY[1], scale: 0.8, y: 330 }, { ...ROWS.PERMANENT[1], scale: 1, y: 470 }]
      : dentition === "PRIMARY" ? [{ ...ROWS.PRIMARY[0], scale: 1.25, y: 70 }, { ...ROWS.PRIMARY[1], scale: 1.25, y: 235 }] : [{ ...ROWS.PERMANENT[0], scale: 1, y: 60 }, { ...ROWS.PERMANENT[1], scale: 1, y: 220 }];
    for (const row of rows) {
      const S = 46 * row.scale, pitch = S + 14 * row.scale; const x0 = 500 - (row.teeth.length * pitch) / 2 + (pitch - S) / 2;
      row.teeth.forEach((fdi, i) => svg.append(tooth(fdi, x0 + i * pitch + (i >= row.teeth.length / 2 ? 14 : 0) - 7, row.y, S, row.arch)));
    }
    svg.append(h("line", { x1: "500", y1: "10", x2: "500", y2: dentition === "MIXED" ? "630" : "370", stroke: "var(--line)", "stroke-dasharray": "4 6" }));
    const rovers = [...toothEls.values()]; const cur = st.selected && toothEls.get(st.selected) ? toothEls.get(st.selected) : rovers[0]; cur?.setAttribute("tabindex", "0");
  }
  function tooth(fdi, x, y, S, arch) {
    const info = cat.byFdi[fdi]; const fs = st.findings[String(fdi)] ?? []; const P = polygons(S);
    const left = info.quadrant === 1 || info.quadrant === 4 || info.quadrant === 5 || info.quadrant === 8; // viewer's left half
    const map = { top: arch === "UPPER" ? "B" : "L", bottom: arch === "UPPER" ? "P" : "B", left: left ? "D" : "M", right: left ? "M" : "D", center: info.surfaces.includes("I") ? "I" : "O" };
    const conds = fs.map((f) => f.condition); const cls = ["tooth", st.selected === fdi ? "sel" : "", conds.includes("MISSING") ? "missing" : "", conds.includes("CROWN") ? "crown" : "", conds.includes("IMPLANT") ? "implant" : "", conds.includes("UNERUPTED") || conds.includes("IMPACTED") ? "unerupted" : ""].filter(Boolean).join(" ");
    const label = `${t("chart.tooth")} ${toothLabel(cat, fdi, st.numbering)}, ${toothName(cat, fdi)}: ${summarise(cat, fdi, fs)}`;
    const g = h("g", { class: cls, transform: `translate(${x},${y})`, role: "button", tabindex: "-1", "aria-pressed": String(st.selected === fdi), "aria-label": label, "data-fdi": String(fdi),
      onClick: () => onTooth?.(fdi), onKeydown: (e) => key(e, fdi, arch) });
    g.append(h("title", {}, label));
    g.append(h("rect", { class: "shape", x: "0", y: "0", width: String(S), height: String(S), rx: String(S * 0.12) }));
    for (const [pos, pts] of Object.entries(P)) {
      const surf = map[pos]; const f = fs.find((q) => q.surfaces?.includes(surf)); const on = st.selected === fdi && st.surfaces.has(surf);
      g.append(h("polygon", { points: pts, class: `srf ${f ? f.condition.toLowerCase() : ""} ${on ? "on" : ""}`, "data-surface": surf, onClick: (e) => { if (st.readOnly) return; e.stopPropagation(); onSurface?.(fdi, surf); } }));
    }
    const glyph = fs.filter((f) => GLYPH[f.condition]).map((f) => GLYPH[f.condition]).join("·");
    if (glyph) g.append(h("text", { class: "glyph", x: String(S / 2), y: String(S / 2 + 4) }, glyph));
    if (conds.includes("MISSING")) g.append(h("path", { class: "x", d: `M4 4L${S - 4} ${S - 4}M${S - 4} 4L4 ${S - 4}` }));
    g.append(h("text", { class: "num", x: String(S / 2), y: arch === "UPPER" ? String(-9) : String(S + 22), onClick: () => onTooth?.(fdi) }, toothLabel(cat, fdi, st.numbering)));
    toothEls.set(fdi, g); return g;
  }
  function key(e, fdi, arch) {
    const order = [...toothEls.keys()]; const rows = [order.filter((n) => cat.byFdi[n].arch === "UPPER" && !cat.byFdi[n].primary), order.filter((n) => cat.byFdi[n].arch === "LOWER" && !cat.byFdi[n].primary), order.filter((n) => cat.byFdi[n].arch === "UPPER" && cat.byFdi[n].primary), order.filter((n) => cat.byFdi[n].arch === "LOWER" && cat.byFdi[n].primary)].filter((r) => r.length);
    const rtl = false; const r = rows.find((q) => q.includes(fdi)); const i = r.indexOf(fdi); let n = null;
    if (e.key === "ArrowRight") n = r[Math.min(r.length - 1, i + (rtl ? -1 : 1))]; else if (e.key === "ArrowLeft") n = r[Math.max(0, i - (rtl ? -1 : 1))];
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { const ri = rows.indexOf(r) + (e.key === "ArrowDown" ? 1 : -1); const tr = rows[ri]; if (tr) n = tr[Math.min(tr.length - 1, Math.round((i / Math.max(1, r.length - 1)) * (tr.length - 1)))]; }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onTooth?.(fdi); return; } else if (e.key === "Home") n = r[0]; else if (e.key === "End") n = r.at(-1);
    if (n !== null) { e.preventDefault(); for (const g of toothEls.values()) g.setAttribute("tabindex", "-1"); const g = toothEls.get(n); g.setAttribute("tabindex", "0"); g.focus(); }
  }
  draw();
  return { el: svg, set(next) { const f = document.activeElement?.getAttribute?.("data-fdi"); Object.assign(st, next, next.surfaces ? { surfaces: new Set(next.surfaces) } : {}); draw(); if (f) toothEls.get(Number(f))?.focus(); } };
}
