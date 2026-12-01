import { t } from "./i18n.js";

export const session = { get token() { try { return sessionStorage.getItem("kd_token"); } catch { return null; } }, set(tok) { try { tok ? sessionStorage.setItem("kd_token", tok) : sessionStorage.removeItem("kd_token"); } catch { /* storage blocked: stay signed in for this page only */ memory.t = tok; } }, get memory() { return memory.t; } };
const memory = { t: null };
export const tokenNow = () => session.token ?? memory.t;
export function claims() { try { return JSON.parse(atob(tokenNow().split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))); } catch { return null; } }

export class ApiError extends Error {
  constructor(status, body) { super(body?.message ?? body?.error ?? `HTTP ${status}`); this.status = status; this.code = body?.code ?? body?.error ?? "ERROR"; this.body = body ?? {}; }
  get friendly() { const k = `err.${this.code}`; const m = t(k); return m === k ? (this.body.message ?? this.message) : m.replace("{key}", this.body.key ?? ""); }
}
const bus = new EventTarget(); export const onAuthLost = (f) => bus.addEventListener("401", f);

/** Every write carries an Idempotency-Key. A retry of the same call (network drop) reuses the key, so it can never double-apply. */
export async function api(method, path, body, { key, raw } = {}) {
  const headers = { accept: "application/json" }; const tok = tokenNow(); if (tok) headers.authorization = `Bearer ${tok}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  let res;
  for (let attempt = 0; ; attempt++) {
    try { res = await fetch(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); break; }
    catch { if (attempt >= 1) throw new ApiError(0, { code: "NETWORK", message: t("err.NETWORK") }); await new Promise((r) => setTimeout(r, 400)); }
  }
  if (raw) { if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({}))); return res; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) bus.dispatchEvent(new Event("401"));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
export const get = (p) => api("GET", p);
export const post = (p, b = {}, o) => api("POST", p, b, o);
export const put = (p, b = {}, o) => api("PUT", p, b, o);
export const qs = (o) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") u.set(k, v); const s = u.toString(); return s ? `?${s}` : ""; };
