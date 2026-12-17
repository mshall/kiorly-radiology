// Loads a premium family if the deployed site has it, else resolves null so the caller keeps its page as it is. No vendor code in this file.
let manifest;
export async function loadPremium(family, base = new URL("premium/", document.baseURI).href) {
  manifest ??= fetch(`${base}manifest.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const m = await manifest;
  const f = m?.families?.[family];
  if (!f) return null;
  try {
    const mod = await import(/* @vite-ignore */ `${base}${m.version}/${f.js}`);
    if (f.css && !document.querySelector(`link[data-premium="${family}"]`)) {
      const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${base}${m.version}/${f.css}` });
      link.dataset.premium = family;
      document.head.append(link);
    }
    return mod;
  } catch {
    return null;
  }
}
