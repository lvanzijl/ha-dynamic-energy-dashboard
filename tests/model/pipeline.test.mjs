import test from "node:test";
import assert from "node:assert/strict";
import { historical, intervals, live, loadRolling, snapshotIds, sourceParts } from "../../frontend/src/data/pipeline.ts";

const sources={gridImportEnergy:"sensor.gi",gridExportEnergy:"sensor.ge",solarEnergy:"sensor.pv",gridPower:"sensor.grid_power",solarPower:"sensor.pv_power",batteries:[]};
const binding={start:0,end:null,baselineAt:0,energyEntity:"sensor.load",energyRegistryId:"rload",powerEntity:"sensor.load_power"};
const quality=Object.fromEntries(["sensor.gi","sensor.ge","sensor.pv","rload"].map(id=>[id,{intervals:[{start:0,end:10000000,status:"available"}]}]));
const snapshot={revision:1,sources,consumers:[{id:"load",name:"Measured",color:"#38bdf8",icon:"mdi:power-plug",bindings:[binding]}],quality,observedFrom:0};
const rows=(start,end,gi=2,load=1)=>Object.fromEntries([["sensor.gi",gi],["sensor.ge",0],["sensor.pv",0],["sensor.load",load]].map(([id,change])=>[id,[{start,end,change}]]));
const state=(value,unit="W")=>({state:String(value),attributes:{unit_of_measurement:unit}});
test("historical pipeline uses one shared total and allocation dataset",()=>{
 const target={start:0,end:1000},r=historical(snapshot,target,[target],rows(0,1000));
 assert.equal(r.totals.household.value,2);assert.equal(r.totals.unallocated.value,1);assert.equal(r.complete,true);
});
test("missing periods have a separately qualified known subtotal and no invented zero",()=>{
 const r=historical(snapshot,{start:0,end:2000},[{start:0,end:1000},{start:1000,end:2000}],rows(0,1000));
 assert.equal(r.totals.household.value,null);assert.equal(r.knownSubtotal.household.value,2);
 assert.equal(r.knownSubtotal.allocations[0].share,50);assert.equal(r.knownSubtotal.allocations[0].energy.value,1);
 assert.ok(r.knownSubtotal.issues.includes("partial_coverage"));assert.deepEqual(r.missing,[{start:1000,end:2000}]);
});
test("unknown while observing invalidates zero statistics; missing old observer history remains qualified",()=>{
 const s={...snapshot,quality:{...quality,"sensor.pv":{intervals:[{start:0,end:1000,status:"unknown"}]}}};
 assert.equal(historical(s,{start:0,end:1000},[{start:0,end:1000}],rows(0,1000)).totals.household.value,null);
 const old={...snapshot,quality:{},observedFrom:1000};
 const r=historical(old,{start:0,end:1000},[{start:0,end:1000}],rows(0,1000));
 assert.equal(r.totals.household.value,2);assert.equal(r.complete,false);
});
test("HA availability alone never becomes independently verified freshness",()=>{
 const s={...snapshot,freshness:"not_independently_verified"};
 const r=historical(s,{start:0,end:1000},[{start:0,end:1000}],rows(0,1000));
 assert.ok(r.totals.issues.includes("freshness_unverified"));assert.equal(r.complete,false);
});
test("source replacement reads each source only during its binding interval",()=>{
 const history=[{start:0,end:1000,sources,refs:{}},{start:1000,end:null,sources:{...sources,gridImportEnergy:"sensor.new_gi"},refs:{}}];
 const s={...snapshot,sourceHistory:history};
 const data={...rows(0,1000),...Object.fromEntries(Object.entries(rows(1000,2000)).map(([id,r])=>[id,[...(rows(0,1000)[id]??[]),...r]])),
 "sensor.new_gi":[{start:1000,end:2000,change:3}]};
 const r=historical(s,{start:0,end:2000},[{start:0,end:1000},{start:1000,end:2000}],data);
 assert.equal(r.totals.household.value,5);assert.ok(snapshotIds(s,{start:0,end:2000}).includes("sensor.new_gi"));
 assert.throws(()=>sourceParts({...snapshot,sourceHistory:[history[1]]},{start:0,end:2000}),/coverage|gap/);
});
test("calendar interval grids respect DST and never turn hourly data into 15-minute energy",()=>{
 const spring={start:Date.parse("2026-03-29T00:00:00+01:00"),end:Date.parse("2026-03-30T00:00:00+02:00")};
 assert.equal(intervals(spring,"hour","Europe/Amsterdam").length,23);
 assert.equal(intervals(spring,"day","Europe/Amsterdam").length,1);
 const r=historical(snapshot,{start:0,end:3600000},intervals({start:0,end:3600000},"15minute","Europe/Amsterdam"),rows(0,3600000));
 assert.equal(r.totals.household.value,null);
});
test("live signed grid/battery sources and consumers use the same balance without double counting",()=>{
 const s={...snapshot,sources:{...sources,batteries:[{chargeEnergy:"sensor.bc",dischargeEnergy:"sensor.bd",power:"sensor.bw"}]}};
 const r=live(s,{"sensor.grid_power":state(800),"sensor.pv_power":state(2.4,"kW"),"sensor.bw":state(600),"sensor.load_power":state(1800)},1000);
 assert.equal(r.household.value,2600);assert.equal(r.unallocated.value,800);assert.ok(r.issues.includes("freshness_unverified"));
});
test("optional power stays unknown and is never inferred from energy",()=>{
 const s={...snapshot,consumers:[{...snapshot.consumers[0],bindings:[{...binding,powerEntity:null}]}]};
 const r=live(s,{"sensor.grid_power":state(100),"sensor.pv_power":state(0)},1000);
 assert.equal(r.unallocated.value,null);assert.equal(r.allocations[0].energy.value,null);
});
test("rolling loader batches bounded boundaries and keeps held-tail estimates explicit",async()=>{
 const at=3720000,target={start:120000,end:3720000};
 const center={start:300000,end:3600000};
 const centerRows=Object.fromEntries(["sensor.gi","sensor.ge","sensor.pv","sensor.load"].map(id=>[id,
 Array.from({length:11},(_,i)=>({start:center.start+i*300000,end:center.start+(i+1)*300000,change:id==="sensor.gi"?0.2:id==="sensor.load"?0.1:0}))]));
 let histories=0;
 const data={async statistics(ids,span,period){assert.deepEqual(span,center);assert.equal(period,"5minute");return centerRows;},
 async counters(ids,span){histories++;assert.ok(span.end-span.start<=900000);return Object.fromEntries(ids.map(id=>[id,
 [{at:span.start,value:0,unit:"kWh"},{at:span.end===600000?600000:3600000,value:id==="sensor.gi"?0.4:id==="sensor.load"?0.2:0,unit:"kWh"}]]));}};
 const states=Object.fromEntries(["sensor.gi","sensor.ge","sensor.pv","sensor.load"].map(id=>[id,state(id==="sensor.gi"?0.5:id==="sensor.load"?0.25:0,"kWh")]));
 const strict=await loadRolling(data,snapshot,states,at,"Europe/Amsterdam");
 assert.deepEqual(strict.range,target);assert.equal(strict.result.household.value,null);assert.equal(strict.largest.certain,false);
 const estimate=await loadRolling(data,snapshot,states,at,"Europe/Amsterdam",{endpointPolicy:"estimate"});
 assert.ok(estimate.result.household.value>0);assert.ok(estimate.result.issues.includes("held_ha_state_endpoint"));
 assert.equal(estimate.largest.certain,false);assert.equal(histories,4);
});

