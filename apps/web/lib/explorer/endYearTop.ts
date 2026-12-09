/**
 * The end year's largest items, largest first, at most `count`; ties read in label order. An item without an end-year
 * value is never named, nor, unless `include` says otherwise, one whose value is zero.
 */
export function endYearTop<T extends { id: string }>(items: readonly T[], valueAt: (id: string) => number | null, count: number, label: (item: T) => string, locale: string,
  include: (value: number) => boolean = value => value > 0): T[] {
  return items.filter(item => { const value = valueAt(item.id); return value !== null && include(value); })
    .sort((a, b) => valueAt(b.id)! - valueAt(a.id)! || label(a).localeCompare(label(b), locale)).slice(0, count);
}

/** The total less the named values that exist; nothing when the total is missing. */
export function remainderValue(total: number | null, named: readonly (number | null)[]): number | null {
  return total === null ? null : total - named.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}
