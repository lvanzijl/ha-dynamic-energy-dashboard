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
