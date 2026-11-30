import { DomainError } from "./errors.ts";

/**
 * KVF 1.2: generic, side-effect free state machine (lifted from the Radiology engine pattern, ADR-072, so a second vertical does
 * not copy it). One machine per concern, never one status enum. Radiology keeps its own copy until a separately approved refactor.
 */
export interface MachineDef<S extends string, E extends string> {
  name: string;
  initial: S;
  terminal: readonly S[];
  transitions: { readonly [K in S]?: { readonly [V in E]?: S } };
}
export interface HistoryEntry<S extends string> { from: S; to: S; event: string; actor: string; at: string; key: string; note?: string }
export interface Tracked<S extends string> {
  id: string;
  machine: string;
  state: S;
  /** Optimistic-concurrency version; incremented on every applied transition. */
  version: number;
  appliedKeys: readonly string[];
  history: readonly HistoryEntry<S>[];
}
export interface ApplyOptions { key: string; actor: string; at: string; expectedVersion?: number; note?: string }
export interface ApplyResult<S extends string> { entity: Tracked<S>; replayed: boolean }

export function newTracked<S extends string, E extends string>(def: MachineDef<S, E>, id: string): Tracked<S> {
  return { id, machine: def.name, state: def.initial, version: 0, appliedKeys: [], history: [] };
}

export function allowedEvents<S extends string, E extends string>(def: MachineDef<S, E>, state: S): E[] {
  return Object.keys(def.transitions[state] ?? {}) as E[];
}

/** Same idempotency key twice returns the entity unchanged (replayed). Stale expectedVersion is a conflict. Invalid events throw. */
export function applyEvent<S extends string, E extends string>(def: MachineDef<S, E>, e: Tracked<S>, event: E, o: ApplyOptions): ApplyResult<S> {
  if (e.machine !== def.name) throw new DomainError("WRONG_MACHINE", `entity belongs to ${e.machine}, not ${def.name}`);
  if (!o.key) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "every transition needs an idempotency key");
  if (e.appliedKeys.includes(o.key)) return { entity: e, replayed: true };
  if (o.expectedVersion !== undefined && o.expectedVersion !== e.version) throw new DomainError("VERSION_CONFLICT", `expected version ${o.expectedVersion}, entity is at ${e.version}`);
  if (def.terminal.includes(e.state)) throw new DomainError("TERMINAL_STATE", `${def.name}: ${e.state} is terminal`);
  const to = (def.transitions[e.state] as Record<string, S> | undefined)?.[event];
  if (!to) throw new DomainError("INVALID_TRANSITION", `${def.name}: ${event} not allowed from ${e.state}`);
  const h: HistoryEntry<S> = { from: e.state, to, event, actor: o.actor, at: o.at, key: o.key, ...(o.note ? { note: o.note } : {}) };
  return { replayed: false, entity: { ...e, state: to, version: e.version + 1, appliedKeys: [...e.appliedKeys, o.key], history: [...e.history, h] } };
}

/** Structural check of a machine definition: every target is a declared state, terminals have no outgoing events, all states reachable. */
export function checkMachine<S extends string, E extends string>(def: MachineDef<S, E>, states: readonly S[]): string[] {
  const out: string[] = []; const known = new Set<string>(states);
  if (!known.has(def.initial)) out.push(`initial ${def.initial} undeclared`);
  for (const [from, evs] of Object.entries(def.transitions) as [S, Record<string, S>][]) {
    if (!known.has(from)) out.push(`state ${from} undeclared`);
    if (def.terminal.includes(from) && Object.keys(evs ?? {}).length) out.push(`terminal ${from} has outgoing events`);
    for (const to of Object.values(evs ?? {})) if (!known.has(to)) out.push(`${from} -> ${to} undeclared`);
  }
  const seen = new Set<string>([def.initial]); const queue: string[] = [def.initial];
  while (queue.length) { const s = queue.shift() as S; for (const to of Object.values((def.transitions[s as S] ?? {}) as Record<string, S>)) if (!seen.has(to)) { seen.add(to); queue.push(to); } }
  for (const s of states) if (!seen.has(s)) out.push(`state ${s} unreachable`);
  return out;
}
