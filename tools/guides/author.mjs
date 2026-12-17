// Authoring helpers for Docs/guides/<product>/src/*.mjs: L() bundles one text in the four locales, guide() transposes the localized fields into prose.<locale>.
export const L = (en, ar, fr, es) => ({ en, ar, fr, es });
const LOC = ["en", "ar", "fr", "es"];
export function guide(g) {
  const prose = Object.fromEntries(LOC.map((l) => [l, {
    title: g.title[l], outcome: g.outcome[l], who: g.who[l], result: g.result[l],
    prereq: g.prereq.map((x) => x[l]), confirm: g.confirm.map((x) => x[l]), undo: g.undo.map((x) => x[l]),
    faq: g.faq.map((f) => ({ q: f.q[l], a: f.a[l] })),
  }]));
  const { title, outcome, who, result, prereq, confirm, undo, faq, ...rest } = g;
  return { ...rest, prose };
}
export const step = (id, kind, label, extra, more = {}) => ({ id, kind, ...(label ? (Array.isArray(label) ? { labels: label } : { label }) : {}), ...(extra ? { extra } : {}), ...more });
