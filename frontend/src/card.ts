import { NativeData, type Connection, type Snapshot } from './data/ha.ts';
import { closedRange, loadDashboardHistory, resolutionFor, type DashboardHistory } from './data/dashboard.ts';
import { loadLatestRolling, type HAState } from './data/pipeline.ts';
import { customDays, period, previous, type Preset } from './data/periods.ts';
import type { Range } from './data/model.ts';
import { HistoryChart } from './chart.ts';
import { summaries, historicalView, liveView, equipmentView, vehicleView, rollingView, currentView, type ViewData, type Equipment } from './view.ts';
import { loadVehicleAttributions } from './data/vehicles.ts';
import { styles } from './styles.ts';
import { esc, date, periodContext } from './format.ts';

interface Hass extends Connection { states:Record<string,HAState|undefined>; config:{time_zone:string} }
interface CardConfig { type:string; entry_id:string }
interface Entity { entity_id:string; device_id:string|null; disabled_by:string|null; original_device_class?:string|null }
const presets: [Preset|string,string][]=[['today','Vandaag'],['yesterday','Gisteren'],['last7','7 dagen'],['last30','30 dagen'],['month','Deze maand'],['year','Dit jaar'],['custom','Datumbereik']];

export class DynamicEnergyDashboard extends HTMLElement {
  private root:ShadowRoot;private config?:CardConfig;private currentHass?:Hass;private native?:NativeData;
  private view?:ViewData;private chart?:HistoryChart;private timer?:ReturnType<typeof setInterval>;private frame=0;
  private generation=0;private busy=false;private visible=true;private observer?:IntersectionObserver;
  private selection:Preset|'custom'='today';private custom?:Range;private equipment:Equipment={soc:[],evStatus:[]};
  private auxLoaded=false;private lastLive=0;private lastKey='';private connected=false;
  constructor(){super();this.root=this.attachShadow({mode:'open'});this.root.addEventListener('click',e=>this.handleClick(e));}
  setConfig(config:CardConfig){if(!/^[A-Za-z0-9_-]+$/.test(config.entry_id??''))throw new Error('De centrale energie-integratie ontbreekt.');this.config=config;if(this.connected){this.lastKey='';void this.refresh(true);}}
  set hass(value:Hass){const first=!this.currentHass;this.currentHass=value;if(!this.native)this.native=new NativeData(value);
    if(this.connected&&first)void this.refresh(true);else this.queueLive();}
  getCardSize(){return 15;}
  connectedCallback(){this.connected=true;this.shell();this.observer=new IntersectionObserver(entries=>{const was=this.visible;this.visible=!!entries[0]?.isIntersecting;if(this.visible&&!was)void this.refresh();});this.observer.observe(this);
    document.addEventListener('visibilitychange',this.visibility);this.timer=setInterval(()=>{if(!document.hidden&&this.visible)void this.refresh();},60_000);if(this.currentHass)void this.refresh(true);}
  disconnectedCallback(){this.connected=false;++this.generation;clearInterval(this.timer);cancelAnimationFrame(this.frame);this.observer?.disconnect();this.chart?.destroy();document.removeEventListener('visibilitychange',this.visibility);}
  private visibility=()=>{if(!document.hidden&&this.visible)void this.refresh();};
  private shell(){this.root.innerHTML=`<style>${styles}</style><main class="page"><header class="page-heading"><h1>Energieoverzicht</h1><p class="muted">Huishouden, opwek en opslag</p></header><section class="scope-section history-scope" data-time-scope="history" aria-labelledby="history-heading"><header class="scope-head"><div><h2 id="history-heading">Historie <span id="period-name">· Vandaag</span></h2><p class="scope-range" id="period-days"></p><p class="scope-context" id="period-label"></p></div><nav class="periods" aria-label="Historische periode">${presets.map(([id,label])=>`<button data-period="${id}" aria-pressed="${id===this.selection}">${label}</button>`).join('')}</nav></header><form class="dates" hidden><label>Van<input type="date" name="first" required></label><label>Tot en met<input type="date" name="last" required></label><button type="submit">Toepassen</button><button type="button" data-cancel>Annuleren</button><span class="warning" id="date-error" role="alert"></span></form><div id="error" role="status"></div><div class="summaries" id="summaries"></div><div id="historical" class="historical-content"></div></section>${currentView()}<section class="scope-section" data-time-scope="rolling" id="rolling-scope" aria-labelledby="rolling-heading" hidden><div id="rolling"></div></section><footer class="footnote" id="time-zone"></footer><span class="sr-only" id="announcement" aria-live="polite"></span></main>`;
    this.root.querySelector('form')!.addEventListener('submit',e=>this.submit(e));this.loading();}
  private loading(){this.chart?.destroy();this.chart=undefined;this.root.querySelector('#summaries')!.innerHTML=Array.from({length:5},()=>`<div class="panel summary" aria-hidden="true"><div class="skeleton"></div><div class="skeleton big"></div><div class="skeleton"></div></div>`).join('');this.root.querySelector('#historical')!.innerHTML='<section class="panel"><div class="empty">Meetgegevens laden…</div></section>';this.root.querySelector('#announcement')!.textContent='Meetgegevens laden';}
  private handleClick(e:Event){const target=(e.target as HTMLElement).closest('button');if(!target)return;
    if(target.dataset.period){const choice=target.dataset.period as Preset|'custom';const form=this.root.querySelector('form')!;
      if(choice==='custom'){form.hidden=!form.hidden;if(!form.hidden){const inputs=form.querySelectorAll('input');const today=new Intl.DateTimeFormat('en-CA',{timeZone:this.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.now());
        inputs.forEach(input=>{input.max=today;if(!input.value)input.value=today;});inputs[0]!.focus();}return;}
      this.selection=choice;form.hidden=true;this.selectButtons();this.view=undefined;void this.refresh(true);return;}
    if(target.hasAttribute('data-cancel')){this.root.querySelector('form')!.hidden=true;return;}
    if(target.hasAttribute('data-retry')){void this.refresh(true);return;}
    if(target.hasAttribute('data-close-tooltip')){this.chart?.close();return;}
    if(target.dataset.consumer&&this.chart){this.chart.toggle(target.dataset.consumer);target.setAttribute('aria-pressed',String(!this.chart.hidden.has(target.dataset.consumer)));const label=this.root.querySelector<HTMLElement>('[data-hidden-label]');if(label)label.hidden=!this.chart.hasHiddenEnergy;return;}
    if(target.dataset.chart&&this.chart){const mode=target.dataset.chart;
      if(mode==='bar'||mode==='area'){this.chart.mode=mode;this.root.querySelectorAll('[data-chart="bar"],[data-chart="area"]').forEach(b=>b.setAttribute('aria-pressed',String((b as HTMLElement).dataset.chart===mode)));this.chart.draw();}
      else if(mode==='total'){this.chart.totalLine=!this.chart.totalLine;target.setAttribute('aria-pressed',String(this.chart.totalLine));this.chart.draw();}
      else this.chart.zoom(mode==='in'?1:mode==='out'?-1:0);}
  }
  private submit(e:Event){e.preventDefault();const form=e.target as HTMLFormElement,values=new FormData(form);
    try {const target=customDays(String(values.get('first')),String(values.get('last')),this.zone);this.custom=closedRange(target,Date.now());this.selection='custom';form.hidden=true;this.selectButtons();this.view=undefined;void this.refresh(true);}
    catch {this.root.querySelector('#date-error')!.textContent='Kies een geldige periode met beschikbare meetintervallen, einddatum niet vóór de begindatum.';}}
  private selectButtons(){this.root.querySelectorAll('[data-period]').forEach(b=>b.setAttribute('aria-pressed',String((b as HTMLElement).dataset.period===this.selection)));}
  private get zone(){return this.currentHass?.config.time_zone??'Europe/Amsterdam';}
  private async refresh(force=false){
    if(!this.connected||!this.config||!this.native||!this.currentHass)return;
    if(this.busy&&!force)return;const generation=++this.generation;this.busy=true;
    const now=Date.now();let selected:Range;
    try {selected=closedRange(this.selection==='custom'?this.custom!:period(this.selection,now,this.zone),now);}catch(error){this.showError(error);this.busy=false;return;}
    if(force||!this.view)this.loading();const context=periodContext(this.selection,selected,this.zone,now);
    this.root.querySelector('#period-name')!.textContent=`· ${context.name}`;this.root.querySelector('#period-days')!.textContent=context.days;this.root.querySelector('#period-label')!.textContent=context.bounds;
    const before=previous(this.selection,selected,this.zone);
    try {
      const snapshot=await this.currentHass.callWS<Snapshot>({type:'dynamic_energy_dashboard/snapshot',entry_id:this.config.entry_id,start:Math.min(selected.start,before?.start??selected.start,now-4_200_000),end:now});
      if(generation!==this.generation||!this.connected)return;
      const changed=this.view?.snapshot.revision!==snapshot.revision;if(changed){this.native.clear();this.auxLoaded=false;}
      const key=JSON.stringify([selected,snapshot.revision]);
      const shouldLoad=force||key!==this.lastKey||!this.view||!!this.view.history.result.missing.length;
      const res=resolutionFor(selected.end-selected.start);
      const [history,rolling,prior]=await Promise.all([
        shouldLoad?loadDashboardHistory(this.native,snapshot,selected,res,this.zone):Promise.resolve(this.view!.history),
        loadLatestRolling(this.native,snapshot,now,this.zone).catch(()=>null),
        shouldLoad&&before?loadDashboardHistory(this.native,snapshot,before,res,this.zone).catch(()=>null):Promise.resolve(this.view?.previous??null),
      ]);
      if(generation!==this.generation||!this.connected)return;
      const vehicles=await loadVehicleAttributions(this.currentHass,this.config.entry_id,this.native,snapshot,history,now,this.zone);
      if(generation!==this.generation||!this.connected)return;
      this.view={snapshot,history,rolling,previous:prior,zone:this.zone,vehicles};this.lastKey=key;this.root.querySelector('#error')!.innerHTML='';
      if(shouldLoad){this.chart?.destroy();this.root.querySelector('#historical')!.innerHTML=historicalView(this.view);
        this.chart=new HistoryChart(this.root.querySelector('canvas')!,this.root.querySelector('.tooltip')!,history,snapshot.consumers,this.zone,vehicles);}
      else {this.chart?.setVehicles(vehicles);const panel=this.root.querySelector('#vehicle-analysis');if(panel)panel.innerHTML=vehicleView(this.view);}
      this.root.querySelector('#summaries')!.innerHTML=summaries(this.view);this.root.querySelector('#rolling')!.innerHTML=rollingView(this.view);
      this.root.querySelector<HTMLElement>('#current-scope')!.hidden=false;this.root.querySelector<HTMLElement>('#rolling-scope')!.hidden=false;
      this.root.querySelector('#time-zone')!.textContent=`Historie: kWh · Actueel: W / kW · ${this.zone}`;this.renderLive();this.root.querySelector('#announcement')!.textContent='Meetgegevens bijgewerkt';
      if(!this.auxLoaded){this.auxLoaded=true;void this.discoverEquipment(snapshot);}
    }catch(error){if(generation===this.generation)this.showError(error);}finally{if(generation===this.generation)this.busy=false;}
  }
  private showError(error:unknown){const message=error instanceof Error?error.message:'De energiemetingen zijn niet bereikbaar.';
    this.root.querySelector('#error')!.innerHTML=`<div class="error"><span>${esc(message)}</span><button data-retry>Opnieuw laden</button></div>`;
    if(!this.view)this.root.querySelector('#historical')!.innerHTML='<section class="panel"><div class="empty">Geen meetgegevens beschikbaar.</div></section>';
    if(!this.view)this.root.querySelector('#summaries')!.innerHTML='';}
  private queueLive(){if(!this.connected||document.hidden||!this.visible||this.frame)return;this.frame=requestAnimationFrame(()=>{this.frame=0;if(Date.now()-this.lastLive>1000)this.renderLive();});}
  private renderLive(){if(!this.view||!this.currentHass||!this.connected)return;const now=Date.now();this.lastLive=now;
    this.root.querySelector('#live-clock')!.textContent=`Actuele sensorstanden · ${date(now,this.zone,true)}`;
    const flow=this.root.querySelector('#live-flow'),equipment=this.root.querySelector('#equipment');
    if(flow)flow.innerHTML=liveView(this.view,this.currentHass.states,now);if(equipment)equipment.innerHTML=equipmentView(this.view,this.currentHass.states,now,this.equipment);}
  private async discoverEquipment(snapshot:Snapshot){
    try {const entries=await this.currentHass!.callWS<Entity[]>({type:'config/entity_registry/list'});if(!Array.isArray(entries)||!this.connected)return;
      const devices=snapshot.sources.batteries.map(b=>entries.find(e=>e.entity_id===b.power)?.device_id);
      const soc=devices.map(device=>{if(!device)return null;const matches=entries.filter(e=>e.device_id===device&&!e.disabled_by&&e.entity_id.startsWith('sensor.')&&
        (e.original_device_class==='battery'||e.entity_id.includes('state_of_charge'))&&this.currentHass?.states[e.entity_id]?.attributes.unit_of_measurement==='%');return matches.length===1?matches[0]!.entity_id:null;});
      const evDevices=snapshot.consumers.filter(c=>c.category==='ev').flatMap(c=>c.bindings.filter(b=>b.end===null).map(b=>entries.find(e=>e.entity_id===b.energyEntity)?.device_id)).filter(Boolean);
      const evStatus=entries.filter(e=>evDevices.includes(e.device_id)&&!e.disabled_by&&e.entity_id.startsWith('sensor.')&&this.currentHass?.states[e.entity_id]?.attributes.options?.includes('no_ev_connected')).map(e=>e.entity_id);
      this.equipment={soc,evStatus};this.renderLive();
    }catch{/* Optional device metadata is not required for read-only energy rendering. */}
  }
}
if(!customElements.get('dynamic-energy-dashboard'))customElements.define('dynamic-energy-dashboard',DynamicEnergyDashboard);
const catalog=window as unknown as {customCards?:unknown[]};catalog.customCards=catalog.customCards??[];
if(!catalog.customCards.some(c=>(c as {type?:string}).type==='dynamic-energy-dashboard'))catalog.customCards.push({type:'dynamic-energy-dashboard',name:'Dynamisch energieoverzicht',description:'Dynamisch energieverbruik, historie en actuele stromen.'});
