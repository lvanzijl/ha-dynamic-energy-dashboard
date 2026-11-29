import { measure, type Measure, type Range } from './model.ts';
import { queryPlan, type DashboardHistory } from './dashboard.ts';
import type { NativeData, Snapshot, Consumer, Connection } from './ha.ts';
import type { StatisticRow } from './energy.ts';

export interface VehicleSession { number: number; start: number; end: number | null; valid: boolean; vehicleId: string | null; startCounter?: number | null; endCounter?: number | null }
export interface VehicleSessions {
  consumerId: string; energyEntity: string; dataThrough: number; queryStart: number; sessions: VehicleSession[]; counterUnit?: 'mWh';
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
  if (d.counterUnit !== undefined && d.counterUnit !== 'mWh') throw new Error('Unsupported session counter unit');
  const counter = (v: unknown): number | null => {if(v === undefined || v === null)return null;if(!Number.isSafeInteger(v)||Number(v)<0)throw new Error('Invalid session counter');return Number(v);};
  if (d.consumerId !== consumerId || !/^sensor\.[a-z0-9_]+$/.test(d.energyEntity) ||
      !Number.isFinite(d.dataThrough) || d.dataThrough < 0 || !Number.isFinite(d.queryStart) || d.queryStart > d.dataThrough || !Array.isArray(d.sessions) || d.sessions.length > 5000) throw new Error('Invalid vehicle session response');
  const seen = new Set<number>();
  const sessions = d.sessions.map(s => {
    if (!s || typeof s !== 'object' || !Number.isSafeInteger(s.number) || s.number < 0 || seen.has(s.number) ||
        !Number.isFinite(s.start) || s.start < 0 || s.start > d.dataThrough ||
        (s.end !== null && (!Number.isFinite(s.end) || s.end < s.start || s.end > d.dataThrough)) ||
        typeof s.valid !== 'boolean' || (s.vehicleId !== null && typeof s.vehicleId !== 'string')) throw new Error('Invalid vehicle session');
    seen.add(s.number);
    return { number: s.number, start: s.start, end: s.end, valid: s.valid, vehicleId: s.vehicleId,
      startCounter:counter(s.startCounter),endCounter:counter(s.endCounter) };
  });
  return { consumerId: d.consumerId, energyEntity: d.energyEntity, dataThrough: d.dataThrough, queryStart: d.queryStart, sessions, counterUnit:d.counterUnit };
}

export function vehicleForInterval(data: VehicleSessions | null, interval: Range, profileIds: Set<string>): string | null {
  if (!data || interval.start < data.queryStart || interval.end > data.dataThrough) return null;
  const matches = data.sessions.filter(s => s.start < interval.end && (s.end ?? data.dataThrough) > interval.start);
  if (matches.length !== 1) return null;
  const s = matches[0]!;
  return s.valid && s.vehicleId !== null && profileIds.has(s.vehicleId) && s.start <= interval.start &&
    (s.end ?? data.dataThrough) >= interval.end ? s.vehicleId : null;
}

function splitInterval(data:VehicleSessions|null,row:StatisticRow,left:number|null,ids:Set<string>):{energies:Record<string,number>;unknown:number} {
  const total=row.change!,none={energies:{},unknown:total};
  if(!data||row.start<data.queryStart||row.end>data.dataThrough)return none;
  const right=row.state??null;
  const epsilon=1e-8*Math.max(1,total);
  if(left!==null&&right!==null&&(!Number.isFinite(left)||!Number.isFinite(right)||right<left||Math.abs(right-left-total)>epsilon))return none;
  const full=vehicleForInterval(data,row,ids);if(full)return {energies:{[full]:total},unknown:0};
  if(data.counterUnit!=='mWh'||left===null||right===null||!Number.isFinite(left)||!Number.isFinite(right))return none;
  const sessions=data.sessions.filter(s=>s.start<row.end&&(s.end??data.dataThrough)>row.start).sort((a,b)=>a.start-b.start);
  if(sessions.some((s,i)=>!s.valid||(i>0&&(sessions[i-1]!.end??data.dataThrough)>s.start)))return none;
  // Peblar's native Wh register truncates the finer session mWh counter to whole Wh.
  const counter=(v:number|null|undefined)=>v!==null&&v!==undefined&&Number.isSafeInteger(v)&&v>=0?Math.floor(v/1000)/1000:null;
  let cursor=left,known=0;const energies:Record<string,number>={};
  for(const s of sessions){
    let start=s.start<=row.start?left:counter(s.startCounter),end=s.end===null||s.end>=row.end?right:counter(s.endCounter);
    if(start===null||end===null||start<cursor-epsilon||end<start-epsilon||end>right+epsilon)return none;
    start=Math.max(cursor,start);end=Math.min(right,Math.max(start,end));cursor=end;
    if(s.vehicleId!==null&&ids.has(s.vehicleId)){const value=end-start;energies[s.vehicleId]=(energies[s.vehicleId]??0)+value;known+=value;}
  }
  if(known>total+epsilon)return none;
  const unknown=total-known;return {energies,unknown:Math.abs(unknown)<=epsilon?0:unknown};
}

export function attributeVehicles(snapshot: Snapshot, consumer: Consumer, history: DashboardHistory,
  data: VehicleSessions | null, rows: Record<string, StatisticRow[]>): VehicleAttribution {
  const profiles = (snapshot.vehicleProfiles ?? []).filter(p => p.consumerId === consumer.id).map(p => ({ id: p.id, name: p.name }));
  const ids = new Set(profiles.map(p => p.id));
  const totals = Object.fromEntries(profiles.map(p => [p.id, 0]));
  const states = new Map(Object.entries(rows).map(([id,list])=>[id,new Map(list.map(r=>[r.end,r.state??null]))]));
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
        const split=splitInterval(data,row,states.get(binding!.energyEntity)?.get(row.start)??null,ids);
        for(const [id,value] of Object.entries(split.energies))energies[id]!+=value;
        remainder+=split.unknown;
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
    if (ids.length) {
      try {
        const plan = queryPlan(history.range, history.resolution==='15minute'?'15minute':'hour', zone);
        const groups = await Promise.all(plan.map(p => data.statistics(ids, {start:p.range.start-(p.period==='5minute'?300000:3600000),end:p.range.end}, p.period, zone, true)));
        rows = Object.fromEntries(ids.map(id => [id, groups.flatMap((g,i)=>(g[id]??[]).filter(r=>
          (r.start>=plan[i]!.range.start&&r.end<=plan[i]!.range.end)||(i===0&&r.end===plan[i]!.range.start))).sort((a,b)=>a.start-b.start)]));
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
