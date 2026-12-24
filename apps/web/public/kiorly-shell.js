// Shell for plain-HTML apps: collapsible sidebar, screen search (Ctrl/Cmd+K) and compact density.
// Wires itself to `.shell > nav.side`. Commands are the navigation items the app is already showing, so it grants nothing.
(function () {
  "use strict";
  var fold = function (s) { return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ًͯ-ٰٟـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه"); };
  var filter = function (items, query) {
    var words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return items;
    var first = function (c) { return fold(c.label).indexOf(words[0]) === 0 ? 0 : 1; };
    return items.filter(function (c) { var hay = fold(c.label); return words.every(function (w) { return hay.indexOf(w) >= 0; }); }).sort(function (a, b) { return first(a) - first(b); });
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = { filter: filter }; return; }

  var root = document.documentElement, shell = document.querySelector(".shell"), nav = shell && shell.querySelector("nav.side");
  if (!nav) return;
  var WORDS = {
    en: { collapse: "Collapse sidebar", expand: "Expand sidebar", search: "Go to a screen", type: "Type a screen name", none: "No matching screen", compact: "Use compact rows", comfortable: "Use comfortable rows" },
    ar: { collapse: "طي الشريط الجانبي", expand: "توسيع الشريط الجانبي", search: "الانتقال إلى شاشة", type: "اكتب اسم الشاشة", none: "لا توجد شاشة مطابقة", compact: "استخدام صفوف مضغوطة", comfortable: "استخدام صفوف مريحة" }
  };
  if (window.kxShellWords) { Object.assign(WORDS, window.kxShellWords); }
  var t = function () { var w = WORDS[root.lang] || WORDS.en; return Object.assign({}, WORDS.en, w); };
  var read = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  var write = function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
  var el = function (tag, cls) { var n = document.createElement(tag); if (cls) n.className = cls; return n; };
  var icon = function (d) {
    var NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", d); s.appendChild(p); return s;
  };
  var button = function (cls, d) { var b = el("button", cls); b.type = "button"; b.appendChild(icon(d)); return b; };

  var tools = el("div", "kx-shell-tools"), toggle = button("kx-rail-toggle", "M4 5h16v14H4zM9 5v14"), find = button("kx-find", "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4");
  tools.append(toggle, find); nav.prepend(tools);
  // Labels are visible by default on a wide screen (W234-F18): an icon-only rail made people hover to learn the names. A person's own choice (kx-rail) always wins;
  // below 1024 px the rail stays collapsed until it is opened.
  var wide = function () { return window.matchMedia ? window.matchMedia("(min-width: 1024px)").matches : true; };
  var stored = read("kx-rail");
  var collapsed = stored === "collapsed" || (stored !== "open" && !wide());
  var items = function () {
    return Array.prototype.filter.call(nav.querySelectorAll("[data-tab], a[href]"), function (n) { return !n.closest("[hidden]"); });
  };
  var label = function (n) { return (n.textContent || "").trim(); };
  var paint = function () {
    var w = t();
    if (collapsed) shell.setAttribute("data-kx-rail", "collapsed"); else shell.removeAttribute("data-kx-rail");
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", collapsed ? w.expand : w.collapse); toggle.title = toggle.getAttribute("aria-label");
    find.setAttribute("aria-label", w.search); find.title = w.search + " (Ctrl/⌘ K)";
    items().forEach(function (n) { if (collapsed) n.title = label(n); else n.removeAttribute("title"); });
  };
  toggle.addEventListener("click", function () { collapsed = !collapsed; write("kx-rail", collapsed ? "collapsed" : "open"); paint(); });
  // Language changes relabel; the app unhides nav items after sign-in, so titles follow that too.
  new MutationObserver(paint).observe(root, { attributes: true, attributeFilter: ["lang"] });
  new MutationObserver(paint).observe(nav, { subtree: true, attributes: true, attributeFilter: ["hidden"] });

  if (read("kx-density") === "compact") root.setAttribute("data-density", "compact");
  var density = function () {
    var next = root.getAttribute("data-density") === "compact" ? "comfortable" : "compact";
    if (next === "compact") root.setAttribute("data-density", next); else root.removeAttribute("data-density");
    write("kx-density", next);
  };

  var dialog = el("dialog", "kx-palette"), input = el("input"), list = el("ul"), none = el("p");
  list.id = "kx-palette-list"; list.setAttribute("role", "listbox");
  input.type = "text"; input.setAttribute("role", "combobox"); input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", list.id); input.autocomplete = "off";
  dialog.append(input, list, none); document.body.appendChild(dialog);
  var shown = [], active = 0;
  var select = function (i) {
    active = i;
    Array.prototype.forEach.call(list.children, function (li, n) { li.setAttribute("aria-selected", String(n === i)); });
    var li = list.children[i];
    if (li) { input.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); } else input.removeAttribute("aria-activedescendant");
  };
  var run = function (c) { if (!c) return; dialog.close(); c.run(); };
  var render = function () {
    var w = t(), all = items().map(function (n) { return { label: label(n), run: function () { n.click(); } }; });
    all.push({ label: root.getAttribute("data-density") === "compact" ? w.comfortable : w.compact, run: density });
    shown = filter(all, input.value);
    list.replaceChildren.apply(list, shown.map(function (c, i) {
      var li = el("li"); li.id = "kx-cmd-" + i; li.setAttribute("role", "option"); li.textContent = c.label;
      li.addEventListener("click", function () { run(c); }); li.addEventListener("pointermove", function () { select(i); }); return li;
    }));
    list.hidden = !shown.length; none.hidden = !!shown.length; none.textContent = w.none;
    select(0);
  };
  var open = function () {
    if (shell.hidden || dialog.open) return;
    var w = t(); dialog.setAttribute("aria-label", w.search); list.setAttribute("aria-label", w.search); input.setAttribute("aria-label", w.search); input.placeholder = w.type; input.value = "";
    render(); dialog.showModal(); input.focus();
  };
  find.addEventListener("click", open);
  input.addEventListener("input", render);
  input.addEventListener("keydown", function (e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (shown.length) select((active + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length); }
    else if (e.key === "Enter") { e.preventDefault(); run(shown[active]); }
  });
  dialog.addEventListener("click", function (e) { if (e.target === dialog) dialog.close(); });
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); if (dialog.open) dialog.close(); else open(); }
  });
  paint();
})();
