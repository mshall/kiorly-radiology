import { t, lang } from "./i18n.js";

/** Tiny hyperscript. Text is always set as a text node (never HTML), so patient data cannot inject markup. */
export function h(tag, props, ...kids) {
  const el = document.createElementNS(tag === "svg" || tag === "path" || tag === "g" || tag === "circle" || tag === "rect" || tag === "text" || tag === "polygon" || tag === "line" || tag === "defs" || tag === "pattern" || tag === "title" ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.setAttribute("class", v);
    else if (k === "value" && "value" in el) el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  const add = (c) => { if (c === null || c === undefined || c === false) return; if (Array.isArray(c)) return c.forEach(add); el.append(c instanceof Node ? c : document.createTextNode(String(c))); };
  kids.forEach(add);
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const uid = (p = "id") => `${p}-${crypto.randomUUID().slice(0, 8)}`;
let seq = 0; export const domId = (p = "f") => `${p}${++seq}`;

const ICONS = {
  today: "M4 5h16v14H4zM4 9h16M9 3v4M15 3v4", patients: "M16 11a4 4 0 1 0-8 0M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6", schedule: "M3 7h18M7 3v4M17 3v4M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 14h3", recalls: "M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2",
  billing: "M3 7h18v10H3zM3 11h18M7 15h3", lab: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3", steril: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4", reports: "M5 20V10M12 20V4M19 20v-7", settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
  admin: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7zM9 12l2 2 4-4", empty: "M4 6h16v12H4zM4 10h16M9 14h6", warn: "M12 4l9 16H3zM12 10v4M12 17v.5",
};
export function icon(name) { return h("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, h("path", { d: ICONS[name] ?? ICONS.empty })); }

export function toast(msg, kind = "info") {
  const el = h("div", { class: `toast ${kind}`, role: kind === "bad" ? "alert" : "status" }, msg); $("#toasts").append(el);
  setTimeout(() => el.remove(), kind === "bad" ? 8000 : 4500);
}
export const badge = (text, tone = "") => h("span", { class: `badge ${tone}` }, text);
export function banner(text, tone = "info", extra) { return h("div", { class: `banner ${tone}`, role: tone === "bad" || tone === "warn" ? "alert" : "note" }, h("span", {}, text), extra); }

export function skeleton(n = 4) { const w = h("div", { "aria-busy": "true", "aria-label": t("loading") }); for (let i = 0; i < n; i++) w.append(h("div", { class: "skel" })); return w; }
export function empty(title, hint, action, ic = "empty") { return h("div", { class: "empty" }, icon(ic), h("h2", {}, title), hint && h("p", {}, hint), action); }
export function errorState(e, retry) {
  return h("div", { class: "empty", role: "alert" }, icon("warn"), h("h3", {}, t("errorTitle")), h("p", {}, e?.friendly ?? e?.message ?? String(e)), retry && h("button", { class: "btn ghost", onClick: retry }, t("retry")));
}

/** Runs `load` into `host` with a skeleton first, an error state with retry, and the rendered result. */
export async function mount(host, load, render) {
  clear(host).append(skeleton());
  const run = async () => {
    try { const data = await load(); clear(host); const out = await render(data, run); if (out) host.append(out); }
    catch (e) { if (e?.status === 401) return; clear(host).append(errorState(e, run)); }
  };
  await run();
}

export function field(label, input, { hint, error, id } = {}) {
  const i = id ?? domId("fld"); input.id = i; if (hint) input.setAttribute("aria-describedby", `${i}-h`); if (error) { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", `${i}-e`); }
  return h("div", {}, h("label", { for: i }, label), input, hint && h("div", { class: "hint", id: `${i}-h` }, hint), error && h("div", { class: "err", id: `${i}-e` }, error));
}
export const input = (props = {}) => h("input", props);
export const select = (opts, value, props = {}) => { const s = h("select", props, opts.map(([v, l]) => h("option", { value: v }, l))); if (value !== undefined) s.value = value; return s; };
export const textarea = (props = {}) => h("textarea", props);
export function checkbox(label, props = {}) { const id = domId("cb"); return h("div", { class: "check" }, h("input", { type: "checkbox", id, ...props }), h("label", { for: id }, label)); }

export function table(cols, rows, { caption, onRow, emptyNode } = {}) {
  if (!rows.length) return emptyNode ?? empty(t("nothingHere"));
  return h("div", { class: "tbl-wrap", tabindex: "0", role: "region", "aria-label": caption ?? t("table") }, h("table", {}, caption && h("caption", { class: "sr-only" }, caption),
    h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", class: c.num ? "num" : "" }, c.label || h("span", { class: "sr-only" }, t("actions")))))),
    h("tbody", {}, rows.map((r) => { const tr = h("tr", { class: onRow ? "click" : "", tabindex: onRow ? "0" : null, onClick: onRow ? () => onRow(r) : null, onKeydown: onRow ? (e) => { if (e.key === "Enter") onRow(r); } : null }, cols.map((c) => h("td", { class: c.num ? "num" : "" }, c.render ? c.render(r) : r[c.key] ?? ""))); return tr; }))));
}
export function tabs(items, active, onChange) {
  const bar = h("div", { class: "tabs", role: "tablist" }, items.map(([k, label]) => h("button", { role: "tab", id: `tab-${k}`, "aria-selected": String(k === active), tabindex: k === active ? "0" : "-1", onClick: () => onChange(k), onKeydown: (e) => {
    const i = items.findIndex((x) => x[0] === k); const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; const rtl = document.documentElement.dir === "rtl"; if (!d) return; const n = items[(i + (rtl ? -d : d) + items.length) % items.length]; onChange(n[0]); setTimeout(() => $(`#tab-${n[0]}`)?.focus()); } }, label)));
  return bar;
}

/** Modal dialog: focus trap, Escape closes, focus returns to the opener. */
export function modal({ title, body, actions, wide = false, onClose }) {
  const host = $("#modal"); const opener = document.activeElement; const tid = domId("mt");
  const close = (v) => { clear(host); document.removeEventListener("keydown", onKey, true); opener?.focus?.(); onClose?.(v); };
  const box = h("div", { class: `modal${wide ? " wide" : ""}`, role: "dialog", "aria-modal": "true", "aria-labelledby": tid }, h("h2", { id: tid }, title), body, actions && h("div", { class: "actions" }, actions(close)));
  function onKey(e) {
    if (e.key === "Escape") { e.stopPropagation(); close(null); }
    if (e.key === "Tab") { const f = [...box.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null); if (!f.length) return; const first = f[0], last = f.at(-1); if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
  }
  document.addEventListener("keydown", onKey, true); clear(host).append(box);
  setTimeout(() => (box.querySelector("input,select,textarea,button") ?? box).focus(), 0);
  return close;
}
export function confirmDialog({ title, text, confirmLabel, tone = "ok", needReason = false }) {
  return new Promise((res) => {
    const reason = needReason ? textarea({ "aria-label": t("reason") }) : null;
    modal({ title, body: h("div", { class: "stack" }, h("p", {}, text), reason && field(t("reason"), reason)), onClose: (v) => res(v ?? null),
      actions: (close) => [h("button", { class: "btn ghost", onClick: () => close(null) }, t("cancel")), h("button", { class: `btn ${tone === "bad" ? "danger" : ""}`, onClick: () => { if (needReason && !reason.value.trim()) { reason.focus(); return; } close(needReason ? { reason: reason.value.trim() } : {}); } }, confirmLabel ?? t("confirm"))] });
  });
}
/** Form dialog: `fields` is [{name,label,type,options,required,hint,value}]; resolves with the values or null. */
export function formDialog({ title, fields, submitLabel, intro, wide }) {
  return new Promise((res) => {
    const els = {}; const form = h("form", { class: "form cols", novalidate: "", onSubmit: (e) => e.preventDefault() });
    if (intro) form.append(h("div", { style: null, class: "banner", role: "note" }, intro));
    for (const f of fields) {
      const el = f.type === "select" ? select(f.options, f.value) : f.type === "textarea" ? textarea({ value: f.value ?? "" }) : f.type === "checkbox" ? null : input({ type: f.type ?? "text", value: f.value ?? "", ...(f.attrs ?? {}) });
      if (f.type === "checkbox") { const cb = checkbox(f.label); cb.querySelector("input").checked = !!f.value; els[f.name] = cb.querySelector("input"); form.append(cb); continue; }
      els[f.name] = el; if (f.required) el.setAttribute("aria-required", "true"); form.append(field(f.label, el, { hint: f.hint }));
    }
    const submit = (close) => { const out = {}; for (const f of fields) { const el = els[f.name]; const v = f.type === "checkbox" ? el.checked : el.value.trim(); if (f.required && (v === "" || v === undefined)) { el.focus(); toast(`${f.label}: ${t("required")}`, "bad"); return; } out[f.name] = f.type === "number" && v !== "" ? Number(v) : v; } close(out); };
    modal({ title, body: form, wide, onClose: (v) => res(v ?? null), actions: (close) => [h("button", { class: "btn ghost", type: "button", onClick: () => close(null) }, t("cancel")), h("button", { class: "btn", type: "button", onClick: () => submit(close) }, submitLabel ?? t("save"))] });
    form.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); $(".modal .actions .btn:last-child")?.click(); } });
  });
}
export const dl = (pairs) => h("dl", { class: "kv" }, pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v ?? "")]));
export const pill = (cond, yes, no) => badge(cond ? yes : no, cond ? "ok" : "warn");
export const stateBadge = (state, map = {}) => { const tone = map[state] ?? (/(COMPLETED|PAID|APPROVED|ACCEPTED|SIGNED|ISSUED|RELEASED|DONE|FITTED)/.test(state) ? "ok" : /(CANCELLED|NO_SHOW|DENIED|VOID|DECLINED|FAILED|RECALLED|OVERDUE)/.test(state) ? "bad" : /(PRESENTED|PARTIAL|IN_|PENDING|DRAFT|BOOKED|CONFIRMED|CHECKED)/.test(state) ? "warn" : "info"); return badge(t(`state.${state}`) , tone); };
export const money = (minor, cur = "EGP") => minor === null || minor === undefined ? "—" : new Intl.NumberFormat(lang() === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency: cur }).format(minor / 100);
export const dt = (iso, o = { dateStyle: "medium", timeStyle: "short" }) => iso ? new Intl.DateTimeFormat(lang() === "ar" ? "ar-EG" : "en-GB", { ...o, timeZone: window.__tz ?? "Africa/Cairo" }).format(new Date(iso)) : "";
export const dOnly = (iso) => dt(iso, { dateStyle: "medium" });
export const tOnly = (iso) => dt(iso, { timeStyle: "short" });
export function download(name, text, mime = "text/csv") { const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` })), download: name }); document.body.append(a); a.click(); a.remove(); }
