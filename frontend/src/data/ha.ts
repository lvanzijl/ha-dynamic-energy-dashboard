import { measure, missing, range, type Measure, type Range } from "./model.ts";
import { normalize, statisticsEnergy, qualityIssues, type StatisticRow, type QualityInterval, type CounterSample } from "./energy.ts";

export interface Connection { callWS<T>(message: Record<string, unknown>): Promise<T> }
export interface Binding {
  start: number; end: number | null; baselineAt: number;
  energyEntity: string; energyRegistryId: string;
  powerEntity?: string | null; powerRegistryId?: string | null; parentId?: string | null;
}
export interface Consumer { id: string; name: string; color: string; icon: string; bindings: Binding[]; category?: string | null; area?: string | null; enabled?: boolean }
export interface SourceConfig {
  gridImportEnergy: string; gridExportEnergy: string; solarEnergy: string;
  gridPower: string; solarPower: string;
  batteries: { chargeEnergy: string; dischargeEnergy: string; power: string }[];
}
export interface Snapshot {
  revision: number; consumers: Consumer[]; sources: SourceConfig;
  quality: Record<string, { intervals: QualityInterval[] }>;
  observedFrom: number;
  freshness?: string;
  sourceRegistryIds?: Record<string, string>;
  sourceHistory?: { start: number; end: number | null; sources: SourceConfig; refs: Record<string, string> }[];
  vehicleProfiles?: { id: string; consumerId: string; name: string }[];
}
interface Metadata {
  statistic_id: string; has_sum: boolean; unit_class?: string;
  statistics_unit_of_measurement: string;
}
interface NativeRow { start: number; end: number; change?: number | null; state?: number | null }
const entity = (id: unknown): id is string => typeof id === "string" && /^sensor\.[a-z0-9_]+$/.test(id);
export function statisticIds(config: SourceConfig, consumers: Consumer[], interval: Range): string[] {
  const ids = [config.gridImportEnergy, config.gridExportEnergy, config.solarEnergy,
    ...config.batteries.flatMap(b => [b.chargeEnergy, b.dischargeEnergy]),
    ...consumers.flatMap(c => c.bindings.filter(b => b.start < interval.end && (b.end === null || b.end > interval.start)).map(b => b.energyEntity))];
  if (!ids.every(entity)) throw new Error("Invalid source entity");
  return [...new Set(ids)].sort();
}
export function parseRows(input: unknown): StatisticRow[] {
  if (!Array.isArray(input)) throw new Error("Invalid statistics response");
  return input.map((row: NativeRow) => {
    if (typeof row !== "object" || row === null || typeof row.start !== "number" || typeof row.end !== "number") throw new Error("Invalid statistics interval");
    range(row);
    return { start: row.start, end: row.end, change: typeof row.change === "number" && Number.isFinite(row.change) ? row.change : null,
      ...('state' in row ? {state: typeof row.state === 'number' && Number.isFinite(row.state) ? row.state : null} : {}) };
  });
}

export class NativeData {
  private cache = new Map<string, { until: number; value: Promise<Record<string, StatisticRow[]>> }>();
  private connection: Connection;
  private now: () => number;
  constructor(connection: Connection, now: () => number = Date.now) { this.connection = connection; this.now = now; }
  clear(): void { this.cache.clear(); }
  statistics(ids: string[], interval: Range, period: "5minute" | "hour" | "day" | "month", zone: string, includeState = false): Promise<Record<string, StatisticRow[]>> {
    range(interval);
    ids = [...new Set(ids)].sort();
    if (!ids.length || !ids.every(entity)) throw new Error("Invalid statistic selection");
    const minimumDuration = { "5minute": 300_000, hour: 3_600_000, day: 82_800_000, month: 2_419_200_000 }[period];
    if (ids.length > 250 || Math.ceil((interval.end - interval.start) / minimumDuration) * ids.length > 50_000) {
      throw new Error("Statistics request too large; select coarser aggregation");
    }
    const key = JSON.stringify([ids, interval, period, zone, includeState]);
    const cached = this.cache.get(key);
    if (cached && cached.until > this.now()) return cached.value;
    if (cached) this.cache.delete(key);
    const value = this.fetch(ids, interval, period, includeState);
    const entry = { until: this.now() + (interval.end > this.now() - 3_600_000 ? 60_000 : 900_000), value };
    this.cache.set(key, entry);
    while (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value!);
    value.catch(() => { if (this.cache.get(key) === entry) this.cache.delete(key); });
    return value;
  }
  private async fetch(ids: string[], interval: Range, period: string, includeState: boolean): Promise<Record<string, StatisticRow[]>> {
    const [metadata, rows] = await Promise.all([
      this.connection.callWS<Metadata[]>({ type: "recorder/get_statistics_metadata", statistic_ids: ids }),
      this.connection.callWS<Record<string, NativeRow[]>>({ type: "recorder/statistics_during_period",
        statistic_ids: ids, start_time: new Date(interval.start).toISOString(), end_time: new Date(interval.end).toISOString(),
        period, units: { energy: "kWh" }, types: includeState ? ["change", "state"] : ["change"] }),
    ]);
    if (!Array.isArray(metadata) || typeof rows !== "object" || rows === null) throw new Error("Invalid Recorder response");
    return Object.fromEntries(ids.map(id => {
      const meta = metadata.find(m => m.statistic_id === id);
      if (!meta?.has_sum || !["Wh", "kWh", "MWh"].includes(meta.statistics_unit_of_measurement) ||
        (meta.unit_class !== undefined && meta.unit_class !== "energy")) return [id, []];
      // The explicit native units request makes these interval changes kWh.
      return [id, parseRows(rows[id] ?? [])];
    }));
  }
  async counters(ids: string[], interval: Range): Promise<Record<string, CounterSample[]>> {
    range(interval);
    if (interval.end - interval.start > 7_200_000 || !ids.length || !ids.every(entity)) throw new Error("Counter history must be narrowly bounded");
    const history = await this.connection.callWS<Record<string, unknown[]>>({ type: "history/history_during_period",
      entity_ids: [...new Set(ids)], start_time: new Date(interval.start).toISOString(), end_time: new Date(interval.end).toISOString(),
      include_start_time_state: true, significant_changes_only: false, minimal_response: false, no_attributes: false });
    return Object.fromEntries(ids.map(id => [id, parseHistory(history[id] ?? [], interval.start)]));
  }
}
export function parseHistory(rows: unknown[], queryStart: number): CounterSample[] {
  return rows.map(raw => {
    if (typeof raw !== "object" || raw === null) throw new Error("Invalid history row");
    const row = raw as Record<string, unknown>;
    const compressed = "s" in row;
    const stamp = compressed ? row.lu ?? row.lc : row.last_updated ?? row.last_changed;
    const at = compressed && typeof stamp === "number" ? stamp * 1000 : typeof stamp === "string" ? Date.parse(stamp) : NaN;
    const attributes = (compressed ? row.a : row.attributes) as Record<string, unknown> | undefined;
    const unit = attributes?.unit_of_measurement;
    if (!Number.isFinite(at) || typeof unit !== "string") throw new Error("Incomplete history metadata");
    return { at, value: compressed ? row.s : row.state, unit,
      issues: at === queryStart ? ["synthetic_start_snapshot"] : [] };
  }).sort((a, b) => a.at - b.at);
}
export function reading(id: string, interval: Range, rows: Record<string, StatisticRow[]>, snapshot: Snapshot, registryId?: string): Measure {
  const quality = qualityIssues(interval, snapshot.quality[registryId ?? snapshot.sourceRegistryIds?.[id] ?? id]?.intervals ?? [], snapshot.observedFrom);
  if (snapshot.freshness === "not_independently_verified") quality.push("freshness_unverified");
  if (quality.some(q => ["unknown", "unavailable", "invalid", "observer_gap"].includes(q))) return measure(null, quality);
  return statisticsEnergy(rows[id] ?? [], interval, quality);
}
export function consumerInputs(snapshot: Snapshot, interval: Range, rows: Record<string, StatisticRow[]>, read = (id: string, target: Range, registryId?: string) => reading(id, target, rows, snapshot, registryId)): { id: string; parentId: string | null; energy: Measure }[] {
  const active = snapshot.consumers.flatMap(c => {
    const bindings = c.bindings.filter(b => b.start < interval.end && (b.end === null || b.end > interval.start));
    if (!bindings.length) return [];
    const b = bindings[0]!;
    const whole = bindings.length === 1 && b.start <= interval.start && (b.end === null || b.end >= interval.end) && b.baselineAt <= interval.start;
    return [{ id: c.id, parentId: b.parentId ?? null, energy: whole
      ? read(b.energyEntity, interval, b.energyRegistryId) : missing("partial_measurement_binding") }];
  });
  // A still-measured child becomes a root while its inclusive parent is not measured.
  return active.map(c => ({ ...c, parentId: active.some(parent => parent.id === c.parentId) ? c.parentId : null }));
}
export function liveReading(state: { state: unknown; attributes: { unit_of_measurement?: string }; last_reported?: string } | undefined): Measure {
  if (!state) return missing("missing_state");
  const result = normalize(state.state, state.attributes.unit_of_measurement ?? "", "power");
  result.issues.push("freshness_unverified");
  return result;
}

