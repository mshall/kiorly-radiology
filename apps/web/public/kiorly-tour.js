// Kiorly guided tour and getting-started checklist (OB-32): the shared component of the Kiorly staff web apps, shipped in the KVF tarball (web/) with
// kiorly-ui.css. Framework-free ES module. The product passes its content: role paths (owner, admin, reception, radiologist, finance, ...), each with
// checklist items and tour steps. The tour always reflects the DEPLOYED version: a step or item whose feature switch is off for the organisation, or
// whose target is not on the page, is skipped at run time (products also test that every target and feature key exists in their build).
// Accessible: the popover is a labelled non-modal dialog, focus moves to it and back, Escape closes, arrow-free buttons, RTL by logical properties,
// no motion when the person prefers reduced motion. Text is set with textContent only. Progress is a per-person convenience in localStorage.
//
// initTour({ content, t, getFeatures, roleOf, storageKey, mount }) -> { open(role?), start(role?), close() }
//   content: { roles: { [role]: { label, items: [{ id, text, hint?, tab?, feature?, check?: async () => boolean }], steps: [{ target, title, body, tab?, feature? }] } }, order: [role...] }
//   t(key) -> string (the product's dictionary), getFeatures() -> Promise<Record<string, boolean>>, roleOf() -> default role, mount: element for the checklist panel

export function initTour({ content, t, getFeatures, roleOf, storageKey = "kiorly_tour", mount, showTab }) {
  const doc = document; let features = null; let pop = null; let back = null; let idx = 0; let steps = []; let role = null;
  const store = { get() { try { return JSON.parse(localStorage.getItem(storageKey) || "{}"); } catch { return {}; } }, set(v) { try { localStorage.setItem(storageKey, JSON.stringify(v)); } catch { /* optional */ } } };
  const el = (tag, text, cls) => { const n = doc.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  const on = (key) => !key || (features ? features[key] === true : true);
  const visible = (node) => !!node && !node.closest("[hidden]") && node.getClientRects().length > 0;
  async function feats() { if (!features) { try { features = await getFeatures(); } catch { features = {}; } } return features; }

  async function render(r) {
    role = r || role || roleOf() || content.order[0]; await feats();
    const path = content.roles[role]; if (!path || !mount) return;
    const st = store.get(); const done = new Set(st[`${role}:done`] ?? []);
    const items = path.items.filter((i) => on(i.feature));
    for (const i of items) if (i.check && !done.has(i.id)) { try { if (await i.check()) done.add(i.id); } catch { /* unknown: leave unticked */ } }
    st[`${role}:done`] = [...done]; store.set(st);
    const head = el("div", undefined, "kui-tour-head");
    const h = el("h2", t("tourChecklist")); h.id = "kui-tour-h"; head.append(h);
    const pick = el("select"); pick.setAttribute("aria-label", t("tourRole"));
    for (const k of content.order) { const o = el("option", t(content.roles[k].label)); o.value = k; o.selected = k === role; pick.append(o); }
    pick.addEventListener("change", () => void render(pick.value)); head.append(pick);
    const n = items.filter((i) => done.has(i.id)).length;
    const bar = el("div", undefined, "pbar"); bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", String(items.length)); bar.setAttribute("aria-valuenow", String(n)); bar.setAttribute("aria-label", t("tourProgress"));
    const fill = el("i"); fill.style.inlineSize = `${items.length ? Math.round((n * 100) / items.length) : 0}%`; bar.append(fill);
    const list = el("ul", undefined, "kui-tour-list");
    for (const i of items) {
      const li = el("li", undefined, done.has(i.id) ? "done" : ""); const lab = el("label", undefined, "check"); const cb = el("input"); cb.type = "checkbox"; cb.checked = done.has(i.id);
      cb.addEventListener("change", () => { const s = store.get(); const d = new Set(s[`${role}:done`] ?? []); if (cb.checked) d.add(i.id); else d.delete(i.id); s[`${role}:done`] = [...d]; store.set(s); void render(role); });
      lab.append(cb, el("span", t(i.text))); li.append(lab); if (i.hint) li.append(el("span", t(i.hint), "hint"));
      if (i.tab) { const go = el("button", t("tourGo"), "btn ghost sm"); go.type = "button"; go.addEventListener("click", () => showTab?.(i.tab)); li.append(go); }
      list.append(li);
    }
    const startBtn = el("button", t("tourStart"), "btn primary sm"); startBtn.type = "button"; startBtn.addEventListener("click", () => void start(role));
    const closeBtn = el("button", t("tourHide"), "btn ghost sm"); closeBtn.type = "button"; closeBtn.addEventListener("click", () => { mount.hidden = true; const s = store.get(); s.dismissed = true; store.set(s); });
    const foot = el("div", undefined, "row"); foot.append(startBtn, closeBtn);
    mount.replaceChildren(head, el("p", `${n} / ${items.length} ${t("tourDone")}`, "hint"), bar, list, foot); mount.setAttribute("aria-labelledby", "kui-tour-h"); mount.hidden = false;
  }

  function place(target) {
    const r = target.getBoundingClientRect(), pw = Math.min(360, window.innerWidth - 32), rtl = doc.documentElement.dir === "rtl";
    pop.style.inlineSize = `${pw}px`;
    let top = r.bottom + 10; if (top + pop.offsetHeight > window.innerHeight - 16) top = Math.max(16, r.top - pop.offsetHeight - 10);
    let x = rtl ? r.right - pw : r.left; x = Math.max(16, Math.min(x, window.innerWidth - pw - 16));
    pop.style.insetBlockStart = `${Math.round(top + window.scrollY)}px`; pop.style.left = `${Math.round(x + window.scrollX)}px`;
  }
  function show(i) {
    doc.querySelector(".kui-tour-target")?.classList.remove("kui-tour-target");
    if (i < 0 || i >= steps.length) return close(i >= steps.length);
    idx = i; const s = steps[i]; if (s.tab) showTab?.(s.tab);
    const target = doc.querySelector(s.target); if (!visible(target)) return show(i + 1); // the page changed: skip what is not shown
    target.classList.add("kui-tour-target"); target.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    pop.replaceChildren();
    const h = el("h3", t(s.title)); h.id = "kui-tour-pop-h"; const b = el("p", t(s.body)); b.id = "kui-tour-pop-b";
    const counter = el("span", `${i + 1} / ${steps.length}`, "hint");
    const prev = el("button", t("tourBack"), "btn ghost sm"); prev.type = "button"; prev.disabled = i === 0; prev.addEventListener("click", () => show(i - 1));
    const next = el("button", t(i === steps.length - 1 ? "tourFinish" : "tourNext"), "btn primary sm"); next.type = "button"; next.addEventListener("click", () => show(i + 1));
    const skip = el("button", t("tourSkip"), "btn ghost sm"); skip.type = "button"; skip.addEventListener("click", () => close(false));
    const row = el("div", undefined, "row"); row.append(counter, el("span", undefined, "spacer"), skip, prev, next);
    pop.append(h, b, row); pop.hidden = false; place(target); next.focus();
  }
  async function start(r) {
    role = r || role || roleOf() || content.order[0]; await feats();
    steps = (content.roles[role]?.steps ?? []).filter((s) => on(s.feature));
    if (!steps.length) return;
    back = doc.activeElement;
    if (!pop) {
      pop = el("div", undefined, "kui-tour-pop"); pop.setAttribute("role", "dialog"); pop.setAttribute("aria-labelledby", "kui-tour-pop-h"); pop.setAttribute("aria-describedby", "kui-tour-pop-b"); pop.hidden = true;
      pop.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(false); } });
      doc.body.append(pop);
    }
    show(0);
  }
  function close(finished) {
    doc.querySelector(".kui-tour-target")?.classList.remove("kui-tour-target");
    if (pop) pop.hidden = true;
    if (finished) { const s = store.get(); s[`${role}:toured`] = true; store.set(s); }
    if (back && typeof back.focus === "function") back.focus();
  }
  /** First visit: the checklist opens once per person (dismissing it is remembered). */
  async function open(r) { await render(r); }
  async function firstRun() { const s = store.get(); if (!s.dismissed) await render(); }
  return { open, start, close: () => close(false), firstRun, refresh: () => { features = null; return render(role); } };
}
