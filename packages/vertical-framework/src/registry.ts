import type { VerticalManifest } from "./manifest.ts";
import { validateManifest } from "./validate.ts";
import type { Issue } from "./validate.ts";
import { satisfies } from "./semver.ts";

export class ManifestInvalidError extends Error {
  readonly issues: Issue[];
  constructor(id: string, issues: Issue[]) { super(`manifest ${id} invalid: ${issues.map((i) => i.code).join(", ")}`); this.name = "ManifestInvalidError"; this.issues = issues; }
}
export class RegistryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "RegistryError"; this.code = code; }
}

/** Controlled vertical registry. Registration is explicit and validated; there is no runtime discovery of arbitrary modules. */
export class VerticalRegistry {
  private readonly items = new Map<string, VerticalManifest>();

  register(m: VerticalManifest): void {
    const issues = validateManifest(m);
    if (issues.length) throw new ManifestInvalidError(m?.id ?? "?", issues);
    const prev = this.items.get(m.id);
    if (prev) throw new RegistryError("DUPLICATE_VERTICAL", `vertical ${m.id} is already registered at ${prev.version}`);
    this.items.set(m.id, structuredClone(m));
  }

  get(id: string): VerticalManifest | undefined { return this.items.get(id); }
  list(): VerticalManifest[] { return [...this.items.values()]; }

  /** Verifies every dependency exists in range; returns registration order (dependencies first). Detects cycles. */
  resolveOrder(): string[] {
    for (const m of this.items.values()) for (const d of m.dependsOn) {
      const t = this.items.get(d.vertical);
      if (!t) throw new RegistryError("MISSING_DEPENDENCY", `${m.id} needs ${d.vertical}, which is not registered`);
      if (satisfies(t.version, d.range) !== true) throw new RegistryError("DEPENDENCY_VERSION", `${m.id} needs ${d.vertical} ${d.range}, found ${t.version}`);
    }
    const order: string[] = []; const state = new Map<string, 1 | 2>();
    const visit = (id: string, trail: string[]) => {
      if (state.get(id) === 2) return;
      if (state.get(id) === 1) throw new RegistryError("DEPENDENCY_CYCLE", `cycle: ${[...trail, id].join(" -> ")}`);
      state.set(id, 1);
      for (const d of (this.items.get(id) as VerticalManifest).dependsOn) visit(d.vertical, [...trail, id]);
      state.set(id, 2); order.push(id);
    };
    for (const id of [...this.items.keys()].sort()) visit(id, []);
    return order;
  }

  /** Cross-vertical namespace checks that a single manifest cannot see. */
  crossCheck(): Issue[] {
    const out: Issue[] = [];
    const seen = new Map<string, string>();
    for (const m of this.items.values()) {
      for (const e of m.events) {
        const owner = seen.get(e.name);
        if (owner && owner !== m.id) out.push({ path: `${m.id}.events`, code: "EVENT_COLLISION", message: `event ${e.name} is also declared by ${owner}` });
        else seen.set(e.name, m.id);
      }
    }
    return out;
  }
}
