import test from 'node:test';
import assert from 'node:assert/strict';
import { queryPlan, closedRange, loadDashboardHistory, stackParts, categoryEnergy, historicalSources, measuredBreakdown } from '../../frontend/src/data/dashboard.ts';
import { balance, measure, combineResults } from '../../frontend/src/data/model.ts';
const sources={gridImportEnergy:'sensor.gi',gridExportEnergy:'sensor.ge',solarEnergy:'sensor.pv',gridPower:'sensor.gw',solarPower:'sensor.pw',batteries:[]};
const consumer={id:'c',name:'Consumer',color:'#38BDF8',icon:'mdi:power-plug',category:'ev',bindings:[{start:0,end:null,baselineAt:0,energyEntity:'sensor.c',energyRegistryId:'rc'}]};
const snapshot={revision:1,sources,consumers:[consumer],quality:{},observedFrom:0};
const result=(h=10,c=4)=>balance({gridImport:measure(h),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)},[{id:'c',energy:measure(c)}]);
test('legend hiding preserves total height and separates hidden measured consumption from residual',()=>{
 const r=result();const shown=stackParts(r),hidden=stackParts(r,new Set(['c']));
 assert.equal(shown.reduce((n,p)=>n+p.value,0),10);assert.equal(hidden.reduce((n,p)=>n+p.value,0),10);
 assert.deepEqual(hidden.map(p=>[p.kind,p.value]),[['hidden',4],['unallocated',6]]);
 assert.equal(stackParts(result(2,4)),null);
});
test('unknown allocation keeps its unknown-attribution band; no false zero or donut partition',()=>{
 const r=balance({gridImport:measure(10),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)},[{id:'c',energy:measure(null)}]);
 assert.equal(r.unallocated.value,null);assert.deepEqual(stackParts(r),[{id:'__unresolved',value:10,kind:'unresolved'}]);
 assert.equal(categoryEnergy(snapshot,r,'ev').value,null);assert.equal(categoryEnergy(snapshot,result(),'ev').value,4);
 assert.equal(categoryEnergy(snapshot,result(),'missing').value,null);
});
test('valid period partition can render while inherited negative interval warnings remain visible',()=>{
 const period=result(10,4);period.issues.push('negative_unallocated');
 assert.equal(stackParts(period).reduce((n,p)=>n+p.value,0),10);
 assert.ok(period.issues.includes('negative_unallocated'));
 assert.equal(stackParts(result(2,4)),null);
});
test('query plan combines closed coarse intervals with measured five-minute tail without overlap',()=>{
 const range={start:0,end:4_500_000};assert.deepEqual(queryPlan(range,'hour','UTC'),[
 {range:{start:0,end:3_600_000},period:'hour'},{range:{start:3_600_000,end:4_500_000},period:'5minute'}]);
 assert.deepEqual(closedRange({start:0,end:4_599_999},4_600_000),range);
 assert.throws(()=>closedRange({start:4_500_000,end:4_599_999},4_600_000));
});
test('canonical history sums exactly the displayed intervals and same-boundary source flows',async()=>{
 const target={start:0,end:4_500_000};const calls=[];
 const data={async statistics(ids,span,period){calls.push(period);return Object.fromEntries(ids.map(id=>[id,
   [{start:span.start,end:span.end,change:id==='sensor.gi'?period==='hour'?2:1:id==='sensor.c'?.5:0}]]));}};
 const h=await loadDashboardHistory(data,snapshot,target,'hour','UTC');
 assert.deepEqual(calls,['hour','5minute']);assert.equal(h.result.totals.household.value,3);assert.equal(h.flows.gridImport.value,3);
 assert.equal(h.result.bins.reduce((n,b)=>n+b.result.household.value,0),h.result.totals.household.value);
 assert.equal(h.result.totals.unallocated.value,2);assert.equal(h.coverage,1);
});
test('coarse rows crossing a boundary are discarded, never scaled to fabricated precise intervals',async()=>{
 const data={async statistics(ids,span){return Object.fromEntries(ids.map(id=>[id,[{start:0,end:3_600_000,change:id==='sensor.gi'?3:0}]]));}};
 const h=await loadDashboardHistory(data,snapshot,{start:0,end:900_000},'15minute','UTC');
 assert.equal(h.result.totals.household.value,null);assert.equal(h.coverage,0);
});
test('daily coarse boundary follows the installation timezone through a 23-hour DST day',()=>{
 const start=Date.parse('2026-03-29T00:00:00+01:00'),midnight=Date.parse('2026-03-30T00:00:00+02:00');
 const plan=queryPlan({start,end:midnight+900_000},'day','Europe/Amsterdam');
 assert.equal(plan[0].range.end-plan[0].range.start,23*3_600_000);assert.equal(plan[1].range.start,midnight);
});
test('expired short-term statistics fall back to retained measured hours with honest resolution',async()=>{
 const calls=[];const data={async statistics(ids,span,period){calls.push(period);return Object.fromEntries(ids.map(id=>[id,period==='5minute'?[]:[{start:span.start,end:span.end,change:id==='sensor.gi'?2:id==='sensor.c'?1:0}]]));}};
 const h=await loadDashboardHistory(data,snapshot,{start:0,end:3600000},'15minute','UTC');
 assert.deepEqual(calls,['5minute','hour']);assert.equal(h.resolution,'hour');
 assert.equal(h.result.bins.length,1);assert.equal(h.result.totals.household.value,2);
});

const interruptedHistory=(results)=>({requested:{start:0,end:results.length*1000},bins:results.map((r,i)=>({range:{start:i*1000,end:(i+1)*1000},result:r})),totals:combineResults(results)});
test('partial breakdown conserves chart energy and keeps known consumer, residual and unknown separate',()=>{
 const unknown=result();unknown.allocations[0].energy=measure(null,['unavailable']);unknown.unallocated=measure(null);unknown.unresolved=measure(10);
 const h=interruptedHistory([result(),unknown]),before=structuredClone(h),b=measuredBreakdown(h);
 assert.equal(b.total.value,20);assert.equal(b.parts.reduce((n,p)=>n+p.value,0),20);
 assert.deepEqual(b.parts.map(p=>[p.id,p.value]),[['c',4],['__unallocated',6],['__unresolved',10]]);
 assert.equal(b.consumers[0].energy.value,4);assert.equal(b.consumers[0].measuredMs,1000);assert.equal(b.consumers[0].activeMs,2000);
 assert.equal(b.consumers[0].share,20);assert.equal(b.unallocated.value,6);assert.deepEqual(h,before);
});
test('unknown household bins do not contribute consumer energy or percentages to the known household subtotal',()=>{
 const missing=result();missing.household=measure(null);missing.unallocated=measure(null);missing.unresolved=measure(null);
 const b=measuredBreakdown(interruptedHistory([result(),missing]));
 assert.equal(b.total.value,10);assert.equal(b.consumers[0].energy.value,4);assert.equal(b.consumers[0].share,40);assert.equal(b.coveredMs,1000);
 const none=measuredBreakdown(interruptedHistory([missing]));assert.equal(none.parts,null);assert.equal(none.consumers[0].energy.value,null);
});
test('zero measurements stay zero and wholly missing consumer measurements stay unknown',()=>{
 const zero=measuredBreakdown(interruptedHistory([result(10,0)]));assert.equal(zero.consumers[0].energy.value,0);
 const unknown=balance({gridImport:measure(10),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)},[{id:'c',energy:measure(null)}]);
 const b=measuredBreakdown(interruptedHistory([unknown]));assert.equal(b.consumers[0].energy.value,null);assert.equal(b.unallocated.value,null);
 assert.deepEqual(b.parts,[{id:'__unresolved',value:10,kind:'unresolved'}]);
});
test('new-meter pre-install intervals remain residual and are not fabricated as measured zero',()=>{
 const before=result();before.allocations=[];before.unallocated=measure(10);
 const b=measuredBreakdown(interruptedHistory([before,result()]));
 assert.equal(b.consumers[0].energy.value,4);assert.equal(b.consumers[0].activeMs,1000);assert.equal(b.unallocated.value,16);
});
test('inconsistent allocations are flagged and not plotted as a confirmed residual or consumer',()=>{
 const b=measuredBreakdown(interruptedHistory([result(),result(2,4)]));
 assert.ok(b.issues.includes('negative_unallocated'));assert.ok(b.issues.includes('inconsistent_partition'));
 assert.equal(b.total.value,12);assert.equal(b.consumers[0].energy.value,4);assert.equal(b.parts.reduce((n,p)=>n+p.value,0),12);
 assert.equal(b.parts.find(p=>p.id==='__unresolved').value,2);
 const negative=balance({gridImport:measure(0),gridExport:measure(1),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)},[]);
 assert.equal(measuredBreakdown(interruptedHistory([result(),negative])).parts,null);
});

test('partial display retains exclusive parent allocations instead of counting child energy twice',()=>{
 const b=balance({gridImport:measure(10),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)},[{id:'parent',energy:measure(6)},{id:'child',parentId:'parent',energy:measure(2)}]);
 const shown=measuredBreakdown(interruptedHistory([b]));
 assert.equal(shown.consumers.find(c=>c.id==='parent').energy.value,4);assert.equal(shown.consumers.find(c=>c.id==='child').energy.value,2);
 assert.equal(shown.parts.reduce((n,p)=>n+p.value,0),10);
});
