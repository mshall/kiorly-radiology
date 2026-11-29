import { DomainError } from "./errors.ts";

/** Generic, side-effect free state machine. Each radiology concern (referral, booking, exam, report, payment) is its OWN machine: no single status enum. */
export interface MachineDef<S extends string, E extends string> {
  name: string;
  initial: S;
  terminal: readonly S[];
  transitions: { readonly [K in S]?: { readonly [V in E]?: S } };
}
export interface HistoryEntry<S extends string> { from: S; to: S; event: string; actor: string; at: string; key: string }
export interface Tracked<S extends string> {
  id: string;
  machine: string;
  state: S;
  /** Optimistic-concurrency version; incremented on every applied transition. */
  version: number;
  appliedKeys: readonly string[];
  history: readonly HistoryEntry<S>[];
}
export interface ApplyOptions { key: string; actor: string; at: string; expectedVersion?: number }
export interface ApplyResult<S extends string> { entity: Tracked<S>; replayed: boolean }

export function newTracked<S extends string, E extends string>(def: MachineDef<S, E>, id: string): Tracked<S> {
  return { id, machine: def.name, state: def.initial, version: 0, appliedKeys: [], history: [] };
}

export function allowedEvents<S extends string, E extends string>(def: MachineDef<S, E>, state: S): E[] {
  return Object.keys(def.transitions[state] ?? {}) as E[];
}

/**
 * Applies an event. Same idempotency key twice returns the existing entity unchanged (replayed=true), even if the event
 * would now be invalid. A stale expectedVersion is a concurrency conflict. An event not allowed from the state throws.
 */
export function applyEvent<S extends string, E extends string>(def: MachineDef<S, E>, e: Tracked<S>, event: E, o: ApplyOptions): ApplyResult<S> {
  if (e.machine !== def.name) throw new DomainError("WRONG_MACHINE", `entity belongs to ${e.machine}, not ${def.name}`);
  if (!o.key) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "every transition needs an idempotency key");
  if (e.appliedKeys.includes(o.key)) return { entity: e, replayed: true };
  if (o.expectedVersion !== undefined && o.expectedVersion !== e.version) throw new DomainError("VERSION_CONFLICT", `expected version ${o.expectedVersion}, entity is at ${e.version}`);
  if (def.terminal.includes(e.state)) throw new DomainError("TERMINAL_STATE", `${def.name}: ${e.state} is terminal`);
  const to = (def.transitions[e.state] as Record<string, S> | undefined)?.[event];
  if (!to) throw new DomainError("INVALID_TRANSITION", `${def.name}: ${event} not allowed from ${e.state}`);
  return {
    replayed: false,
    entity: {
      ...e, state: to, version: e.version + 1, appliedKeys: [...e.appliedKeys, o.key],
      history: [...e.history, { from: e.state, to, event, actor: o.actor, at: o.at, key: o.key }],
    },
  };
}
