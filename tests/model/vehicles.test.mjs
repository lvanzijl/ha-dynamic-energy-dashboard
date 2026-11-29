import test from 'node:test';
import assert from 'node:assert/strict';
import { attributeVehicles, currentVehicle, parseVehicleSessions, vehicleForInterval, loadVehicleAttributions } from '../../frontend/src/data/vehicles.ts';
import { historical } from '../../frontend/src/data/pipeline.ts';
import { vehicleView, equipmentView } from '../../frontend/src/view.ts';

const binding={start:0,end:null,baselineAt:0,energyEntity:'sensor.ev',energyRegistryId:'ev',powerEntity:'sensor.ev_power'};
const consumer={id:'ev',name:'Charger',category:'ev',bindings:[binding]};
const snapshot={revision:1,consumers:[consumer],sources:{gridImportEnergy:'sensor.gi',gridExportEnergy:'sensor.ge',solarEnergy:'sensor.pv',gridPower:'sensor.gp',solarPower:'sensor.pp',batteries:[]},quality:{},observedFrom:0,
 vehicleProfiles:[{id:'private',consumerId:'ev',name:'Private <car>'},{id:'business',consumerId:'ev',name:'Business'}]};
const range={start:0,end:900000};
const rows=Object.fromEntries(['sensor.ev','sensor.gi','sensor.ge','sensor.pv'].map(id=>[id,Array.from({length:3},(_,i)=>({start:i*300000,end:(i+1)*300000,change:id==='sensor.ev'?1:id==='sensor.gi'?2:0}))]));
const result=historical(snapshot,range,[range],rows);
const history={range,result,rows,resolution:'15minute',coverage:1};
const data={consumerId:'ev',energyEntity:'sensor.ev',dataThrough:1000000,queryStart:0,sessions:[
 {number:1,start:0,end:450000,vehicleId:'private',valid:true},
 {number:2,start:450000,end:null,vehicleId:'business',valid:true}]};

test('vehicle partition preserves EV and household energy; a changing-card bin is never prorated',()=>{
 const before=JSON.stringify(history.result);
 const out=attributeVehicles(snapshot,consumer,history,data,rows);
 assert.equal(out.total.value,3);assert.equal(out.totals.private.value,1);assert.equal(out.totals.business.value,1);assert.equal(out.unknown.value,1);
 assert.equal(out.total.value,out.totals.private.value+out.totals.business.value+out.unknown.value);
 assert.equal(JSON.stringify(history.result),before);
 assert.equal(result.totals.household.value,6);assert.equal(result.totals.unallocated.value,3);
});

const metered={...data,counterUnit:'mWh',sessions:[
 {number:1,start:0,end:150000,vehicleId:'private',valid:true,startCounter:10000000,endCounter:10400999},
 {number:2,start:150006,end:null,vehicleId:'business',valid:true,startCounter:10400999,endCounter:null}]};
const meteredRows={...rows,'sensor.ev':[{start:-300000,end:0,change:0,state:10},...rows['sensor.ev'].map((r,i)=>({...r,state:11+i}))]};
test('session boundary counters split a changing-car interval at the native whole-Wh precision, never by time',()=>{
 const before=JSON.stringify(history.result),out=attributeVehicles(snapshot,consumer,history,metered,meteredRows);
 assert.ok(Math.abs(out.totals.private.value-.4)<1e-9);assert.ok(Math.abs(out.totals.business.value-2.6)<1e-9);
 assert.equal(out.unknown.value,0);assert.equal(out.total.value,3);assert.equal(JSON.stringify(history.result),before);
});

test('only the measured counter segment belongs to a partial known session; uncovered growth stays unknown',()=>{
 const d={...metered,sessions:[{number:1,start:100000,end:200000,vehicleId:'private',valid:true,startCounter:10200000,endCounter:10800000}]};
 const out=attributeVehicles(snapshot,consumer,history,d,meteredRows);
 assert.ok(Math.abs(out.totals.private.value-.6)<1e-9);assert.ok(Math.abs(out.unknown.value-2.4)<1e-9);
});

test('boundary gaps, counter resets, invalid identities and incompatible state deltas never invent a car split',()=>{
 for(const d of [{...metered,counterUnit:'Wh'}, {...metered,sessions:metered.sessions.map(s=>({...s,startCounter:null,endCounter:null}))},
  {...metered,sessions:metered.sessions.map(s=>({...s,valid:false}))}]){
  const out=attributeVehicles(snapshot,consumer,history,d,meteredRows);assert.ok(out.unknown.value>=1);
 }
 const d={...metered,sessions:[metered.sessions[0],{...metered.sessions[1],vehicleId:'visitor'}]};
 const out=attributeVehicles(snapshot,consumer,history,d,meteredRows);
 assert.ok(Math.abs(out.totals.private.value-.4)<1e-9);assert.ok(Math.abs(out.unknown.value-2.6)<1e-9);
 const reset={...meteredRows,'sensor.ev':meteredRows['sensor.ev'].map((r,i)=>i===1?{...r,state:9}:r)};
 assert.ok(attributeVehicles(snapshot,consumer,history,metered,reset).unknown.value>=2);
});

test('missing, corrupt, overlapping, unregistered and too-old identities remain measured EV with unknown car',()=>{
 const cases=[null,{...data,sessions:data.sessions.map(s=>({...s,valid:false}))},{...data,sessions:[...data.sessions,{...data.sessions[0],number:3,end:900000}]},
 {...data,sessions:data.sessions.map(s=>({...s,vehicleId:'not-registered'}))},{...data,dataThrough:100}];
 for(const sample of cases){const out=attributeVehicles(snapshot,consumer,history,sample,rows);assert.equal(out.total.value,3);assert.equal(out.unknown.value,3);}
 const mismatch=attributeVehicles(snapshot,consumer,history,data,{'sensor.ev':[{start:0,end:900000,change:4}]});
 assert.equal(mismatch.unknown.value,3);
 const replaced=attributeVehicles(snapshot,consumer,history,{...data,energyEntity:'sensor.other'},rows);
 assert.equal(replaced.unknown.value,3);
});

test('missing parent energy and excluded household gaps never become certified vehicle zeros',()=>{
 const missing={...history,result:{...result,totals:{...result.totals,household:{value:null}},bins:[{range,result:{...result.bins[0].result,household:{value:null}}}]},coverage:0};
 const out=attributeVehicles(snapshot,consumer,missing,data,rows);assert.equal(out.total.value,null);assert.equal(out.totals.private.value,null);assert.equal(out.complete,false);
});

test('interval identity uses real elapsed timestamps across a daylight-saving transition',()=>{
 const start=Date.parse('2026-10-25T02:30:00+02:00'),end=Date.parse('2026-10-25T02:30:00+01:00');
 const d={...data,queryStart:start,dataThrough:end,sessions:[{number:1,start,end,valid:true,vehicleId:'private'}]};
 assert.equal(end-start,3600000);assert.equal(vehicleForInterval(d,{start,end},new Set(['private'])),'private');
});

test('current vehicle requires a single valid open session and a recent successful read',()=>{
 const out=attributeVehicles(snapshot,consumer,history,data,rows);
 assert.equal(currentVehicle(out,1000001),'Business');assert.equal(currentVehicle(out,1120001),null);
 assert.equal(currentVehicle({...out,sessions:{...data,sessions:data.sessions.map(s=>({...s,end:900000}))}},1000001),null);
 assert.equal(currentVehicle({...out,sessions:{...data,sessions:data.sessions.map(s=>({...s,end:null}))}},1000001),null);
});

test('session API parser whitelists fields and rejects duplicate, nonfinite and future records',()=>{
 const parsed=parseVehicleSessions({...data,secret:'do-not-forward',sessions:data.sessions.map(s=>({...s,AuthToken:'do-not-forward'}))},'ev');
 assert.ok(!JSON.stringify(parsed).includes('do-not-forward'));
 for(const bad of [{...data,dataThrough:NaN},{...data,sessions:[data.sessions[0],data.sessions[0]]},{...data,sessions:[{...data.sessions[0],start:2000000}]},{...data,sessions:[{...data.sessions[0],valid:'true'}]}])assert.throws(()=>parseVehicleSessions(bad,'ev'));
});

test('vehicle renderer escapes names, marks subtotals and keeps the live label separate from history',()=>{
 const out=attributeVehicles(snapshot,consumer,history,data,rows),v={snapshot,history,vehicles:[{...out,complete:false}],zone:'UTC',day:null};
 const html=vehicleView(v);assert.ok(html.includes('Private &lt;car&gt;'));assert.ok(!html.includes('Private <car>'));assert.ok(html.includes('Auto onbekend'));assert.ok(html.includes('Subtotaal'));
 const equipment=equipmentView(v,{},1000001,{soc:[],evStatus:[]});assert.ok(equipment.includes('Huidige sessie: Business'));
});

test('coarse history adds bounded finer EV statistics once; absent backend keeps the parent in unknown attribution',async()=>{
 const calls=[];
 const native={async statistics(ids,span,period){calls.push({ids,span,period});return {'sensor.ev':[{...range,change:3}]};}};
 const connection={async callWS(){throw Error('Backend unavailable');}};
 const out=await loadVehicleAttributions(connection,'entry',native,snapshot,{...history,resolution:'day'},1000000,'UTC');
 assert.equal(calls.length,1);assert.deepEqual(calls[0].ids,['sensor.ev']);assert.equal(calls[0].period,'5minute');
 assert.equal(out[0].unknown.value,3);assert.equal(out[0].available,false);
});

test('counter lookbehind is kept once and never overlaps a closed hour with its five-minute tail',async()=>{
 const ranges=[{start:0,end:3600000},{start:3600000,end:7200000},{start:7200000,end:8100000}];
 const h={...history,range:{start:0,end:8100000},resolution:'hour',result:{...result,bins:ranges.map(range=>({range,result:{...result.bins[0].result,allocations:[{id:'ev',energy:{value:(range.end-range.start)/3600000,issues:[]}}]}}))}};
 const calls=[],native={async statistics(ids,span,period,zone,includeState){calls.push({span,period,includeState});const size=period==='hour'?3600000:300000;return {'sensor.ev':Array.from({length:(span.end-span.start)/size},(_,i)=>({start:span.start+i*size,end:span.start+(i+1)*size,change:size/3600000,state:10+(span.start+(i+1)*size)/3600000}))};}};
 const d={...data,dataThrough:9000000,queryStart:-3600000,sessions:[{...data.sessions[0],end:null}]};
 const out=await loadVehicleAttributions({async callWS(){return d;}},'entry',native,snapshot,h,8500000,'UTC');
 assert.equal(out[0].unknown.value,0);assert.equal(out[0].totals.private.value,2.25);assert.equal(calls.length,2);assert.ok(calls.every(c=>c.includeState));
});
