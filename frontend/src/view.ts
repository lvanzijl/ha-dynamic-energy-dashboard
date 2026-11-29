import { categoryEnergy, netBattery, netGrid, stackParts, visibleBalance, measuredBreakdown, type DashboardHistory } from './data/dashboard.ts';
import { live, liveSources, type HAState, type loadLatestRolling } from './data/pipeline.ts';
import { rank, sum, type Measure, type Sources } from './data/model.ts';
import type { Snapshot } from './data/ha.ts';
import { color, esc, energy, icon, num, pct, power, clock, date, issueText } from './format.ts';
import { chartSeries, consumerLegend } from './series.ts';
import { currentVehicle, type VehicleAttribution } from './data/vehicles.ts';

export interface ViewData {
  snapshot: Snapshot; history: DashboardHistory;
  previous: DashboardHistory | null; rolling: Awaited<ReturnType<typeof loadLatestRolling>> | null; zone: string;
  vehicles?: VehicleAttribution[];
}
export interface Equipment { soc: (string|null)[]; evStatus: string[] }
const tone = { solar:'#f5c65c',grid:'#71b7ec',battery:'#b69af7',home:'#8dd5c2',unallocated:chartSeries.__unallocated.color };
const seriesSwatch = (id: keyof typeof chartSeries) => `<i aria-hidden="true" class="swatch ${chartSeries[id].marker}" style="--tone:${chartSeries[id].color}"></i>`;
const seriesLabel = (id: keyof typeof chartSeries) => `<span class="muted" title="${esc(chartSeries[id].description)}">${seriesSwatch(id)} ${chartSeries[id].label}</span>`;
const empty = (text:string) => `<div class="empty">${icon('mdi:chart-box-outline')}<span>${esc(text)}</span></div>`;
const sourceRows = (flows:Sources|null):string => [
  ['Netafname',flows?.gridImport,'+'],['Zonneproductie',flows?.solar,'+'],['Batterij ontladen',flows?.batteryDischarge,'+'],
  ['Teruglevering',flows?.gridExport,'−'],['Batterij laden',flows?.batteryCharge,'−']
].map(([name,value,sign])=>`<div class="balance-line"><span>${sign} ${name}</span><span>${energy(value as Measure)}</span></div>`).join('');
function compare(current:Measure|undefined,old:Measure|undefined):string {
  if(current?.value===null||current?.value===undefined||!old||old.value===null||old.value<=0)return '';
  const delta=(current.value-old.value)/old.value*100;
  return `<div class="subtle">${delta>0?'+':''}${num(delta)}% t.o.v. vorige periode</div>`;
}
export function summaries(v:ViewData):string {
  const b=visibleBalance(v.history),f=v.history.result.totals.household.value===null?v.history.knownFlows:v.history.flows;
  const partial=v.history.coverage<1,subtitle=partial?'Subtotaal · bekende intervallen':'Geselecteerde periode';
  const comparable=v.history.numericalComplete&&v.previous?.numericalComplete;
  const old=comparable?v.previous!:null;
  const card=(name:string,ic:string,t:string,value:string,detail:string,extra='')=>`<section class="panel summary" style="--tone:${t}"><h2>${icon(ic)}${name}</h2><div class="value">${value}</div>${extra}<div class="detail">${detail}</div></section>`;
  return card('Huishoudelijk verbruik','mdi:home-lightning-bolt',tone.home,energy(b?.household),subtitle,old?compare(b?.household,old.result.totals.household):'')+
    card('Zonneproductie','mdi:solar-power',tone.solar,energy(f?.solar),subtitle,old?compare(f?.solar,old.flows.solar):'')+
    card('Netbalans','mdi:transmission-tower',tone.grid,energy(f?netGrid(f):null),f?`Afname ${num(f.gridImport.value)} · terug ${num(f.gridExport.value)} kWh`:'Onvolledige meetgegevens',old&&f?compare(netGrid(f),netGrid(old.flows)):'')+
    card('Thuisbatterijen','mdi:battery-charging',tone.battery,energy(f?netBattery(f):null),f?`Laden ${num(f.batteryCharge.value)} · ontladen ${num(f.batteryDischarge.value)} kWh`:'Onvolledige meetgegevens')+
    card('EV laden','mdi:ev-station','#38BDF8',energy(categoryEnergy(v.snapshot,b,'ev')),subtitle,old?compare(categoryEnergy(v.snapshot,b,'ev'),categoryEnergy(v.snapshot,old.result.totals,'ev')):'');
}
export function rollingView(v:ViewData):string {
  const r=v.rolling,winner=r?.largest.winner;
  const available=!winner&&!r?.largest.complete&&r?.history?measuredBreakdown(r.history).consumers.filter(c=>c.energy.value!==null&&c.energy.value>0).sort((a,b)=>b.energy.value!-a.energy.value!||a.id.localeCompare(b.id))[0]:null;
  const selected=winner??available,c=selected?v.snapshot.consumers.find(c=>c.id===selected.id):null;
  const window=r?.dataThrough?`Van ${date(r.range.start,v.zone,true)} tot ${date(r.range.end,v.zone,true)}`:'Geen volledig meetvenster beschikbaar';
  const lag=r?.dataThrough?`${Math.max(0,Math.round((r.requestedAt-r.range.end)/60000))} min achterstand`:'';
  const detail=winner?`${pct(winner.share)} van het huishouden in dit meetvenster${r?.largest.ties.length?' · gedeelde plaats':!r?.largest.certain?' · voorlopig':''}`:available?`Onvolledige vergelijking · ${measuredTime(available.measuredMs,r!.range.end-r!.range.start)} · een andere verbruiker kan hoger zijn`:r?.largest.complete?'Geen positief gemeten verbruik':r?.reason?'Geen recente energiestatistieken':'Onvoldoende meetgegevens';
  return `<header class="scope-head"><div><h2 id="rolling-heading">Laatste 60 minuten</h2><p class="scope-context">${esc(window)}</p></div><span class="muted">${esc(lag)}</span></header><section class="panel rolling-card" style="--tone:${c?color(c.color):'#aebacb'}"><div><h3>${icon(c?.icon??'mdi:clock-outline')}${available?'Hoogste gemeten verbruik':'Grootste gemeten verbruiker'}</h3><div class="leader-name">${esc(c?.name??(r?.largest.complete?'Geen verbruik gemeten':'Meetvenster onvolledig'))}</div></div><div class="value">${selected?energy(selected.energy):'—'}</div><p class="detail">${esc(detail)}</p></section>`;
}
const measuredTime=(known:number,total:number)=>total>3600000?`Meetdekking ${pct(known/total*100)}`:`Gemeten in ${num(known/60000)} van ${num(total/60000)} min`;
export function currentView():string {
  return `<section id="current-scope" class="scope-section" data-time-scope="live" aria-labelledby="live-heading" hidden><header class="scope-head"><div><h2 id="live-heading">Nu · live</h2><p class="scope-context" id="live-clock"></p></div></header><div class="live-layout"><section class="panel flow-panel"><div class="panel-head"><div><h3>Energiestromen</h3><p>Actueel vermogen · AC-meetgrens</p></div>${icon('mdi:lightning-bolt')}</div><div id="live-flow"></div></section><div class="equipment" id="equipment"></div></div></section>`;
}
export function historicalView(v:ViewData):string {
  const h=v.history,b=visibleBalance(h),breakdown=measuredBreakdown(h.result);
  const coverage=h.coverage<1?`Subtotaal · ${pct(h.coverage*100)} van de tijd meetbaar`:'Alle huishoudintervallen aanwezig';
  const issues=h.result.totals.issues;
  const f=h.result.totals.household.value===null?h.knownFlows:h.flows;
  const legend=consumerLegend(h,v.snapshot.consumers).map(c=>
    `<button data-consumer="${esc(c.id)}" aria-pressed="true" title="${esc(c.label)}${c.state?` · ${esc(c.state)}`:''}"><i aria-hidden="true" class="swatch" style="--tone:${c.color}"></i>${esc(c.label)}${c.state?`<small>(${esc(c.state)})</small>`:''}</button>`).join('');
  const stacks=h.result.bins.map(bin=>stackParts(bin.result));
  return `<section class="panel chart-panel"><div class="panel-head"><div><h2>Verbruik door de tijd</h2><p>${h.resolution==='15minute'?'15 minuten':h.resolution==='hour'?'Uurintervallen':'Dagintervallen'} · kWh per interval</p></div>
    <div class="controls" aria-label="Grafiekweergave"><button data-chart="bar" aria-pressed="true">Balken</button><button data-chart="area" aria-pressed="false">Vlakken</button><button data-chart="in" aria-label="Inzoomen">${icon('mdi:magnify-plus-outline')}</button><button data-chart="out" aria-label="Uitzoomen">${icon('mdi:magnify-minus-outline')}</button><button data-chart="reset" aria-label="Zoom herstellen">${icon('mdi:fit-to-screen-outline')}</button></div></div>
    <div class="chart-wrap"><canvas tabindex="0" role="img" aria-label="Gestapeld energieverbruik. Gebruik de pijltjestoetsen voor meetintervallen en Escape om details te sluiten."></canvas><div class="tooltip" hidden></div></div>
    <div class="legend" aria-label="Energiereeksen"><button data-chart="total" aria-pressed="true" title="${chartSeries.__total.description}">${seriesSwatch('__total')}${chartSeries.__total.label}</button>${legend}${stacks.some(parts=>parts?.some(p=>p.id==='__unallocated'&&p.value>0))?seriesLabel('__unallocated'):''}<span data-hidden-label hidden class="muted" title="${chartSeries.__hidden.description}">${seriesSwatch('__hidden')} ${chartSeries.__hidden.label}</span>${stacks.some(parts=>parts?.some(p=>p.id==='__unresolved'&&p.value>0))?seriesLabel('__unresolved'):''}</div>
    ${stacks.some(parts=>parts===null)?`<div class="chart-warning" role="note" title="${chartSeries.__incomplete.description}">${seriesSwatch('__incomplete')}${chartSeries.__incomplete.label} · rode markering, geen verbruik</div>`:''}
    <div class="chart-status">${esc(coverage)} · bijgewerkt t/m ${esc(date(h.range.end,v.zone,true))}</div></section>
    <div class="analysis"><section class="panel"><div class="panel-head"><div><h2>Energiebalans</h2><p>${h.coverage<1?'Bekende intervallen':'Geselecteerde periode'}</p></div></div><div class="balance-list">${sourceRows(f)}<div class="balance-line total"><span>Huishouden</span><span>${energy(b?.household)}</span></div></div>
    <details class="quality"><summary>Meetkwaliteit${issues.length?' · beperkt':''}</summary><p>${esc(issueText(issues)||'Geen geregistreerde onderbrekingen in deze periode.')}</p><p>Overig verbruik is het gemeten totaal min afzonderlijk gemeten verbruikers. Ontbreken verbruikersmetingen, dan blijft de verdeling onbekend. Een onderbreking wordt niet als nul verwerkt. Verbruik vóór plaatsing van een meter blijft onderdeel van overig verbruik.</p></details></section>
    <section class="panel"><div class="panel-head"><div><h2>Verdeling verbruik</h2><p>${h.coverage<1?'Bekende intervallen':'Geselecteerde periode'}</p></div></div>${breakdown.parts?donut(v,breakdown)+(breakdown.issues.some(i=>['negative_unallocated','negative_household','children_exceed_parent','inconsistent_partition'].includes(i))?'<p class="warning">Afwijkende intervallen · zie meetkwaliteit.</p>':''):empty('Verdeling onvolledig door ontbrekende of tegenstrijdige metingen.')}</section>
    <section class="panel rank-panel"><div class="panel-head"><div><h2>Gemeten verbruikers</h2><p>${h.coverage<1?'Bekende intervallen':'Geselecteerde periode'} · aflopend gemeten verbruik</p></div><span class="muted">${v.snapshot.consumers.length} geregistreerd</span></div>${ranking(v,breakdown)}</section></div>
    <div id="vehicle-analysis">${vehicleView(v)}</div>`;
}
export function vehicleView(v:ViewData):string {
  if(!v.vehicles?.length)return '';
  return v.vehicles.map(data=>`<section class="panel vehicle-panel"><div class="panel-head"><div><h2>EV-verbruik per auto</h2><p>${data.complete?'Geselecteerde periode':'Subtotaal · bekende EV-intervallen'} · toewijzing via laadpas</p></div><span class="muted">EV-totaal ${energy(data.total)}</span></div><div class="vehicle-breakdown">${data.profiles.map(p=>`<div><span>${icon('mdi:car')}${esc(p.name)}</span><strong>${energy(data.totals[p.id])}</strong></div>`).join('')}<div><span>${icon('mdi:car-question')}Auto onbekend</span><strong>${energy(data.unknown)}</strong></div></div>${!data.available?'<p class="warning">Autoherkenning niet beschikbaar.</p>':''}${data.unknown.value!==null&&data.unknown.value>0?'<p class="muted">Onbekende pas of niet eenduidig meetinterval.</p>':''}</section>`).join('');
}
function donut(v:ViewData,b:ReturnType<typeof measuredBreakdown>):string {
  const total=b.total.value!;
  const entries=b.parts!.filter(p=>p.value>0).map(p=>({name:p.id==='__unresolved'?chartSeries.__unresolved.label:p.id==='__unallocated'?chartSeries.__unallocated.label:v.snapshot.consumers.find(c=>c.id===p.id)?.name??'Onbekend',
    tone:p.id==='__unresolved'?chartSeries.__unresolved.color:p.id==='__unallocated'?tone.unallocated:color(v.snapshot.consumers.find(c=>c.id===p.id)?.color??'#aebacb'),unknown:p.id==='__unresolved',value:p.value}));
  let offset=0;const circles=entries.map(p=>{const size=total>0?p.value/total*100:0;const circle=`<circle cx="100" cy="100" r="72" fill="none" stroke="${p.unknown?'url(#distribution-unknown)':p.tone}" stroke-width="24" pathLength="100" stroke-dasharray="${size} ${100-size}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)"><title>${esc(p.name)}: ${num(p.value)} kWh · ${pct(size)}</title></circle>`;offset+=size;return circle;}).join('');
  return `<div class="donut-area"><svg viewBox="0 0 200 200" role="img" aria-label="Verdeling totaal ${num(total)} kilowattuur"><defs><pattern id="distribution-unknown" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="${chartSeries.__unresolved.color}"/><path d="M0 0L6 6" stroke="#5b4830" stroke-width="2"/></pattern></defs><circle cx="100" cy="100" r="72" fill="none" stroke="#303845" stroke-width="24"/>${circles}<text x="100" y="98" text-anchor="middle" fill="#edf2f7" font-size="23" font-weight="600">${num(total)}</text><text x="100" y="120" text-anchor="middle" fill="#aebacb" font-size="12">kWh totaal</text></svg><div class="distribution-list">${entries.map(p=>`<div><div class="name" title="${esc(p.name)}"><i class="swatch ${p.unknown?'hatch':''}" style="--tone:${p.tone}"></i> ${esc(p.name)}</div><div class="amount">${num(p.value)} kWh · ${pct(total>0?p.value/total*100:null)}</div></div>`).join('')||'<p class="muted">Geen verbruik gemeten.</p>'}</div></div>`;
}
function ranking(v:ViewData,b:ReturnType<typeof measuredBreakdown>):string {
  const negatives=v.history.result.bins.flatMap(bin=>bin.result.unallocated.value!==null&&bin.result.unallocated.value<0?[bin.result.unallocated]:[]);
  const ranked=[...b.consumers].sort((a,b)=>(b.energy.value??-Infinity)-(a.energy.value??-Infinity)||a.id.localeCompare(b.id)),largest=ranked[0]?.energy.value??0;
  const items=ranked.map(a=>{const c=v.snapshot.consumers.find(c=>c.id===a.id);const partial=a.measuredMs<a.activeMs;
    return `<div style="--tone:${color(c?.color??'#aebacb')}"><div class="rank-head">${icon(c?.icon??'mdi:power-plug')}<span class="name" title="${esc(c?.name??a.id)}">${esc(c?.name??a.id)}</span><span class="amount">${energy(a.energy)}</span></div><div class="rank-meta"><span>${a.energy.value===null?'Geen bruikbare metingen':partial?measuredTime(a.measuredMs,a.activeMs):a.activeMs<v.history.range.end-v.history.range.start?'Vanaf meetstart':'Gemeten aandeel'}</span><span>${pct(a.share)}</span></div><div class="bar"><span style="width:${a.energy.value!==null&&largest>0?Math.min(100,Math.max(0,a.energy.value/largest*100)):0}%"></span></div></div>`;
  }).join('');
  const inactive=v.snapshot.consumers.filter(c=>!b.consumers.some(a=>a.id===c.id));
  return `<div class="ranking">${items||'<p class="muted">Geen verbruikers gemeten in deze periode.</p>'}${inactive.map(c=>`<div class="muted">${esc(c.name)} · ${c.bindings.some(binding=>binding.start<v.history.range.end&&(binding.end===null||binding.end>v.history.range.start))?'geen bruikbaar interval':'buiten meetperiode'}</div>`).join('')}</div><div class="balance-line residual"><span><i class="swatch" style="--tone:${tone.unallocated}"></i> ${chartSeries.__unallocated.label}${b.unallocatedMs<b.coveredMs?' · bekend subtotaal':''}</span><span>${energy(b.unallocated)}</span></div>${negatives.length?`<p class="warning">Negatief restant in meetintervallen: ${energy(sum(negatives))} · meetbalans controleren.</p>`:b.issues.includes('negative_unallocated')?'<p class="warning">Negatief restant: meetbalans controleren.</p>':''}`;
}
export function liveView(v:ViewData,states:Record<string,HAState|undefined>,at:number):string {
  const b=live(v.snapshot,states,at),s=liveSources(v.snapshot,states,at);
  const node=(x:number,y:number,label:string,value:string,t:string)=>`<g><rect x="${x-48}" y="${y-26}" width="96" height="52" rx="10" fill="#222e3b" stroke="#405368"/><text x="${x}" y="${y-5}" text-anchor="middle" fill="#c6d0dd" font-size="11">${esc(label)}</text><text x="${x}" y="${y+14}" text-anchor="middle" fill="${t}" font-size="13" font-weight="600">${esc(value)}</text></g>`;
  const arrow=(path:string,t:string,m:Measure)=>`<path d="${path}" fill="none" stroke="${m.value===null?'#5c6571':m.value>0?t:'#364454'}" stroke-width="${m.value&&m.value>0?2.5:1}" ${m.value===null?'stroke-dasharray="4 4"':''} marker-end="url(#${m.value===null?'unknown':t.slice(1)})"/>`;
  const markers=[...Object.values(tone),'#5c6571'].map(t=>`<marker id="${t==='#5c6571'?'unknown':t.slice(1)}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${t}"/></marker>`).join('');
  const top=rank(b).slice(0,4),other=rank(b).slice(4);const list=(name:string,value:string,t:string)=>`<div class="row"><span><i class="swatch" style="--tone:${t}"></i> ${esc(name)}</span><strong>${esc(value)}</strong></div>`;
  return `<div class="flow-content"><div><svg viewBox="0 0 360 225" role="img" aria-label="Live energiestromen: huishouden ${esc(power(b.household))}"><defs>${markers}</defs>
    ${arrow('M180 59 V91',tone.solar,s.solar)}${arrow('M101 112 H126',tone.grid,s.gridImport)}${arrow('M126 130 H101',tone.grid,s.gridExport)}${arrow('M234 112 H259',tone.battery,s.batteryCharge)}${arrow('M259 130 H234',tone.battery,s.batteryDischarge)}
    ${node(180,32,'Zon',power(s.solar),tone.solar)}${node(52,121,'Elektriciteitsnet',power(netGrid(s)),tone.grid)}${node(180,121,'Huishouden',power(b.household),tone.home)}${node(308,121,'Batterijen',power(netBattery(s)),tone.battery)}
    <text x="180" y="180" text-anchor="middle" fill="#aebacb" font-size="10">Net: afname ${esc(power(s.gridImport))} · terug ${esc(power(s.gridExport))}</text><text x="180" y="198" text-anchor="middle" fill="#aebacb" font-size="10">Batterij: laden ${esc(power(s.batteryCharge))} · ontladen ${esc(power(s.batteryDischarge))}</text><text x="180" y="217" text-anchor="middle" fill="#aebacb" font-size="10">${esc(clock(at,v.zone))} · actuele sensorstanden</text></svg></div><div class="flow-consumers"><p class="muted">Binnen het huishouden</p>${top.map(a=>{const c=v.snapshot.consumers.find(c=>c.id===a.id);return list(c?.name??a.id,power(a.energy),color(c?.color??'#aebacb'));}).join('')}${other.length?list(`Overige gemeten (${other.length})`,power(sum(other.map(a=>a.energy))),'#536b7e'):''}${b.allocations.filter(a=>a.energy.value===null).map(a=>list(v.snapshot.consumers.find(c=>c.id===a.id)?.name??a.id,'Onbekend','#aebacb')).join('')}${list(chartSeries.__unallocated.label,power(b.unallocated),tone.unallocated)}${b.issues.some(i=>['negative_unallocated','negative_household','children_exceed_parent'].includes(i))?'<p class="warning">Meetbalans wijkt af.</p>':''}</div></div>`;
}
export function equipmentView(v:ViewData,states:Record<string,HAState|undefined>,at:number,equipment:Equipment):string {
  const b=live(v.snapshot,states,at),f=liveSources(v.snapshot,states,at),ev=categoryEnergy(v.snapshot,b,'ev');
  const card=(label:string,ic:string,t:string,value:string,detail:string,extra='')=>`<section class="panel" style="--tone:${t}"><div class="status-title">${icon(ic)}<h3>${label}</h3></div><div class="equipment-value">${esc(value)}</div>${extra}<div class="equipment-details">${detail}</div></section>`;
  const soc=equipment.soc.map((id,i)=>{const state=id?states[id]:undefined;const n=state&&state.state!==''&&state.attributes.unit_of_measurement==='%'&&Number.isFinite(Number(state.state))?Number(state.state):null;return `<span>Batterij ${i+1}: ${n!==null&&n>=0&&n<=100?num(n)+'%':'onbekend'}</span>`;}).join('');
  const translations:Record<string,string>={suspended:'Laden onderbroken',charging:'Aan het laden',error:'Foutmelding',fault:'Storing',invalid:'Ongeldige status',no_ev_connected:'Geen auto aangesloten'};
  const status=equipment.evStatus.map(id=>states[id]?.state).filter(s=>typeof s==='string'&&!['unknown','unavailable'].includes(s as string)).map(s=>translations[String(s)]??String(s));
  const noVehicle=equipment.evStatus.some(id=>states[id]?.state==='no_ev_connected');
  const vehicleNames=(v.vehicles??[]).map(data=>currentVehicle(data,at));
  const vehicleLabel=v.vehicles?.length&&!noVehicle?`<p class="vehicle-current">${icon('mdi:car')} Huidige sessie: ${esc(vehicleNames.filter(Boolean).join(' · ')||'Auto onbekend')}</p>`:'';
  return card('Zonnepanelen','mdi:solar-power',tone.solar,power(f.solar),'<span>Eigen Enphase-meting</span>')+
    card('Thuisbatterijen','mdi:battery-charging',tone.battery,power(netBattery(f)),`<span>Laden ${esc(power(f.batteryCharge))}</span><span>Ontladen ${esc(power(f.batteryDischarge))}</span>`,`<div class="soc">${soc||'<span>Laadtoestand onbekend</span>'}</div>`)+
    card('Peblar laadpaal','mdi:ev-station','#38BDF8',power(ev),'<span>Onderdeel huishouden</span>',vehicleLabel+(status.length?`<p class="muted">${esc(status.join(' · '))}</p>`:''));
}
