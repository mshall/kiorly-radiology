// Kiorly/Kiorex card kit, framework-free helpers (Radiology, Dental, static pages). Styles: cards.css. No dependencies, no inline script needed.
export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const plain = (n) => new Intl.NumberFormat("en-US").format(n);

/** Counts `el` from `from` to `to`. Reduced motion, no rAF, hidden tab or equal values: the final text at once. Returns a cancel function. */
export function countUp(el, to, { from = 0, format = plain, duration = 1300 } = {}) {
  const done = () => { el.textContent = format(to); };
  if (reducedMotion() || typeof requestAnimationFrame !== "function" || (typeof document !== "undefined" && document.hidden) || from === to) { done(); return () => {}; }
  const decimals = (String(to).split(".")[1] || "").length;
  let id = 0, start;
  const step = (now) => {
    start ??= now;
    const p = Math.min(1, (now - start) / duration);
    if (p === 1) return done();
    el.textContent = format(Number((from + (to - from) * easeOutCubic(p)).toFixed(decimals)));
    id = requestAnimationFrame(step);
  };
  el.textContent = format(from);
  id = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(id); done(); };
}

/** Marks cards for the one-time entrance (stagger by order) and starts count-ups. Safe to call again after a re-render: seen cards are skipped.
 *  Markup: <span data-kc-count="1234">1,234</span> (the final text; it stays as written when its digits are not Western). Cards with .kc-static are never touched. */
export function enhanceCards(root = document) {
  let i = 0;
  for (const card of root.querySelectorAll(".kc-card:not([data-kc-seen])")) {
    card.setAttribute("data-kc-seen", "");
    const still = card.classList.contains("kc-static");
    if (!still) { card.style.setProperty("--kc-i", String(Math.min(i++, 8))); card.classList.add("kc-enter"); }
    for (const group of card.querySelectorAll(".kc-list, .kc-bars")) [...group.children].forEach((c, j) => c.style.setProperty("--kc-j", String(Math.min(j, 8))));
    card.querySelectorAll(".kc-track").forEach((c, j) => c.style.setProperty("--kc-j", String(Math.min(j, 8))));
    for (const n of card.querySelectorAll("[data-kc-count]")) {
      const to = Number(n.getAttribute("data-kc-count"));
      if (!Number.isFinite(to)) continue;
      const final = n.textContent.trim();
      const format = (v) => (v === to && final ? final : plain(v));
      if (still || n.closest(".kc-static") || (final && !/^[0-9][0-9,.]*$/.test(final))) n.textContent = format(to); else countUp(n, to, { format });
    }
  }
}
