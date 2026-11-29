import { measure, missing, range, sum, type Measure, type Range } from "./model.ts";

const ENERGY: Record<string, number> = { Wh: 0.001, kWh: 1, MWh: 1000 };
const POWER: Record<string, number> = { W: 1, kW: 1000 };
export function normalize(value: unknown, unit: string, kind: "energy" | "power"): Measure {
  const factor = (kind === "energy" ? ENERGY : POWER)[unit];
  if (factor === undefined) return missing("unsupported_unit");
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return missing("invalid_state");
  const number = Number(value);
  return Number.isFinite(number) ? measure(number * factor) : missing("invalid_state");
}
export interface CounterSample { at: number; value: unknown; unit: string; issues?: string[] }
export interface QualityInterval extends Range { status: string }
export interface StatisticRow extends Range { change: number | null; state?: number | null }
export function qualityIssues(interval: Range, quality: QualityInterval[], observedFrom?: number): string[] {
  range(interval);
  const relevant = quality.filter(q => q.start < interval.end && q.end > interval.start).sort((a, b) => a.start - b.start);
  const issues: string[] = [];
  let cursor = interval.start;
  for (const q of relevant) {
    if (q.start > cursor) issues.push("historically_unobserved");
    if (q.status !== "available") issues.push(q.status);
    cursor = Math.max(cursor, q.end);
  }
  if (cursor < interval.end || observedFrom === undefined || observedFrom > interval.start) issues.push("historically_unobserved");
  return [...new Set(issues)];
}
export function counterEnergy(samples: CounterSample[], interval: Range, maxGapMs: number, quality: QualityInterval[] = [], quantum: number | null = null, observedFrom?: number): Measure {
  range(interval);
  if (!Number.isFinite(maxGapMs) || maxGapMs <= 0) throw new Error("Invalid maximum sampling gap");
  if (quantum !== null && (!Number.isFinite(quantum) || quantum < 0)) throw new Error("Invalid counter quantum");
  const parts: Measure[] = [];
  let cursor = interval.start;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!, b = samples[i]!;
    if (!Number.isFinite(a.at) || !Number.isFinite(b.at) || b.at <= a.at) throw new Error("Unordered counter samples");
    const start = Math.max(a.at, interval.start), end = Math.min(b.at, interval.end);
    if (end <= start) continue;
    if (start !== cursor) return missing("missing_counter_boundary");
    if (a.unit !== b.unit) return missing("unit_change");
    const left = normalize(a.value, a.unit, "energy"), right = normalize(b.value, b.unit, "energy");
    if (left.value === null || right.value === null) return missing("unavailable_counter");
    const delta = right.value - left.value;
    if (delta < 0) return missing("counter_reset_or_decrease");
    const issues: string[] = [...(a.issues ?? []), ...(b.issues ?? [])];
    if (b.at - a.at > maxGapMs) issues.push("sampling_gap");
    const fraction = (end - start) / (b.at - a.at);
    if (fraction < 1) issues.push("estimated_boundary");
    // Interpolation is explicitly estimated; the full bracketing growth bounds its error.
    parts.push(measure(delta * fraction, issues, quantum === null ? null : quantum + (fraction < 1 ? delta : 0)));
    cursor = end;
  }
  if (cursor !== interval.end) return missing("missing_counter_boundary");
  const result = sum(parts);
  result.issues.push(...qualityIssues(interval, quality, observedFrom));
  if (result.issues.some(i => ["unknown", "unavailable", "invalid", "observer_gap"].includes(i))) result.value = null;
  return result;
}
export function statisticsEnergy(rows: StatisticRow[], interval: Range, quality: string[] = ["historically_unobserved"]): Measure {
  range(interval);
  const relevant = rows.filter(r => r.end > interval.start && r.start < interval.end).sort((a, b) => a.start - b.start);
  let cursor = interval.start;
  const parts: Measure[] = [];
  for (const row of relevant) {
    range(row);
    if (row.start !== cursor || row.end > interval.end) return missing("partial_or_missing_statistics");
    if (row.change === null || !Number.isFinite(row.change)) return missing("invalid_statistics");
    if (row.change < 0) return missing("negative_statistics_change");
    parts.push(measure(row.change, quality));
    cursor = row.end;
  }
  if (cursor !== interval.end) return missing("partial_or_missing_statistics");
  return sum(parts);
}

