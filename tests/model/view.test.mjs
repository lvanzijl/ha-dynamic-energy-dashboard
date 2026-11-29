import test from 'node:test';
import assert from 'node:assert/strict';
import { summaries, historicalView, equipmentView } from '../../frontend/src/view.ts';
import { balance, measure } from '../../frontend/src/data/model.ts';
import { num } from '../../frontend/src/format.ts';
const consumer={id:'c',name:'<img src=x onerror=alert(1)>',color:'#38BDF8',icon:'mdi:power-plug',category:'ev',bindings:[]};
const sources={gridImport:measure(10),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)};
const result=balance(sources,[{id:'c',energy:measure(4)}]);
const range={start:1795906800000,end:1795910400000};
const history={range,resolution:'hour',result:{requested:range,bins:[{range,result}],totals:result,knownSubtotal:result,complete:true,missing:[]},flows:sources,knownFlows:sources,binFlows:[sources],numericalComplete:true,coverage:1};
const v={snapshot:{revision:1,consumers:[consumer],sources:{gridImportEnergy:'sensor.gi',gridExportEnergy:'sensor.ge',solarEnergy:'sensor.pv',gridPower:'sensor.gw',solarPower:'sensor.pw',batteries:[]},quality:{},observedFrom:0},history,previous:null,day:history,rolling:null,zone:'Europe/Amsterdam'};
test('consumer metadata is escaped in chart, ranking and distribution; no executable markup',()=>{
 const html=historicalView(v);assert.ok(!html.includes('<img'));assert.ok(html.includes('&lt;img'));
 assert.ok(html.includes('data-consumer="c"'));assert.ok(html.includes('Overig verbruik'));
});
test('incomplete energy never becomes a zero donut or full-period total',()=>{
 const broken={...result,household:measure(null,['missing_interval']),unallocated:measure(null),issues:['missing_interval']};
 const h={...history,result:{...history.result,totals:broken,knownSubtotal:null,missing:[range]},coverage:0,numericalComplete:false};
 assert.ok(summaries({...v,history:h}).includes('Subtotaal'));
 assert.ok(historicalView({...v,history:h}).includes('Verdeling onvolledig'));
 assert.ok(!historicalView({...v,history:h}).includes('kWh totaal</text>'));
});
test('last-hour summary does not borrow selected historical ranking and includes its independent endpoint',()=>{
 const rolling={requestedAt:range.end+120000,range,dataThrough:range.end,lagMs:120000,largest:{winner:result.allocations[0],certain:false,ties:[],complete:true}};
 const html=summaries({...v,rolling});assert.ok(html.includes('2 min achterstand'));assert.ok(html.includes('voorlopig'));assert.ok(html.includes('40% van huishouden'));
});
test('optional battery slots preserve identity when only second SoC is readable',()=>{
 const html=equipmentView(v,{'sensor.soc2':{state:'58',attributes:{unit_of_measurement:'%'}}},range.end,{soc:[null,'sensor.soc2'],evStatus:[]});
 assert.ok(html.includes('Batterij 1: onbekend'));assert.ok(html.includes('Batterij 2: 58%'));
});
test('one Wh-scale recorded energy is not displayed as zero kWh',()=>{
 assert.equal(num(.003),'0,003');assert.equal(num(.001),'0,001');assert.equal(num(0),'0');
});
test('coherent period donut retains a visible warning for inconsistent subintervals',()=>{
 const flagged={...result,issues:['negative_unallocated']};
 const h={...history,result:{...history.result,totals:flagged}};
 const html=historicalView({...v,history:h});
 assert.ok(html.includes('kWh totaal</text>'));assert.ok(html.includes('Afwijkende intervallen'));
});
test('a newly installed meter without usable selected subtotal is distinguished from a pre-install period',()=>{
 const r={...result,allocations:[]},h={...history,result:{...history.result,totals:r}};
 const c={...consumer,bindings:[{start:range.start,end:null}]};
 assert.ok(historicalView({...v,history:h,snapshot:{...v.snapshot,consumers:[c]}}).includes('geen bruikbaar interval'));
 const later={...c,bindings:[{start:range.end+1,end:null}]};
 assert.ok(historicalView({...v,history:h,snapshot:{...v.snapshot,consumers:[later]}}).includes('buiten meetperiode'));
});
