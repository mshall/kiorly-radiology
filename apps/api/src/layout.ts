/**
 * A person's saved arrangement of a command center: order and hidden items only. It never changes what is counted or who may see it.
 * Retired items in a saved layout are ignored, new items appear after the saved ones, and mandatory items cannot be hidden.
 */
export interface Layout { version: 1; order: string[]; hidden: string[] }
export const DEFAULT_LAYOUT: Layout = { version: 1, order: [], hidden: [] };

const ids = (v: unknown, field: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 100 || v.some((x) => typeof x !== "string" || x.length > 80)) throw new RangeError(`${field} must be a list of item ids`);
  return [...new Set(v as string[])];
};

/** Checks what a person asks to save against the items that exist for them. */
export function toLayout(input: { order?: unknown; hidden?: unknown }, known: readonly string[], mandatory: readonly string[]): Layout {
  const order = ids(input.order, "order"), hidden = ids(input.hidden, "hidden");
  const unknown = [...order, ...hidden].find((id) => !known.includes(id));
  if (unknown !== undefined) throw new RangeError(`unknown item: ${unknown}`);
  const safety = hidden.find((id) => mandatory.includes(id));
  if (safety !== undefined) throw new RangeError(`this item cannot be hidden: ${safety}`);
  return { version: 1, order, hidden };
}

/** Applies a stored layout. Anything stored in a shape this version does not know is ignored, so the default shows. */
export function applyLayout<T extends { id: string }>(items: readonly T[], stored: unknown, mandatory: (item: T) => boolean): Array<T & { hidden: boolean; mandatory: boolean }> {
  const s = stored as Partial<Layout> | null | undefined;
  const ok = !!s && s.version === 1 && Array.isArray(s.order) && Array.isArray(s.hidden);
  const order = ok ? s.order! : [], hidden = ok ? s.hidden! : [];
  const rank = (id: string, i: number) => { const at = order.indexOf(id); return at < 0 ? order.length + i : at; };
  return items.map((item, i) => ({ item, key: rank(item.id, i) })).sort((a, b) => a.key - b.key)
    .map(({ item }) => ({ ...item, mandatory: mandatory(item), hidden: !mandatory(item) && hidden.includes(item.id) }));
}
