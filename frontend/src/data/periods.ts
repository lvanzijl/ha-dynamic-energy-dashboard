import { range, type Range } from "./model.ts";
export type Preset = "today" | "yesterday" | "last7" | "last30" | "month" | "year";
interface Local { year: number; month: number; day: number; hour: number; minute: number; second: number }
const formatters = new Map<string, Intl.DateTimeFormat>();
export function local(at: number, zone: string): Local {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(at).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  return parts as unknown as Local;
}
const utc = (p: Local): number => Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
export function instant(p: Local, zone: string): number {
  let candidate = utc(p);
  for (let i = 0; i < 4; i++) {
    const adjustment = utc(p) - utc(local(candidate, zone));
    if (adjustment === 0) return candidate;
    candidate += adjustment;
  }
  throw new Error("Nonexistent local time");
}
function shift(p: Local, days: number): Local {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { ...p, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
export function period(preset: Preset, now: number, zone: string): Range {
  const current = local(now, zone);
  const today = { ...current, hour: 0, minute: 0, second: 0 };
  let start = today, end = now;
  switch (preset) {
    case "today": break;
    case "yesterday": start = shift(today, -1); end = instant(today, zone); break;
    case "last7": start = shift(today, -6); break;
    case "last30": start = shift(today, -29); break;
    case "month": start = { ...today, day: 1 }; break;
    case "year": start = { ...today, month: 1, day: 1 }; break;
  }
  return range({ start: instant(start, zone), end });
}
export const rollingHour = (now: number): Range => range({ start: now - 3_600_000, end: now });
export function customDays(first: string, lastInclusive: string, zone: string): Range {
  function parse(date: string): Local {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid date");
    const [year, month, day] = date.split("-").map(Number) as [number, number, number];
    const p = { year, month, day, hour: 0, minute: 0, second: 0 };
    const d = new Date(utc(p));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) throw new Error("Invalid date");
    return p;
  }
  return range({ start: instant(parse(first), zone), end: instant(shift(parse(lastInclusive), 1), zone) });
}
export function previous(preset: Preset | "custom", selected: Range, zone: string): Range | null {
  range(selected);
  if (preset === "custom") return { start: selected.start - (selected.end - selected.start), end: selected.start };
  const move = (at: number): number | null => {
    const p = local(at, zone);
    let shifted: Local;
    if (preset === "month" || preset === "year") {
      const d = new Date(Date.UTC(p.year - (preset === "year" ? 1 : 0), p.month - 1 - (preset === "month" ? 1 : 0), 1));
      shifted = { ...p, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
      if (new Date(Date.UTC(shifted.year, shifted.month, 0)).getUTCDate() < shifted.day) return null;
    } else shifted = shift(p, preset === "last7" ? -7 : preset === "last30" ? -30 : -1);
    try {
      const result = instant(shifted, zone);
      // Ambiguous repeated wall-clock times do not have one comparable endpoint.
      if (utc(local(result - 3_600_000, zone)) === utc(shifted) || utc(local(result + 3_600_000, zone)) === utc(shifted)) return null;
      return result;
    } catch { return null; }
  };
  const start = move(selected.start), end = move(selected.end);
  return start === null || end === null || end <= start ? null : { start, end };
}
export class PeriodController<T> {
  revision = 0;
  selected: Range;
  result: T | null = null;
  constructor(initial: Range) { this.selected = range(initial); }
  async select(next: Range, fetch: (range: Range) => Promise<T>): Promise<boolean> {
    this.selected = range(next);
    this.result = null;
    const revision = ++this.revision;
    const result = await fetch(this.selected);
    if (revision !== this.revision) return false;
    this.result = result;
    return true;
  }
}

