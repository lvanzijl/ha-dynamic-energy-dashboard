import { measure, type Measure, type Range } from './model.ts';
import { queryPlan, type DashboardHistory } from './dashboard.ts';
import type { NativeData, Snapshot, Consumer, Connection } from './ha.ts';
import type { StatisticRow } from './energy.ts';

export interface VehicleSession { number: number; start: number; end: number | null; valid: boolean; vehicleId: string | null }
export interface VehicleSessions {
  consumerId: string; energyEntity: string; dataThrough: number; queryStart: number; sessions: VehicleSession[];
}
export interface VehicleBin extends Range { energies: Record<string, number>; unknown: number; total: number | null }
export interface VehicleAttribution {
  consumerId: string; profiles: { id: string; name: string }[]; sessions: VehicleSessions | null;
  totals: Record<string, Measure>; unknown: Measure; total: Measure; bins: VehicleBin[];
  complete: boolean; available: boolean;
}

export function parseVehicleSessions(input: unknown, consumerId: string): VehicleSessions {
  if (!input || typeof input !== 'object') throw new Error('Invalid vehicle session response');
  const d = input as VehicleSessions;
  if (d.consumerId !== consumerId || !/^sensor\.[a-z0-9_]+$/.test(d.energyEntity) ||
      !Number.isFinite(d.dataThrough) || d.dataThrough < 0 || !Number.isFinite(d.queryStart) || d.queryStart > d.dataThrough || !Array.isArray(d.sessions) || d.sessions.length > 5000) throw new Error('Invalid vehicle session response');
  const seen = new Set<number>();
  const sessions = d.sessions.map(s => {
    if (!s || typeof s !== 'object' || !Number.isSafeInteger(s.number) || s.number < 0 || seen.has(s.number) ||
        !Number.isFinite(s.start) || s.start < 0 || s.start > d.dataThrough ||
        (s.end !== null && (!Number.isFinite(s.end) || s.end < s.start || s.end > d.dataThrough)) ||
        typeof s.valid !== 'boolean' || (s.vehicleId !== null && typeof s.vehicleId !== 'string')) throw new Error('Invalid vehicle session');
    seen.add(s.number);
    return { number: s.number, start: s.start, end: s.end, valid: s.valid, vehicleId: s.vehicleId };
  });
  return { consumerId: d.consumerId, energyEntity: d.energyEntity, dataThrough: d.dataThrough, queryStart: d.queryStart, sessions };
}

export function vehicleForInterval(data: VehicleSessions | null, interval: Range, profileIds: Set<string>): string | null {
  if (!data || interval.start < data.queryStart || interval.end > data.dataThrough) return null;
  const matches = data.sessions.filter(s => s.start < interval.end && (s.end ?? data.dataThrough) > interval.start);
  if (matches.length !== 1) return null;
  const s = matches[0]!;
  return s.valid && s.vehicleId !== null && profileIds.has(s.vehicleId) && s.start <= interval.start &&
    (s.end ?? data.dataThrough) >= interval.end ? s.vehicleId : null;
}

export function attributeVehicles(snapshot: Snapshot, consumer: Consumer, history: DashboardHistory,
  data: VehicleSessions | null, rows: Record<string, StatisticRow[]>): VehicleAttribution {
  const profiles = (snapshot.vehicleProfiles ?? []).filter(p => p.consumerId === consumer.id).map(p => ({ id: p.id, name: p.name }));
  const ids = new Set(profiles.map(p => p.id));
  const totals = Object.fromEntries(profiles.map(p => [p.id, 0]));
  let total = 0, unknown = 0, known = 0, complete = history.coverage === 1;
  const useSubtotal = history.result.totals.household.value === null;
  const bins = history.result.bins.map(bin => {
    const parent = bin.result.allocations.find(a => a.id === consumer.id)?.energy.value;
    const energies = Object.fromEntries(profiles.map(p => [p.id, 0]));
    let remainder = 0;
    if (parent === null || parent === undefined || parent < 0 || (useSubtotal && bin.result.household.value === null)) {
      complete = false;
      return { ...bin.range, energies, unknown: 0, total: null };
    }
    known++;
    total += parent;
    const binding = consumer.bindings.find(b => b.start <= bin.range.start && (b.end === null || b.end >= bin.range.end));
    const relevant = binding ? (rows[binding.energyEntity] ?? []).filter(r => r.start >= bin.range.start && r.end <= bin.range.end) : [];
    let cursor = bin.range.start, growth = 0;
    const valid = relevant.length > 0 && relevant.every(r => {
      if (r.start !== cursor || r.end <= r.start || r.change === null || !Number.isFinite(r.change) || r.change < 0) return false;
      cursor = r.end; growth += r.change; return true;
    }) && cursor === bin.range.end && Math.abs(growth - parent) <= 1e-8 * Math.max(1, parent);
    if (valid && data?.energyEntity === binding?.energyEntity) {
      for (const row of relevant) {
        const id = vehicleForInterval(data, row, ids);
        if (id) energies[id]! += row.change!;
        else remainder += row.change!;
      }
    } else remainder = parent;
    for (const id of ids) totals[id]! += energies[id]!;
    unknown += remainder;
    return { ...bin.range, energies, unknown: remainder, total: parent };
  });
  const issue = complete ? [] : ['partial_coverage'];
  return { consumerId: consumer.id, profiles, sessions: data, available: data !== null, complete,
    bins, total: measure(known ? total : null, issue), unknown: measure(known ? unknown : null, issue),
    totals: Object.fromEntries(profiles.map(p => [p.id, measure(known ? totals[p.id]! : null, issue)])) };
}

export async function loadVehicleAttributions(connection: Connection, entryId: string, data: NativeData,
  snapshot: Snapshot, history: DashboardHistory, now: number, zone: string): Promise<VehicleAttribution[]> {
  const consumers = snapshot.consumers.filter(c => (snapshot.vehicleProfiles ?? []).some(p => p.consumerId === c.id));
  return Promise.all(consumers.map(async consumer => {
    const ids = [...new Set(consumer.bindings.filter(b => b.start < history.range.end && (b.end === null || b.end > history.range.start)).map(b => b.energyEntity))];
    const sessions = connection.callWS<unknown>({ type: 'dynamic_energy_dashboard/vehicle_sessions', entry_id: entryId,
      consumer_id: consumer.id, start: history.range.start, end: now }).then(r => parseVehicleSessions(r, consumer.id)).catch(() => null);
    let rows = history.rows ?? {};
    if (ids.length && ['day','month'].includes(history.resolution)) {
      try {
        const plan = queryPlan(history.range, 'hour', zone);
        const groups = await Promise.all(plan.map(p => data.statistics(ids, p.range, p.period, zone)));
        rows = Object.fromEntries(ids.map(id => [id, groups.flatMap((g, i) => (g[id] ?? []).filter(r =>
          r.start >= plan[i]!.range.start && r.end <= plan[i]!.range.end)).sort((a,b) => a.start-b.start)]));
      } catch { rows = {}; }
    }
    return attributeVehicles(snapshot, consumer, history, await sessions, rows);
  }));
}

export function currentVehicle(data: VehicleAttribution, at: number): string | null {
  const sessions = data.sessions;
  if (!sessions || at < sessions.dataThrough || at - sessions.dataThrough > 120000) return null;
  const open = sessions.sessions.filter(s => s.end === null && s.start <= at);
  if (open.length !== 1 || !open[0]!.valid) return null;
  return data.profiles.find(p => p.id === open[0]!.vehicleId)?.name ?? null;
}
