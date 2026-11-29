import test from 'node:test';
import assert from 'node:assert/strict';
import { queryPlan, closedRange, loadDashboardHistory, stackParts, categoryEnergy, historicalSources } from '../../frontend/src/data/dashboard.ts';
import { balance, measure } from '../../frontend/src/data/model.ts';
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
