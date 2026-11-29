import { combine, measure, missing, roundoff, sum, unique, type Balance, type Measure, type Range, type Sources } from './model.ts';
import { NativeData, reading, type Snapshot } from './ha.ts';
import { historical, intervals, snapshotIds, sourceParts, type HistoricalResult } from './pipeline.ts';
import { type StatisticRow } from './energy.ts';
import { local, instant } from './periods.ts';

export type Resolution = '15minute' | 'hour' | 'day' | 'month';
export interface DashboardHistory {
  range: Range; resolution: Resolution; result: HistoricalResult;
  flows: Sources; knownFlows: Sources | null; binFlows: Sources[];
  numericalComplete: boolean; coverage: number;
  rows?: Record<string, StatisticRow[]>;
}
const keys = ['gridImport', 'gridExport', 'solar', 'batteryCharge', 'batteryDischarge'] as const;
const sourceSum = (parts: Sources[]): Sources => Object.fromEntries(keys.map(k => [k, sum(parts.map(p => p[k]))])) as unknown as Sources;
export function historicalSources(snapshot: Snapshot, target: Range, rows: Record<string, StatisticRow[]>): Sources {
  return sourceSum(sourceParts(snapshot, target).map(p => {
    const read = (id: string) => reading(id, p, rows, snapshot, p.refs[id]);
    return { gridImport: read(p.sources.gridImportEnergy), gridExport: read(p.sources.gridExportEnergy),
      solar: read(p.sources.solarEnergy), batteryCharge: sum(p.sources.batteries.map(b => read(b.chargeEnergy))),
      batteryDischarge: sum(p.sources.batteries.map(b => read(b.dischargeEnergy))) };
  }));
}
export function closedRange(target: Range, now: number): Range {
  const end = Math.floor(Math.min(target.end, now) / 300_000) * 300_000;
  if (end <= target.start) throw new Error('Nog geen afgerond meetinterval in deze periode.');
  return { start: target.start, end };
}
export function resolutionFor(duration: number): Resolution {
  return duration <= 90_000_000 ? '15minute' : duration <= 7 * 86_400_000 ? 'hour' : 'day';
}
export function queryPlan(target: Range, resolution: Resolution, zone: string): { range: Range; period: '5minute' | 'hour' | 'day' | 'month' }[] {
  if (resolution === '15minute') return [{ range: target, period: '5minute' }];
  const p = local(target.end, zone);
  const boundary = resolution === 'hour' ? Math.floor(target.end / 3_600_000) * 3_600_000 :
    instant({ ...p, day: resolution === 'month' ? 1 : p.day, hour: 0, minute: 0, second: 0 }, zone);
  const cut = Math.max(target.start, boundary);
  return [ ...(cut > target.start ? [{ range: { start: target.start, end: cut }, period: resolution }] : []),
    ...(cut < target.end ? [{ range: { start: cut, end: target.end }, period: '5minute' as const }] : []) ];
}
export async function loadDashboardHistory(data: NativeData, snapshot: Snapshot, target: Range, resolution: Resolution, zone: string): Promise<DashboardHistory> {
  const ids = snapshotIds(snapshot, target);
  const plan = queryPlan(target, resolution, zone);
  const groups = await Promise.all(plan.map(p => data.statistics(ids, p.range, p.period, zone)));
  // Discard API boundary rows that straddle requests; never prorate a cumulative interval.
  const rows = Object.fromEntries(ids.map(id => [id, groups.flatMap((g, index) => (g[id] ?? []).filter(r =>
    r.start >= plan[index]!.range.start && r.end <= plan[index]!.range.end)).sort((a,b) => a.start-b.start)]));
  // Short-term statistics expire; use retained hours without inventing quarters.
  if(resolution==='15minute'&&Object.values(rows).every(list=>list.length===0)) {
    return loadDashboardHistory(data,snapshot,target,'hour',zone);
  }
  const bins = intervals(target, resolution, zone), result = historical(snapshot, target, bins, rows);
  const binFlows = bins.map(bin => historicalSources(snapshot, bin, rows));
  const good = result.bins.flatMap((b, i) => b.result.household.value !== null ? [binFlows[i]!] : []);
  const duration = result.bins.reduce((n,b) => n + (b.result.household.value !== null ? b.range.end-b.range.start : 0), 0);
  return { range: target, resolution, result, rows, binFlows, flows: sourceSum(binFlows), knownFlows: good.length ? sourceSum(good) : null,
    numericalComplete: result.totals.household.value !== null && result.totals.unallocated.value !== null &&
      result.totals.allocations.every(a => a.energy.value !== null), coverage: duration/(target.end-target.start) };
}
export function visibleBalance(history: DashboardHistory): Balance | null {
  return history.result.totals.household.value === null ? history.result.knownSubtotal : history.result.totals;
}
export function categoryEnergy(snapshot: Snapshot, result: Balance | null, category: string): Measure {
  const ids = snapshot.consumers.filter(c => c.category === category).map(c => c.id);
  if (!ids.length || !result) return missing('missing_category');
  const values = ids.map(id => result.allocations.find(a => a.id === id)?.energy ?? missing('outside_measurement_period'));
  return sum(values);
}
export const netGrid = (flows: Sources): Measure => combine([{ reading: flows.gridImport, sign: 1 },{ reading: flows.gridExport, sign: -1 }]);
export const netBattery = (flows: Sources): Measure => combine([{ reading: flows.batteryCharge, sign: 1 },{ reading: flows.batteryDischarge, sign: -1 }]);

export interface StackPart { id: string; value: number; kind: 'consumer' | 'unallocated' | 'unresolved' | 'hidden' }
export function stackParts(result: Balance, hidden: Set<string> = new Set()): StackPart[] | null {
  if (result.household.value === null || result.household.value < 0) return null;
  // Aggregates retain interval warnings; validate the selected partition itself.
  const tolerance=roundoff(result.household.value);
  if ((result.unallocated.value!==null&&result.unallocated.value < -tolerance) ||
    result.allocations.some(a=>a.energy.value!==null&&a.energy.value < -tolerance)) return null;
  const parts: StackPart[] = []; let hiddenValue = 0;
  for (const a of result.allocations) if (a.energy.value !== null) {
    if (hidden.has(a.id)) hiddenValue += Math.max(0,a.energy.value);
    else parts.push({ id: a.id, value: Math.max(0,a.energy.value), kind: 'consumer' });
  }
  if (hiddenValue) parts.push({ id: '__hidden', value: hiddenValue, kind: 'hidden' });
  if (result.unallocated.value !== null) parts.push({ id: '__unallocated', value: Math.max(0,result.unallocated.value), kind: 'unallocated' });
  if (result.unresolved.value !== null && result.unresolved.value > 0) parts.push({ id: '__unresolved', value: result.unresolved.value, kind: 'unresolved' });
  return Math.abs(parts.reduce((n,p) => n+p.value,0)-result.household.value) <= 1e-8*Math.max(1,result.household.value) ? parts : null;
}

/** Display subtotals reuse accepted chart partitions; the strict period balance stays unchanged. */
export function measuredBreakdown(history: HistoricalResult) {
  const ids=[...new Set(history.bins.flatMap(b=>b.result.allocations.map(a=>a.id)))];
  const consumers=ids.map(id=>({id,energy:missing('no_usable_interval'),share:null as number|null,measuredMs:0,activeMs:0}));
  const amounts=new Map<string,StackPart>();let coveredMs=0,unallocatedMs=0,invalid=false;
  const totals:Measure[]=[],issues=[...history.totals.issues];
  for(const bin of history.bins){
    const duration=bin.range.end-bin.range.start,b=bin.result;
    for(const a of b.allocations)consumers.find(c=>c.id===a.id)!.activeMs+=duration;
    if(b.household.value===null)continue;
    totals.push(b.household);coveredMs+=duration;
    let parts=stackParts(b);
    if(!parts){
      issues.push('inconsistent_partition');
      if(b.household.value<0){invalid=true;continue;}
      // A conflicting interval cannot establish any consumer allocation or confirmed residual.
      parts=[{id:'__unresolved',kind:'unresolved',value:b.household.value}];
    }else{
      if(b.unallocated.value!==null)unallocatedMs+=duration;
      for(const a of b.allocations){
        const c=consumers.find(c=>c.id===a.id)!;
        if(a.energy.value===null)continue;
        c.energy=c.measuredMs?sum([c.energy,a.energy]):a.energy;c.measuredMs+=duration;
      }
    }
    for(const p of parts){const old=amounts.get(p.id);if(old)old.value+=p.value;else amounts.set(p.id,{...p});}
  }
  const total=totals.length?sum(totals):missing('no_usable_interval');
  if(coveredMs<history.requested.end-history.requested.start)total.issues.push('partial_coverage');
  for(const c of consumers){
    if(c.measuredMs<c.activeMs)c.energy=measure(c.energy.value,[...c.energy.issues,'partial_coverage'],c.energy.uncertainty);
    c.share=c.energy.value!==null&&total.value!==null&&total.value>0?c.energy.value/total.value*100:null;
  }
  const parts=total.value===null||invalid?null:[...amounts.values()];
  return {total,parts,consumers,coveredMs,unallocatedMs,issues:unique(issues),
    unallocated:unallocatedMs?measure(amounts.get('__unallocated')?.value??0):missing('unresolved_attribution')};
}
