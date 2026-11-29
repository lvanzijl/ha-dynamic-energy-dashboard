import test from "node:test";
import assert from "node:assert/strict";
import { measure as m, missing, balance, batteryDirections, largest, aggregate } from "../../frontend/src/data/model.ts";
import { normalize, counterEnergy, statisticsEnergy } from "../../frontend/src/data/energy.ts";
import { period, customDays, rollingHour, previous, PeriodController } from "../../frontend/src/data/periods.ts";
import { NativeData, parseRows, parseHistory, consumerInputs, statisticIds, liveReading } from "../../frontend/src/data/ha.ts";
const exact = value => m(value, [], 0);
const inputs = (gi=0,s=0,bd=0,ge=0,bc=0) => ({gridImport:exact(gi),solar:exact(s),batteryDischarge:exact(bd),gridExport:exact(ge),batteryCharge:exact(bc)});
const c = (id,value,parentId=null) => ({id,parentId,energy:exact(value)});
for (const [name,args,h,used,u] of [
  ["T01 night",[1,0,0,0,0],1,0.6,0.4], ["T02 solar import",[1,2,0,0,0],3,2.2,0.8],
  ["T03 solar export",[0,4,0,2,0],2,1.5,0.5], ["T04 charging",[0,5,0,1,2],2,1.3,0.7],
  ["T05 discharge",[0.2,0,0.8,0,0],1,0.6,0.4], ["T23 opposite batteries",[0,3,0.5,0.5,1],2,1.2,0.8],
]) test(name,()=>{const r=balance(inputs(...args),[c("a",used)]); assert.equal(r.household.value,h);assert.ok(Math.abs(r.unallocated.value-u)<1e-12);});
test("T06 T27 EV and dryer subdivide H once",()=>{
  const r=balance(inputs(5),[c("ev",3),c("dryer",1)]);
  assert.equal(r.household.value,5); assert.equal(r.unallocated.value,1); assert.equal(largest(r).winner.id,"ev");
  assert.equal(largest(r).winner.share,60);
});
test("T07 T18 parent-exclusive and children form disjoint stack",()=>{
  const r=balance(inputs(8),[c("parent",5),c("child",2,"parent"),c("nested",1,"child")]);
  assert.deepEqual(r.allocations.map(c=>c.energy.value),[3,1,1]);assert.equal(r.unallocated.value,3);
  assert.throws(()=>balance(inputs(8),[c("a",2,"b"),c("b",1,"a")]),/cycle/);
  assert.throws(()=>balance(inputs(8),[c("a",2),c("a",1)]),/Duplicate/);
});
test("T10 T28 unknown root does not become zero or a certified winner",()=>{
  const r=balance(inputs(5),[c("known",1),{id:"unknown",energy:missing("unavailable")}]);
  assert.equal(r.unallocated.value,null);assert.equal(r.unresolved.value,4);assert.equal(largest(r).certain,false);
  assert.equal(largest(r).winner,null);assert.equal(largest(r).complete,false);
  const sourceMissing=balance({...inputs(5),solar:missing("unavailable")},[]);
  assert.equal(sourceMissing.household.value,null);
});
test("largest distinguishes a recorded leader, uncertainty and genuine ties",()=>{
 const r=balance(inputs(5),[{id:"a",energy:m(2,["freshness_unverified"])},{id:"b",energy:m(1)}]);
 assert.equal(largest(r).winner.id,"a");assert.equal(largest(r).complete,true);
 assert.equal(largest(r).certain,false);assert.deepEqual(largest(r).ties,[]);
 const tied=balance(inputs(5),[c("a",2),c("b",2)]);
 assert.deepEqual(largest(tied).ties,["b"]);assert.equal(largest(tied).certain,false);
 assert.equal(largest(balance(inputs(1),[c("a",2)])).winner,null);
});
test("T10 unknown child preserves known root residual but exposes unresolved attribution",()=>{
 const r=balance(inputs(8),[c("p",5),{id:"kid",parentId:"p",energy:missing("unavailable")}]);
 assert.equal(r.unallocated.value,3);assert.equal(r.unresolved.value,5);assert.equal(r.allocations[0].energy.value,null);
});
test("T19 significant negatives retained and rounding is not a clamp",()=>{
 const r=balance(inputs(1),[c("a",1.2)]);
 assert.ok(r.unallocated.value<0);assert.ok(r.issues.includes("negative_unallocated"));
 const small=balance(inputs(1),[c("a",1+1e-12)]);
 assert.ok(small.unallocated.value<0);assert.ok(small.issues.includes("within_tolerance"));
});
test("T23 per-battery directions preserve simultaneous charging/discharging",()=>{
 const r=batteryDirections([exact(100),exact(-40)]);
 assert.equal(r.charge.value,100);assert.equal(r.discharge.value,40);
});
test("T26 undefined percentage with zero household",()=>{
 const r=balance(inputs(),[c("a",0)]);assert.equal(r.allocations[0].share,null);assert.equal(largest(r).winner,null);
});
test("T33 numeric and unit trust boundaries",()=>{
 assert.equal(normalize(2,"MWh","energy").value,2000);
 assert.equal(normalize("1.5","kW","power").value,1500);
 for(const value of [""," ",true,null,"NaN","0x10",[],Infinity]) assert.equal(normalize(value,"kWh","energy").value,null);
 assert.equal(normalize(1,"W","energy").value,null);
});
const sample = (at,value,unit="kWh")=>({at,value,unit});
test("T11 T16 T29 counter boundaries and gaps",()=>{
 assert.equal(counterEnergy([sample(0,100),sample(60,101)],{start:0,end:60},60).value,1);
 const partial=counterEnergy([sample(0,100),sample(60,101)],{start:15,end:45},60);
 assert.equal(partial.value,0.5);assert.ok(partial.issues.includes("estimated_boundary"));assert.equal(partial.uncertainty,null);
 assert.equal(counterEnergy([sample(0,100),sample(60,2)],{start:0,end:60},60).value,null);
 assert.equal(counterEnergy([sample(0,1),sample(60,2)],{start:0,end:90},60).value,null);
 const gap=counterEnergy([sample(0,1),sample(120,3)],{start:0,end:120},60);
 assert.equal(gap.value,2);assert.ok(gap.issues.includes("sampling_gap"));
 assert.equal(counterEnergy([sample(0,1),sample(60,2000,"Wh")],{start:0,end:60},60).value,null);
});
test("T11 compiled reset-aware interval growth is not a raw lifetime subtraction",()=>{
 assert.equal(statisticsEnergy([{start:0,end:60,change:2}],{start:0,end:60}).value,2);
 assert.equal(statisticsEnergy([{start:0,end:60,change:-2}],{start:0,end:60}).value,null);
});
test("T14 T29 T35 absent/partial buckets never prorated as measured",()=>{
 assert.equal(statisticsEnergy([],{start:0,end:60}).value,null);
 assert.equal(statisticsEnergy([{start:0,end:60,change:2}],{start:15,end:60}).value,null);
});
test("T17 local DST calendar days versus elapsed rolling hour",()=>{
 const zone="Europe/Amsterdam";
 const spring=customDays("2026-03-29","2026-03-29",zone);
 const autumn=customDays("2026-10-25","2026-10-25",zone);
 assert.equal((spring.end-spring.start)/3600000,23);assert.equal((autumn.end-autumn.start)/3600000,25);
 assert.equal(rollingHour(autumn.end).end-rollingHour(autumn.end).start,3600000);
 const now=Date.parse("2026-11-28T22:30:00+01:00");
 assert.equal(new Date(period("last7",now,zone).start).toISOString(),"2026-11-21T23:00:00.000Z");
 assert.throws(()=>customDays("2026-02-30","2026-03-01",zone),/Invalid/);
});
test("T37 previous period suppresses impossible month endpoints",()=>{
 const now=Date.parse("2026-03-31T12:00:00+02:00"), zone="Europe/Amsterdam";
 assert.equal(previous("month",period("month",now,zone),zone),null);
});
test("T15 T31 late fetch cannot overwrite new selection",async()=>{
 const p=new PeriodController({start:0,end:10});let finish;
 const slow=p.select({start:10,end:20},()=>new Promise(r=>finish=r));
 assert.equal(await p.select({start:20,end:30},async()=>"new"),true);
 finish("old");assert.equal(await slow,false);assert.equal(p.result,"new");
});
test("T14 aggregate membership changes without fabricating pre-installation measurements",()=>{
 const a=balance(inputs(2),[]), b=balance(inputs(2),[c("new",1)]);
 const total=aggregate([{range:{start:0,end:1},result:a},{range:{start:1,end:2},result:b}],{start:0,end:2});
 assert.equal(total.household.value,4);assert.equal(total.unallocated.value,3);
 assert.equal(total.allocations[0].energy.value,1);assert.ok(total.allocations[0].energy.issues.includes("partial_measurement_period"));
 assert.throws(()=>aggregate([{range:{start:0,end:1},result:a}],{start:0,end:2}),/Incomplete/);
});
const config={gridImportEnergy:"sensor.grid_i",gridExportEnergy:"sensor.grid_e",solarEnergy:"sensor.solar",gridPower:"sensor.grid_w",solarPower:"sensor.solar_w",batteries:[]};
const binding={start:60,end:null,baselineAt:60,energyEntity:"sensor.dryer",energyRegistryId:"registry-dryer"};
const snapshot={revision:1,consumers:[{id:"dryer",name:"Droger",icon:"mdi:tumble-dryer",color:"#ff0000",bindings:[binding]}],sources:config,quality:{},observedFrom:0};
test("T08 T14 binding starts and source IDs are dynamic",()=>{
 assert.deepEqual(consumerInputs(snapshot,{start:0,end:60},{}),[]);
 assert.equal(consumerInputs(snapshot,{start:30,end:90},{})[0].energy.value,null);
 assert.ok(statisticIds(config,snapshot.consumers,{start:60,end:120}).includes("sensor.dryer"));
});
test("T30 live unchanged zero stays qualified, unavailable is null",()=>{
 assert.equal(liveReading({state:"0",attributes:{unit_of_measurement:"W"}}).value,0);
 assert.ok(liveReading({state:"0",attributes:{unit_of_measurement:"W"}}).issues.includes("freshness_unverified"));
 assert.equal(liveReading({state:"unavailable",attributes:{unit_of_measurement:"W"}}).value,null);
});
test("T33 native millisecond statistics and compressed-second history are distinguished",()=>{
 assert.equal(parseRows([{start:1000,end:2000,change:1}])[0].start,1000);
 assert.equal(parseHistory([{s:"1",lu:2,a:{unit_of_measurement:"kWh"}}],1000)[0].at,2000);
 assert.ok(parseHistory([{s:"1",lu:1,a:{unit_of_measurement:"kWh"}}],1000)[0].issues.includes("synthetic_start_snapshot"));
});
test("T16 synthetic boundary and old reporting prevent an unqualified winner",()=>{
 const source=inputs(2);
 for(const issue of ["synthetic_start_snapshot","sampling_gap","freshness_unverified","historically_unobserved"]){
  const r=balance(source,[{id:"a",energy:m(1,[issue],0)}]);assert.equal(largest(r).certain,false);
 }
});
test("T34 oversized statistics query is rejected before network access",()=>{
 const data=new NativeData({callWS(){throw new Error("should not be called");}});
 assert.throws(()=>data.statistics(["sensor.a"],{start:0,end:1000000000000},"5minute","Europe/Amsterdam"),/too large/);
});
test("T34 bounded shared request cache and retry after failure",async()=>{
 let calls=0,now=10000000,fail=false;
 const connection={async callWS(msg){calls++;if(fail) throw new Error("offline");return msg.type==="recorder/get_statistics_metadata"
 ? [{statistic_id:"sensor.a",has_sum:true,statistics_unit_of_measurement:"kWh",unit_class:"energy"}]
 : {"sensor.a":[{start:0,end:1000,change:1}]};}};
 const data=new NativeData(connection,()=>now);
 const args=[["sensor.a"],{start:0,end:1000},"hour","Europe/Amsterdam"];
 const [a,b]=await Promise.all([data.statistics(...args),data.statistics(...args)]);
 assert.equal(calls,2);assert.equal(a,b);
 now+=900001;fail=true;await assert.rejects(data.statistics(...args),/offline/);
 fail=false;assert.equal((await data.statistics(...args))["sensor.a"][0].change,1);
 await assert.rejects(data.counters(["sensor.a"],{start:0,end:7200001}),/bounded/);
});

