import test from 'node:test';
import assert from 'node:assert/strict';
import { summaries, historicalView, equipmentView, rollingView, currentView } from '../../frontend/src/view.ts';
import { balance, measure, combineResults } from '../../frontend/src/data/model.ts';
import { num, periodContext } from '../../frontend/src/format.ts';
import {customDays,period} from '../../frontend/src/data/periods.ts';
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
 const h={...history,result:{...history.result,bins:[{range,result:broken}],totals:broken,knownSubtotal:null,missing:[range]},coverage:0,numericalComplete:false};
 assert.ok(summaries({...v,history:h}).includes('Subtotaal'));
 assert.ok(historicalView({...v,history:h}).includes('Verdeling onvolledig'));
 assert.ok(!historicalView({...v,history:h}).includes('kWh totaal</text>'));
});
test('last-hour view is independent of historical summaries and includes its own endpoint',()=>{
 const rolling={requestedAt:range.end+120000,range,dataThrough:range.end,lagMs:120000,largest:{winner:result.allocations[0],certain:false,ties:[],complete:true}};
 const html=rollingView({...v,rolling});assert.ok(html.includes('2 min achterstand'));assert.ok(html.includes('voorlopig'));assert.ok(html.includes('40% van het huishouden in dit meetvenster'));
 assert.ok(!summaries({...v,rolling}).includes('Grootste'));assert.ok(!historicalView(v).includes('id="live-flow"'));
});
test('live equipment does not borrow any historical or Today energy totals',()=>{
 const states={'sensor.gw':{state:'120',attributes:{unit_of_measurement:'W'}},'sensor.pw':{state:'70',attributes:{unit_of_measurement:'W'}}};
 const a=equipmentView(v,states,range.end,{soc:[],evStatus:[]});
 const b=equipmentView({...v,history:{...history,flows:{...sources,solar:measure(999)}}},states,range.end,{soc:[],evStatus:[]});
 assert.equal(a,b);assert.ok(!a.includes('kWh'));assert.ok(!a.includes('Vandaag'));assert.ok(a.includes('70 W'));
 assert.ok(currentView().includes('data-time-scope="live"'));assert.ok(!currentView().includes('kWh'));
});
test('historical date headings distinguish Yesterday from a range including Today',()=>{
 const now=Date.parse('2026-11-29T17:00:00+01:00'),zone='Europe/Amsterdam';
 const yesterday=periodContext('yesterday',period('yesterday',now,zone),zone,now);
 assert.equal(yesterday.name,'Gisteren');assert.equal(yesterday.days,'28 november 2026');assert.ok(!yesterday.bounds.includes('Inclusief vandaag'));
 const week=periodContext('last7',period('last7',now,zone),zone,now);
 assert.equal(week.days,'23 november 2026 – 29 november 2026');assert.ok(week.bounds.includes('Inclusief vandaag'));
 assert.ok(week.bounds.includes('17:00'));
});
test('a single custom DST day keeps its day label and both real boundary offsets',()=>{
 const zone='Europe/Amsterdam',r=customDays('2026-10-25','2026-10-25',zone);
 const p=periodContext('custom',r,zone,Date.parse('2026-11-29T12:00:00Z'));
 assert.equal(p.days,'25 oktober 2026');assert.equal(r.end-r.start,25*3600000);assert.ok(p.bounds.includes('GMT+2'));assert.ok(p.bounds.includes('GMT+1'));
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
 const r={...result,allocations:[]},h={...history,result:{...history.result,bins:[{range,result:r}],totals:r}};
 const c={...consumer,bindings:[{start:range.start,end:null}]};
 assert.ok(historicalView({...v,history:h,snapshot:{...v.snapshot,consumers:[c]}}).includes('geen bruikbaar interval'));
 const later={...c,bindings:[{start:range.end+1,end:null}]};
 assert.ok(historicalView({...v,history:h,snapshot:{...v.snapshot,consumers:[later]}}).includes('buiten meetperiode'));
});

function interrupted(){
 const mid=(range.start+range.end)/2;
 const missing=balance(sources,[{id:'c',energy:measure(null,['unavailable'])}]);
 const bins=[{range:{start:range.start,end:mid},result},{range:{start:mid,end:range.end},result:missing}];
 const totals=combineResults(bins.map(b=>b.result));
 return {...history,result:{...history.result,bins,totals,knownSubtotal:totals,complete:false},numericalComplete:false};
}
test('one consumer gap retains its known energy in ranking and a coherent unknown slice in distribution',()=>{
 const html=historicalView({...v,history:interrupted()});
 assert.ok(html.includes('class="donut-area"'),'usable distribution should remain visible');
 const ranking=html.slice(html.indexOf('class="ranking"'));
 assert.ok(ranking.includes('4 <small>kWh</small>'),'known consumer subtotal should remain visible');
 assert.ok(ranking.includes('30 van 60 min'),'missing half must be qualified');
 assert.ok(html.includes('Verdeling onbekend'));assert.ok(html.includes('20</text>'));
});
test('partial rolling leader is labelled as an incomplete comparison without a full-hour percentage',()=>{
 const h=interrupted();
 const rolling={requestedAt:range.end+120000,range,dataThrough:range.end,lagMs:120000,result:h.result.totals,history:h.result,largest:{winner:null,certain:false,ties:[],complete:false}};
 const html=rollingView({...v,rolling});
 assert.ok(html.includes('Hoogste gemeten verbruik'));assert.ok(html.includes('4 <small>kWh</small>'));
 assert.ok(html.includes('30 van 60 min'));assert.ok(html.includes('Onvolledige vergelijking'));
 assert.ok(!html.includes('% van het huishouden'));
});
