import { aggregate, balance, batteryDirections, combineResults, largest, missing, range, splitSigned, sum, type Balance, type Measure, type Range, type Sources } from "./model.ts";
import { counterEnergy, normalize, type CounterSample, type StatisticRow } from "./energy.ts";
import { consumerInputs, liveReading, NativeData, reading, statisticIds, type Snapshot, type SourceConfig } from "./ha.ts";
import { instant, local, rollingHour } from "./periods.ts";

type Reader = (id: string, target: Range, registryId?: string) => Measure;
interface SourcePart extends Range { sources: SourceConfig; refs: Record<string, string> }
interface Bin { range: Range; result: Balance }
export interface HistoricalResult {
  requested: Range; bins: Bin[]; totals: Balance; knownSubtotal: Balance | null; complete: boolean; missing: Range[];
}
export interface HAState { state: unknown; attributes: { unit_of_measurement?: string; device_class?: string; options?: string[] }; last_reported?: string }

export function sourceParts(snapshot: Snapshot, target: Range): SourcePart[] {
  range(target);
  const history = snapshot.sourceHistory ?? [{ start: target.start, end: target.end, sources: snapshot.sources, refs: snapshot.sourceRegistryIds ?? {} }];
  const parts = history.filter(v => v.start < target.end && (v.end === null || v.end > target.start)).map(v => ({
    start: Math.max(v.start, target.start), end: Math.min(v.end ?? target.end, target.end), sources: v.sources, refs: v.refs,
  })).sort((a, b) => a.start - b.start);
  let cursor = target.start;
  for (const part of parts) { if (part.start !== cursor) throw new Error("Source binding overlap or gap"); cursor = part.end; }
  if (cursor !== target.end) throw new Error("Source binding coverage missing");
  return parts;
}
export function snapshotIds(snapshot: Snapshot, target: Range): string[] {
  return [...new Set(sourceParts(snapshot, target).flatMap(p => statisticIds(p.sources, snapshot.consumers, target)))].sort();
}
function evaluate(snapshot: Snapshot, target: Range, read: Reader): Balance {
  const parts = sourceParts(snapshot, target);
  const bins = parts.map(part => {
    const s = part.sources;
    const source = (id: string) => read(id, part, part.refs[id] ?? snapshot.sourceRegistryIds?.[id]);
    return { range: { start: part.start, end: part.end }, result: balance({
      gridImport: source(s.gridImportEnergy), gridExport: source(s.gridExportEnergy), solar: source(s.solarEnergy),
      batteryCharge: sum(s.batteries.map(b => source(b.chargeEnergy))),
      batteryDischarge: sum(s.batteries.map(b => source(b.dischargeEnergy))),
    }, consumerInputs(snapshot, part, {}, read)) };
  });
  return bins.length === 1 ? bins[0]!.result : aggregate(bins, target);
}
export function historical(snapshot: Snapshot, target: Range, bins: Range[], rows: Record<string, StatisticRow[]>): HistoricalResult {
  range(target);
  const read: Reader = (id, interval, registryId) => reading(id, interval, rows, snapshot, registryId);
  const evaluated = bins.map(interval => ({ range: interval, result: evaluate(snapshot, interval, read) }));
  const totals = aggregate(evaluated, target);
  const known = evaluated.filter(b => b.result.household.value !== null);
  // Disconnected valid buckets form a subtotal, never an unqualified period total.
  const knownSubtotal = known.length ? combineResults(known.map(b => b.result)) : null;
  if (knownSubtotal && known.length !== evaluated.length) knownSubtotal.issues.push("partial_coverage");
  return { requested: target, bins: evaluated, totals, knownSubtotal,
    complete: evaluated.every(b => b.result.household.value !== null && b.result.unallocated.value !== null &&
      b.result.allocations.every(a => a.energy.value !== null) && b.result.issues.length === 0),
    missing: evaluated.filter(b => b.result.household.value === null).map(b => b.range) };
}
export function intervals(target: Range, resolution: "5minute" | "15minute" | "hour" | "day" | "month", zone: string): Range[] {
  range(target);
  const result: Range[] = [];
  let cursor = target.start;
  while (cursor < target.end) {
    let end: number;
    if (resolution === "day" || resolution === "month") {
      const p = local(cursor, zone);
      const d = resolution === "day" ? new Date(Date.UTC(p.year, p.month - 1, p.day + 1)) : new Date(Date.UTC(p.year, p.month, 1));
      end = instant({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: 0, minute: 0, second: 0 }, zone);
    } else {
      const size = resolution === "5minute" ? 300_000 : resolution === "15minute" ? 900_000 : 3_600_000;
      end = (Math.floor(cursor / size) + 1) * size;
    }
    if (end <= cursor || result.length >= 100_000) throw new Error("Invalid or excessive interval grid");
    result.push({ start: cursor, end: Math.min(end, target.end) });
    cursor = end;
  }
  return result;
}
export async function loadHistorical(data: NativeData, snapshot: Snapshot, target: Range, resolution: "5minute" | "15minute" | "hour" | "day" | "month", zone: string): Promise<HistoricalResult> {
  const rows = await data.statistics(snapshotIds(snapshot, target), target, resolution === "15minute" ? "5minute" : resolution, zone);
  return historical(snapshot, target, intervals(target, resolution, zone), rows);
}
export async function loadLatestRolling(data: NativeData, snapshot: Snapshot, at: number, zone: string, maxLagMs = 600_000) {
  if (!Number.isFinite(at) || !Number.isFinite(maxLagMs) || maxLagMs < 0 || maxLagMs > 3_600_000) throw new Error("Invalid rolling freshness limit");
  const step = 300_000, closedEnd = Math.floor(at / step) * step;
  const search = { start: Math.floor((closedEnd - 3_600_000 - maxLagMs) / step) * step, end: closedEnd };
  const rows = await data.statistics(snapshotIds(snapshot, search), search, "5minute", zone);
  let end = closedEnd, reason: string | null = null;
  // Only meters active at the endpoint determine its age. Retired sources remain in the interval balance.
  while (true) {
    const ids = snapshotIds(snapshot, { start: end - 0.001, end });
    const ends = ids.map(id => Math.max(-Infinity, ...(rows[id] ?? []).filter(r => r.end <= end && r.end % step === 0).map(r => r.end)));
    const common = Math.min(...ends);
    if (!Number.isFinite(common)) { reason = "missing_rolling_statistics"; break; }
    if (at - common > maxLagMs) { reason = "stale_rolling_statistics"; break; }
    if (common === end) break;
    end = common;
  }
  const target = rollingHour(end);
  // Never search backwards past a hole or unavailable interval to manufacture a winner.
  const history = reason ? null : historical(snapshot, target, intervals(target, "5minute", zone), rows);
  const result = history ? history.totals : evaluate(snapshot, target, () => missing(reason!));
  return { requestedAt: at, range: target, dataThrough: reason ? null : end,
    lagMs: reason ? null : at - end, resolution: "5minute" as const, result,
    largest: largest(result), history, reason, endpointPolicy: "completed_statistics" as const };
}
function positive(reading: Measure): Measure {
  return reading.value !== null && reading.value < 0 ? missing("negative_consumer_or_source") : reading;
}
export function liveSources(snapshot: Snapshot, states: Record<string, HAState | undefined>, at: number): Sources {
  const source = sourceParts(snapshot, { start: at - 0.001, end: at })[0]!.sources;
  const grid = splitSigned(liveReading(states[source.gridPower]));
  const batteries = batteryDirections(source.batteries.map(b => liveReading(states[b.power])));
  return { gridImport: grid.positive, gridExport: grid.negative, solar: positive(liveReading(states[source.solarPower])),
    batteryCharge: batteries.charge, batteryDischarge: batteries.discharge };
}
export function live(snapshot: Snapshot, states: Record<string, HAState | undefined>, at: number): Balance {
  const consumers = snapshot.consumers.flatMap(c => {
    const binding = c.bindings.find(b => b.start <= at && (b.end === null || b.end > at));
    if (!binding) return [];
    return [{ id: c.id, parentId: binding.parentId ?? null,
      energy: binding.powerEntity ? positive(liveReading(states[binding.powerEntity])) : missing("missing_power_sensor") }];
  });
  const resolved = consumers.map(c => ({ ...c, parentId: consumers.some(p => p.id === c.parentId) ? c.parentId : null }));
  return balance(liveSources(snapshot, states, at), resolved);
}
export async function loadRolling(data: NativeData, snapshot: Snapshot, states: Record<string, HAState | undefined>, at: number, zone: string,
  options: { endpointPolicy?: "strict" | "estimate"; maxGapMs?: number; quantum?: Record<string, number> } = {}) {
  const target = rollingHour(at), step = 300_000;
  const center = { start: Math.ceil(target.start / step) * step, end: Math.floor(target.end / step) * step };
  const ids = snapshotIds(snapshot, target);
  const [rows, left, right] = await Promise.all([
    data.statistics(ids, center, "5minute", zone),
    data.counters(ids, { start: target.start - step, end: center.start + step }),
    data.counters(ids, { start: center.end - step, end: target.end }),
  ]);
  if (options.endpointPolicy === "estimate") {
    for (const id of ids) {
      const state = states[id];
      const last = right[id]?.at(-1);
      if (state && normalize(state.state, state.attributes.unit_of_measurement ?? "", "energy").value !== null && (!last || last.at < at)) {
        right[id] = [...(right[id] ?? []), { at, value: state.state, unit: state.attributes.unit_of_measurement!,
          issues: ["held_ha_state_endpoint", "freshness_unverified"] }];
      }
    }
  }
  const rawRead = (samples: Record<string, CounterSample[]>): Reader => (id, interval, registryId) => {
    const key = registryId ?? snapshot.sourceRegistryIds?.[id] ?? id;
    return counterEnergy(samples[id] ?? [], interval, options.maxGapMs ?? step,
      snapshot.quality[key]?.intervals ?? [], options.quantum?.[id] ?? null, snapshot.observedFrom);
  };
  const parts: Bin[] = [];
  if (target.start < center.start) parts.push({ range: { start: target.start, end: center.start }, result:
    evaluate(snapshot, { start: target.start, end: center.start }, rawRead(left)) });
  for (const interval of intervals(center, "5minute", zone)) {
    parts.push({ range: interval, result: evaluate(snapshot, interval, (id, span, ref) => reading(id, span, rows, snapshot, ref)) });
  }
  if (center.end < target.end) parts.push({ range: { start: center.end, end: target.end }, result:
    evaluate(snapshot, { start: center.end, end: target.end }, rawRead(right)) });
  const result = aggregate(parts, target);
  return { range: target, result, largest: largest(result), endpointPolicy: options.endpointPolicy ?? "strict" };
}

