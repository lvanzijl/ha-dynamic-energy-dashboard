import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSeries, consumerLegend, seriesStyle } from '../../frontend/src/series.ts';
import { HistoryChart } from '../../frontend/src/chart.ts';
import { historicalView } from '../../frontend/src/view.ts';
import { balance, measure, combineResults } from '../../frontend/src/data/model.ts';

const consumers=[{id:'a',name:'Appliance',color:'#34D399',bindings:[]},{id:'b',name:'Second',color:'#F472B6',bindings:[]}];
const flows={gridImport:measure(10),gridExport:measure(0),solar:measure(0),batteryCharge:measure(0),batteryDischarge:measure(0)};
const range={start:0,end:900000};
const result=balance(flows,[{id:'a',energy:measure(3)},{id:'b',energy:measure(0)}]);
const history=results=>({range:{start:0,end:results.length*900000},resolution:'15minute',coverage:1,flows,knownFlows:flows,binFlows:results.map(()=>flows),result:{requested:{start:0,end:results.length*900000},bins:results.map((result,i)=>({range:{start:i*900000,end:(i+1)*900000},result})),totals:combineResults(results),knownSubtotal:results[0]}});
const view=h=>({history:h,snapshot:{consumers},zone:'UTC'});

test('legend omits accepted partial-history suffix while preserving zero, unknown and unrenderable states',()=>{
 assert.equal(consumerLegend(history([result]),consumers)[1].state,'0 kWh');
 const unknown=balance(flows,[{id:'a',energy:measure(null)}]);
 assert.equal(consumerLegend(history([unknown]),consumers)[0].state,'onbekend');
 assert.equal(consumerLegend(history([result,unknown]),consumers)[0].state,'');
 assert.equal(unknown.allocations[0].energy.value,null);
 const invalid=balance({...flows,gridImport:measure(1)},[{id:'a',energy:measure(3)}]);
 assert.equal(consumerLegend(history([invalid]),consumers)[0].state,'niet tekenbaar');
 assert.equal(consumerLegend(history([result]),[...consumers,{id:'future',bindings:[]}]).length,2);
 assert.equal(result.allocations[1].energy.value,0);
});

test('total has a line legend toggle; quality warning is distinct from stacked attribution',()=>{
 const unknown=balance(flows,[{id:'a',energy:measure(null)}]);
 const invalid=balance({...flows,gridImport:measure(null)},[]);
 const html=historicalView(view(history([result,unknown,invalid])));
 assert.equal((html.match(/data-chart="total"/g)||[]).length,1);
 assert.ok(html.includes(`class="swatch line" style="--tone:${chartSeries.__total.color}"`));
 assert.ok(html.includes('Totaal huishouden'));
 assert.ok(html.includes('(0 kWh)'));
 assert.ok(html.includes('Verdeling onbekend'));
 assert.ok(html.includes('Overig verbruik'));
 assert.ok(html.includes('rode markering, geen verbruik'));
 assert.ok(html.includes(`class="swatch warning" style="--tone:${chartSeries.__incomplete.color}"`));
 assert.notEqual(chartSeries.__unresolved.color,chartSeries.__incomplete.color);
 assert.ok(!/Niet toegewezen|Onbekend verdeeld|Onvolledig interval/.test(html));
});

test('actual canvas drawing uses the same consumer and special colours as legend metadata',()=>{
 const originalObserver=globalThis.ResizeObserver,originalRatio=globalThis.devicePixelRatio;
 globalThis.ResizeObserver=class{observe(){}disconnect(){}};globalThis.devicePixelRatio=1;
 try{
  const fills=[],strokes=[];
  const ctx={scale(){},beginPath(){},moveTo(){},lineTo(){},fillText(){},save(){},restore(){},rect(){},clip(){},
   fillRect(x,y,w,h){if(h>0)fills.push(this.fillStyle);},stroke(){strokes.push(this.strokeStyle);}};
  const canvas={getBoundingClientRect:()=>({width:600,height:300}),getContext:()=>ctx,setAttribute(){}};
  const unknown=balance(flows,[{id:'a',energy:measure(null)}]);
  const invalid=balance({...flows,gridImport:measure(null)},[]);
  const chart=new HistoryChart(canvas,{hidden:true,dataset:{}},history([result,unknown,invalid]),consumers,'UTC');
  assert.ok(fills.includes(seriesStyle('a',consumers).color));
  assert.ok(!fills.includes(seriesStyle('b',consumers).color));
  assert.ok(fills.includes(chartSeries.__unallocated.color));
  assert.ok(fills.includes(chartSeries.__unresolved.color));
  assert.ok(strokes.includes(chartSeries.__incomplete.color));
  assert.ok(strokes.includes(chartSeries.__total.color));
  chart.toggle('b');assert.equal(chart.hasHiddenEnergy,false);
  chart.toggle('a');assert.equal(chart.hasHiddenEnergy,true);
  assert.ok(fills.includes(chartSeries.__hidden.color));
  chart.destroy();
 }finally{globalThis.ResizeObserver=originalObserver;globalThis.devicePixelRatio=originalRatio;}
});
