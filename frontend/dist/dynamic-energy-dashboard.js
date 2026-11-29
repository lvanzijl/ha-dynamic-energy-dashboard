/* Dynamic Energy Dashboard — MIT — frontend 0.2.0 */
(()=>{const factories={"card.ts":(exports,load)=>{
const {NativeData,} = load("data/ha.ts");
const {closedRange,loadDashboardHistory,resolutionFor,} = load("data/dashboard.ts");
const {loadLatestRolling,} = load("data/pipeline.ts");
const {customDays,period,previous,} = load("data/periods.ts");
                                             
const {HistoryChart} = load("chart.ts");
const {summaries,historicalView,liveView,equipmentView,vehicleView,rollingView,currentView,} = load("view.ts");
const {loadVehicleAttributions} = load("data/vehicles.ts");
const {styles} = load("styles.ts");
const {esc,date,periodContext} = load("format.ts");

                                                                                                        
                                                     
                                                                                                                         
const presets                          =[['today','Vandaag'],['yesterday','Gisteren'],['last7','7 dagen'],['last30','30 dagen'],['month','Deze maand'],['year','Dit jaar'],['custom','Datumbereik']];

class DynamicEnergyDashboard extends HTMLElement {
          root           ;        config            ;        currentHass      ;        native            ;
          view          ;        chart              ;        timer                                ;        frame=0;
          generation=0;        busy=false;        visible=true;        observer                      ;
          selection                ='today';        custom       ;        equipment          ={soc:[],evStatus:[]};
          auxLoaded=false;        lastLive=0;        lastKey='';        connected=false;
  constructor(){super();this.root=this.attachShadow({mode:'open'});this.root.addEventListener('click',e=>this.handleClick(e));}
  setConfig(config           ){if(!/^[A-Za-z0-9_-]+$/.test(config.entry_id??''))throw new Error('De centrale energie-integratie ontbreekt.');this.config=config;if(this.connected){this.lastKey='';void this.refresh(true);}}
  set hass(value     ){const first=!this.currentHass;this.currentHass=value;if(!this.native)this.native=new NativeData(value);
    if(this.connected&&first)void this.refresh(true);else this.queueLive();}
  getCardSize(){return 15;}
  connectedCallback(){this.connected=true;this.shell();this.observer=new IntersectionObserver(entries=>{const was=this.visible;this.visible=!!entries[0]?.isIntersecting;if(this.visible&&!was)void this.refresh();});this.observer.observe(this);
    document.addEventListener('visibilitychange',this.visibility);this.timer=setInterval(()=>{if(!document.hidden&&this.visible)void this.refresh();},60_000);if(this.currentHass)void this.refresh(true);}
  disconnectedCallback(){this.connected=false;++this.generation;clearInterval(this.timer);cancelAnimationFrame(this.frame);this.observer?.disconnect();this.chart?.destroy();document.removeEventListener('visibilitychange',this.visibility);}
          visibility=()=>{if(!document.hidden&&this.visible)void this.refresh();};
          shell(){this.root.innerHTML=`<style>${styles}</style><main class="page"><header class="page-heading"><h1>Energieoverzicht</h1><p class="muted">Huishouden, opwek en opslag</p></header><section class="scope-section history-scope" data-time-scope="history" aria-labelledby="history-heading"><header class="scope-head"><div><h2 id="history-heading">Historie <span id="period-name">· Vandaag</span></h2><p class="scope-range" id="period-days"></p><p class="scope-context" id="period-label"></p></div><nav class="periods" aria-label="Historische periode">${presets.map(([id,label])=>`<button data-period="${id}" aria-pressed="${id===this.selection}">${label}</button>`).join('')}</nav></header><form class="dates" hidden><label>Van<input type="date" name="first" required></label><label>Tot en met<input type="date" name="last" required></label><button type="submit">Toepassen</button><button type="button" data-cancel>Annuleren</button><span class="warning" id="date-error" role="alert"></span></form><div id="error" role="status"></div><div class="summaries" id="summaries"></div><div id="historical" class="historical-content"></div></section>${currentView()}<section class="scope-section" data-time-scope="rolling" id="rolling-scope" aria-labelledby="rolling-heading" hidden><div id="rolling"></div></section><footer class="footnote" id="time-zone"></footer><span class="sr-only" id="announcement" aria-live="polite"></span></main>`;
    this.root.querySelector('form') .addEventListener('submit',e=>this.submit(e));this.loading();}
          loading(){this.chart?.destroy();this.chart=undefined;this.root.querySelector('#summaries') .innerHTML=Array.from({length:5},()=>`<div class="panel summary" aria-hidden="true"><div class="skeleton"></div><div class="skeleton big"></div><div class="skeleton"></div></div>`).join('');this.root.querySelector('#historical') .innerHTML='<section class="panel"><div class="empty">Meetgegevens laden…</div></section>';this.root.querySelector('#announcement') .textContent='Meetgegevens laden';}
          handleClick(e      ){const target=(e.target               ).closest('button');if(!target)return;
    if(target.dataset.period){const choice=target.dataset.period                   ;const form=this.root.querySelector('form') ;
      if(choice==='custom'){form.hidden=!form.hidden;if(!form.hidden){const inputs=form.querySelectorAll('input');const today=new Intl.DateTimeFormat('en-CA',{timeZone:this.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.now());
        inputs.forEach(input=>{input.max=today;if(!input.value)input.value=today;});inputs[0] .focus();}return;}
      this.selection=choice;form.hidden=true;this.selectButtons();this.view=undefined;void this.refresh(true);return;}
    if(target.hasAttribute('data-cancel')){this.root.querySelector('form') .hidden=true;return;}
    if(target.hasAttribute('data-retry')){void this.refresh(true);return;}
    if(target.hasAttribute('data-close-tooltip')){this.chart?.close();return;}
    if(target.dataset.consumer&&this.chart){this.chart.toggle(target.dataset.consumer);target.setAttribute('aria-pressed',String(!this.chart.hidden.has(target.dataset.consumer)));const label=this.root.querySelector             ('[data-hidden-label]');if(label)label.hidden=!this.chart.hasHiddenEnergy;return;}
    if(target.dataset.chart&&this.chart){const mode=target.dataset.chart;
      if(mode==='bar'||mode==='area'){this.chart.mode=mode;this.root.querySelectorAll('[data-chart="bar"],[data-chart="area"]').forEach(b=>b.setAttribute('aria-pressed',String((b               ).dataset.chart===mode)));this.chart.draw();}
      else if(mode==='total'){this.chart.totalLine=!this.chart.totalLine;target.setAttribute('aria-pressed',String(this.chart.totalLine));this.chart.draw();}
      else this.chart.zoom(mode==='in'?1:mode==='out'?-1:0);}
  }
          submit(e      ){e.preventDefault();const form=e.target                   ,values=new FormData(form);
    try {const target=customDays(String(values.get('first')),String(values.get('last')),this.zone);this.custom=closedRange(target,Date.now());this.selection='custom';form.hidden=true;this.selectButtons();this.view=undefined;void this.refresh(true);}
    catch {this.root.querySelector('#date-error') .textContent='Kies een geldige periode met beschikbare meetintervallen, einddatum niet vóór de begindatum.';}}
          selectButtons(){this.root.querySelectorAll('[data-period]').forEach(b=>b.setAttribute('aria-pressed',String((b               ).dataset.period===this.selection)));}
          get zone(){return this.currentHass?.config.time_zone??'Europe/Amsterdam';}
          async refresh(force=false){
    if(!this.connected||!this.config||!this.native||!this.currentHass)return;
    if(this.busy&&!force)return;const generation=++this.generation;this.busy=true;
    const now=Date.now();let selected      ;
    try {selected=closedRange(this.selection==='custom'?this.custom :period(this.selection,now,this.zone),now);}catch(error){this.showError(error);this.busy=false;return;}
    if(force||!this.view)this.loading();const context=periodContext(this.selection,selected,this.zone,now);
    this.root.querySelector('#period-name') .textContent=`· ${context.name}`;this.root.querySelector('#period-days') .textContent=context.days;this.root.querySelector('#period-label') .textContent=context.bounds;
    const before=previous(this.selection,selected,this.zone);
    try {
      const snapshot=await this.currentHass.callWS          ({type:'dynamic_energy_dashboard/snapshot',entry_id:this.config.entry_id,start:Math.min(selected.start,before?.start??selected.start,now-4_200_000),end:now});
      if(generation!==this.generation||!this.connected)return;
      const changed=this.view?.snapshot.revision!==snapshot.revision;if(changed){this.native.clear();this.auxLoaded=false;}
      const key=JSON.stringify([selected,snapshot.revision]);
      const shouldLoad=force||key!==this.lastKey||!this.view||!!this.view.history.result.missing.length;
      const res=resolutionFor(selected.end-selected.start);
      const [history,rolling,prior]=await Promise.all([
        shouldLoad?loadDashboardHistory(this.native,snapshot,selected,res,this.zone):Promise.resolve(this.view .history),
        loadLatestRolling(this.native,snapshot,now,this.zone).catch(()=>null),
        shouldLoad&&before?loadDashboardHistory(this.native,snapshot,before,res,this.zone).catch(()=>null):Promise.resolve(this.view?.previous??null),
      ]);
      if(generation!==this.generation||!this.connected)return;
      const vehicles=await loadVehicleAttributions(this.currentHass,this.config.entry_id,this.native,snapshot,history,now,this.zone);
      if(generation!==this.generation||!this.connected)return;
      this.view={snapshot,history,rolling,previous:prior,zone:this.zone,vehicles};this.lastKey=key;this.root.querySelector('#error') .innerHTML='';
      if(shouldLoad){this.chart?.destroy();this.root.querySelector('#historical') .innerHTML=historicalView(this.view);
        this.chart=new HistoryChart(this.root.querySelector('canvas') ,this.root.querySelector('.tooltip') ,history,snapshot.consumers,this.zone,vehicles);}
      else {this.chart?.setVehicles(vehicles);const panel=this.root.querySelector('#vehicle-analysis');if(panel)panel.innerHTML=vehicleView(this.view);}
      this.root.querySelector('#summaries') .innerHTML=summaries(this.view);this.root.querySelector('#rolling') .innerHTML=rollingView(this.view);
      this.root.querySelector             ('#current-scope') .hidden=false;this.root.querySelector             ('#rolling-scope') .hidden=false;
      this.root.querySelector('#time-zone') .textContent=`Historie: kWh · Actueel: W / kW · ${this.zone}`;this.renderLive();this.root.querySelector('#announcement') .textContent='Meetgegevens bijgewerkt';
      if(!this.auxLoaded){this.auxLoaded=true;void this.discoverEquipment(snapshot);}
    }catch(error){if(generation===this.generation)this.showError(error);}finally{if(generation===this.generation)this.busy=false;}
  }
          showError(error        ){const message=error instanceof Error?error.message:'De energiemetingen zijn niet bereikbaar.';
    this.root.querySelector('#error') .innerHTML=`<div class="error"><span>${esc(message)}</span><button data-retry>Opnieuw laden</button></div>`;
    if(!this.view)this.root.querySelector('#historical') .innerHTML='<section class="panel"><div class="empty">Geen meetgegevens beschikbaar.</div></section>';
    if(!this.view)this.root.querySelector('#summaries') .innerHTML='';}
          queueLive(){if(!this.connected||document.hidden||!this.visible||this.frame)return;this.frame=requestAnimationFrame(()=>{this.frame=0;if(Date.now()-this.lastLive>1000)this.renderLive();});}
          renderLive(){if(!this.view||!this.currentHass||!this.connected)return;const now=Date.now();this.lastLive=now;
    this.root.querySelector('#live-clock') .textContent=`Actuele sensorstanden · ${date(now,this.zone,true)}`;
    const flow=this.root.querySelector('#live-flow'),equipment=this.root.querySelector('#equipment');
    if(flow)flow.innerHTML=liveView(this.view,this.currentHass.states,now);if(equipment)equipment.innerHTML=equipmentView(this.view,this.currentHass.states,now,this.equipment);}
          async discoverEquipment(snapshot         ){
    try {const entries=await this.currentHass .callWS          ({type:'config/entity_registry/list'});if(!Array.isArray(entries)||!this.connected)return;
      const devices=snapshot.sources.batteries.map(b=>entries.find(e=>e.entity_id===b.power)?.device_id);
      const soc=devices.map(device=>{if(!device)return null;const matches=entries.filter(e=>e.device_id===device&&!e.disabled_by&&e.entity_id.startsWith('sensor.')&&
        (e.original_device_class==='battery'||e.entity_id.includes('state_of_charge'))&&this.currentHass?.states[e.entity_id]?.attributes.unit_of_measurement==='%');return matches.length===1?matches[0] .entity_id:null;});
      const evDevices=snapshot.consumers.filter(c=>c.category==='ev').flatMap(c=>c.bindings.filter(b=>b.end===null).map(b=>entries.find(e=>e.entity_id===b.energyEntity)?.device_id)).filter(Boolean);
      const evStatus=entries.filter(e=>evDevices.includes(e.device_id)&&!e.disabled_by&&e.entity_id.startsWith('sensor.')&&this.currentHass?.states[e.entity_id]?.attributes.options?.includes('no_ev_connected')).map(e=>e.entity_id);
      this.equipment={soc,evStatus};this.renderLive();
    }catch{/* Optional device metadata is not required for read-only energy rendering. */}
  }
}
if(!customElements.get('dynamic-energy-dashboard'))customElements.define('dynamic-energy-dashboard',DynamicEnergyDashboard);
const catalog=window                                       ;catalog.customCards=catalog.customCards??[];
if(!catalog.customCards.some(c=>(c                  ).type==='dynamic-energy-dashboard'))catalog.customCards.push({type:'dynamic-energy-dashboard',name:'Dynamisch energieoverzicht',description:'Dynamisch energieverbruik, historie en actuele stromen.'});

Object.assign(exports,{DynamicEnergyDashboard});
},
"data/ha.ts":(exports,load)=>{
const {measure,missing,range,} = load("data/model.ts");
const {normalize,statisticsEnergy,qualityIssues,} = load("data/energy.ts");

                                                                                       
                          
                                                        
                                                 
                                                                                         
 
                                                                                                                                                                           
                               
                                                                          
                                        
                                                                                
 
                           
                                                                 
                                                            
                       
                     
                                             
                                                                                                               
                                                                       
 
                    
                                                              
                                         
 
                                                                                                 
const entity = (id         )               => typeof id === "string" && /^sensor\.[a-z0-9_]+$/.test(id);
function statisticIds(config              , consumers            , interval       )           {
  const ids = [config.gridImportEnergy, config.gridExportEnergy, config.solarEnergy,
    ...config.batteries.flatMap(b => [b.chargeEnergy, b.dischargeEnergy]),
    ...consumers.flatMap(c => c.bindings.filter(b => b.start < interval.end && (b.end === null || b.end > interval.start)).map(b => b.energyEntity))];
  if (!ids.every(entity)) throw new Error("Invalid source entity");
  return [...new Set(ids)].sort();
}
function parseRows(input         )                 {
  if (!Array.isArray(input)) throw new Error("Invalid statistics response");
  return input.map((row           ) => {
    if (typeof row !== "object" || row === null || typeof row.start !== "number" || typeof row.end !== "number") throw new Error("Invalid statistics interval");
    range(row);
    return { start: row.start, end: row.end, change: typeof row.change === "number" && Number.isFinite(row.change) ? row.change : null,
      ...('state' in row ? {state: typeof row.state === 'number' && Number.isFinite(row.state) ? row.state : null} : {}) };
  });
}

class NativeData {
          cache = new Map                                                                           ();
          connection            ;
          now              ;
  constructor(connection            , now               = Date.now) { this.connection = connection; this.now = now; }
  clear()       { this.cache.clear(); }
  statistics(ids          , interval       , period                                      , zone        , includeState = false)                                          {
    range(interval);
    ids = [...new Set(ids)].sort();
    if (!ids.length || !ids.every(entity)) throw new Error("Invalid statistic selection");
    const minimumDuration = { "5minute": 300_000, hour: 3_600_000, day: 82_800_000, month: 2_419_200_000 }[period];
    if (ids.length > 250 || Math.ceil((interval.end - interval.start) / minimumDuration) * ids.length > 50_000) {
      throw new Error("Statistics request too large; select coarser aggregation");
    }
    const key = JSON.stringify([ids, interval, period, zone, includeState]);
    const cached = this.cache.get(key);
    if (cached && cached.until > this.now()) return cached.value;
    if (cached) this.cache.delete(key);
    const value = this.fetch(ids, interval, period, includeState);
    const entry = { until: this.now() + (interval.end > this.now() - 3_600_000 ? 60_000 : 900_000), value };
    this.cache.set(key, entry);
    while (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value );
    value.catch(() => { if (this.cache.get(key) === entry) this.cache.delete(key); });
    return value;
  }
          async fetch(ids          , interval       , period        , includeState         )                                          {
    const [metadata, rows] = await Promise.all([
      this.connection.callWS            ({ type: "recorder/get_statistics_metadata", statistic_ids: ids }),
      this.connection.callWS                             ({ type: "recorder/statistics_during_period",
        statistic_ids: ids, start_time: new Date(interval.start).toISOString(), end_time: new Date(interval.end).toISOString(),
        period, units: { energy: "kWh" }, types: includeState ? ["change", "state"] : ["change"] }),
    ]);
    if (!Array.isArray(metadata) || typeof rows !== "object" || rows === null) throw new Error("Invalid Recorder response");
    return Object.fromEntries(ids.map(id => {
      const meta = metadata.find(m => m.statistic_id === id);
      if (!meta?.has_sum || !["Wh", "kWh", "MWh"].includes(meta.statistics_unit_of_measurement) ||
        (meta.unit_class !== undefined && meta.unit_class !== "energy")) return [id, []];
      // The explicit native units request makes these interval changes kWh.
      return [id, parseRows(rows[id] ?? [])];
    }));
  }
  async counters(ids          , interval       )                                           {
    range(interval);
    if (interval.end - interval.start > 7_200_000 || !ids.length || !ids.every(entity)) throw new Error("Counter history must be narrowly bounded");
    const history = await this.connection.callWS                           ({ type: "history/history_during_period",
      entity_ids: [...new Set(ids)], start_time: new Date(interval.start).toISOString(), end_time: new Date(interval.end).toISOString(),
      include_start_time_state: true, significant_changes_only: false, minimal_response: false, no_attributes: false });
    return Object.fromEntries(ids.map(id => [id, parseHistory(history[id] ?? [], interval.start)]));
  }
}
function parseHistory(rows           , queryStart        )                  {
  return rows.map(raw => {
    if (typeof raw !== "object" || raw === null) throw new Error("Invalid history row");
    const row = raw                           ;
    const compressed = "s" in row;
    const stamp = compressed ? row.lu ?? row.lc : row.last_updated ?? row.last_changed;
    const at = compressed && typeof stamp === "number" ? stamp * 1000 : typeof stamp === "string" ? Date.parse(stamp) : NaN;
    const attributes = (compressed ? row.a : row.attributes)                                       ;
    const unit = attributes?.unit_of_measurement;
    if (!Number.isFinite(at) || typeof unit !== "string") throw new Error("Incomplete history metadata");
    return { at, value: compressed ? row.s : row.state, unit,
      issues: at === queryStart ? ["synthetic_start_snapshot"] : [] };
  }).sort((a, b) => a.at - b.at);
}
function reading(id        , interval       , rows                                , snapshot          , registryId         )          {
  const quality = qualityIssues(interval, snapshot.quality[registryId ?? snapshot.sourceRegistryIds?.[id] ?? id]?.intervals ?? [], snapshot.observedFrom);
  if (snapshot.freshness === "not_independently_verified") quality.push("freshness_unverified");
  if (quality.some(q => ["unknown", "unavailable", "invalid", "observer_gap"].includes(q))) return measure(null, quality);
  return statisticsEnergy(rows[id] ?? [], interval, quality);
}
function consumerInputs(snapshot          , interval       , rows                                , read = (id        , target       , registryId         ) => reading(id, target, rows, snapshot, registryId))                                                             {
  const active = snapshot.consumers.flatMap(c => {
    const bindings = c.bindings.filter(b => b.start < interval.end && (b.end === null || b.end > interval.start));
    if (!bindings.length) return [];
    const b = bindings[0] ;
    const whole = bindings.length === 1 && b.start <= interval.start && (b.end === null || b.end >= interval.end) && b.baselineAt <= interval.start;
    return [{ id: c.id, parentId: b.parentId ?? null, energy: whole
      ? read(b.energyEntity, interval, b.energyRegistryId) : missing("partial_measurement_binding") }];
  });
  // A still-measured child becomes a root while its inclusive parent is not measured.
  return active.map(c => ({ ...c, parentId: active.some(parent => parent.id === c.parentId) ? c.parentId : null }));
}
function liveReading(state                                                                                                      )          {
  if (!state) return missing("missing_state");
  const result = normalize(state.state, state.attributes.unit_of_measurement ?? "", "power");
  result.issues.push("freshness_unverified");
  return result;
}


Object.assign(exports,{statisticIds,parseRows,NativeData,parseHistory,reading,consumerInputs,liveReading});
},
"data/model.ts":(exports,load)=>{
                                                     
                          
                       
                   
                             
 
                                
             
                           
                  
 
                          
                      
                 
                            
                      
                         
 
                             
             
                  
                       
 
                          
                     
                       
                            
                      
                   
 
const unique = (values          )           => [...new Set(values)];
function measure(value               , issues           = [], uncertainty                = null)          {
  if (value !== null && !Number.isFinite(value)) throw new Error("Non-finite measurement");
  if (uncertainty !== null && (!Number.isFinite(uncertainty) || uncertainty < 0)) throw new Error("Invalid uncertainty");
  return { value, issues: unique(issues), uncertainty };
}
const missing = (issue        )          => measure(null, [issue]);
function range(value       )        {
  if (!Number.isFinite(value.start) || !Number.isFinite(value.end) || value.end <= value.start) throw new Error("Invalid interval");
  return value;
}
function combine(parts                                      )          {
  if (parts.length === 0) return measure(0, [], 0);
  const issues = parts.flatMap(p => p.reading.issues);
  if (parts.some(p => p.reading.value === null)) return measure(null, [...issues, "incomplete"]);
  return measure(
    parts.reduce((sum, p) => sum + p.sign * p.reading.value , 0),
    issues,
    parts.some(p => p.reading.uncertainty === null) ? null : parts.reduce((sum, p) => sum + Math.abs(p.sign) * p.reading.uncertainty , 0),
  );
}
const sum = (readings           )          => combine(readings.map(reading => ({ reading, sign: 1 })));
const share = (reading         , total         )                =>
  reading.value !== null && total.value !== null && total.value > 0 ? reading.value / total.value * 100 : null;
const roundoff = (scale        )         => 1e-9 * Math.max(1, Math.abs(scale));

function validateConsumers(consumers                 )       {
  const byId = new Map(consumers.map(c => [c.id, c]));
  if (byId.size !== consumers.length) throw new Error("Duplicate consumer");
  for (const consumer of consumers) {
    const seen = new Set([consumer.id]);
    let parent = consumer.parentId;
    while (parent) {
      if (seen.has(parent)) throw new Error("Consumer parent cycle");
      seen.add(parent);
      const found = byId.get(parent);
      if (!found) throw new Error("Missing active parent");
      parent = found.parentId;
    }
    if (consumer.energy.value !== null && consumer.energy.value < -roundoff(consumer.energy.value)) throw new Error("Negative consumer input");
  }
}

function balance(sources         , consumers                 , physicalTolerance = 0)          {
  validateConsumers(consumers);
  if (!Number.isFinite(physicalTolerance) || physicalTolerance < 0) throw new Error("Invalid tolerance");
  for (const reading of Object.values(sources)) {
    if (reading.value !== null && reading.value < 0) throw new Error("Directional sources must be positive");
  }
  const household = combine([
    { reading: sources.gridImport, sign: 1 }, { reading: sources.solar, sign: 1 },
    { reading: sources.batteryDischarge, sign: 1 }, { reading: sources.gridExport, sign: -1 },
    { reading: sources.batteryCharge, sign: -1 },
  ]);
  if (household.value !== null && household.value < -roundoff(household.value)) household.issues.push("negative_household");
  const allocations = consumers.map(c => {
    const children = consumers.filter(child => child.parentId === c.id);
    const energy = combine([{ reading: c.energy, sign: 1 }, ...children.map(child => ({ reading: child.energy, sign: -1 }))]);
    if (energy.value !== null && energy.value < -roundoff(energy.value)) energy.issues.push("children_exceed_parent");
    return { id: c.id, energy, share: share(energy, household) };
  });
  const roots = consumers.filter(c => !c.parentId);
  const unallocated = combine([{ reading: household, sign: 1 }, { reading: sum(roots.map(c => c.energy)), sign: -1 }]);
  if (unallocated.value !== null && unallocated.value < 0) {
    const limit = Math.max(physicalTolerance, roundoff(household.value ?? 0));
    unallocated.issues.push(Math.abs(unallocated.value) <= limit ? "within_tolerance" : "negative_unallocated");
  }
  const unknownAllocations = allocations.some(c => c.energy.value === null);
  const unresolved = unknownAllocations
    ? combine([{ reading: household, sign: 1 }, { reading: sum(allocations.filter(c => c.energy.value !== null).map(c => c.energy)), sign: -1 },
      ...(unallocated.value === null ? [] : [{ reading: unallocated, sign: -1 }])])
    : measure(0, [], 0);
  if (unknownAllocations) unresolved.issues.push("unresolved_attribution");
  return { household, unallocated, allocations, unresolved,
    issues: unique([...household.issues, ...unallocated.issues, ...unresolved.issues, ...allocations.flatMap(c => c.energy.issues)]) };
}

function splitSigned(reading         )                                           {
  if (reading.value === null) return { positive: measure(null, reading.issues), negative: measure(null, reading.issues) };
  return {
    positive: measure(Math.max(reading.value, 0), reading.issues, reading.uncertainty),
    negative: measure(Math.max(-reading.value, 0), reading.issues, reading.uncertainty),
  };
}
function batteryDirections(readings           )                                          {
  const split = readings.map(splitSigned);
  return { charge: sum(split.map(s => s.positive)), discharge: sum(split.map(s => s.negative)) };
}
function rank(result         )               {
  return result.allocations.filter(a => a.energy.value !== null).sort((a, b) =>
    b.energy.value  - a.energy.value  || a.id.localeCompare(b.id));
}
function largest(result         )                                                                                     {
  const complete = result.household.value !== null && result.unallocated.value !== null &&
    result.allocations.every(c => c.energy.value !== null) && !result.issues.some(i =>
      ["children_exceed_parent", "negative_household", "negative_unallocated", "unknown", "unavailable", "invalid", "observer_gap"].includes(i));
  if (!complete) return { winner: null, certain: false, ties: [], complete: false };
  const ranked = rank(result);
  const first = ranked[0];
  const trustworthy = result.household.value !== null && result.allocations.every(c => c.energy.value !== null) &&
    result.issues.every(i => !["children_exceed_parent", "negative_household", "negative_unallocated", "estimated_boundary",
      "sampling_gap", "synthetic_start_snapshot", "freshness_unverified", "historically_unobserved", "partial_measurement_period"].includes(i));
  if (!first || first.energy.value  <= 0) return { winner: null, certain: trustworthy && result.allocations.every(c => c.energy.uncertainty !== null), ties: [], complete };
  const firstUncertainty = first.energy.uncertainty;
  // Unknown physical precision is not proof that different recorded values are tied.
  const ties = ranked.filter(c => c !== first && (Math.abs(c.energy.value  - first.energy.value ) <= roundoff(first.energy.value ) ||
    (firstUncertainty !== null && c.energy.uncertainty !== null &&
      c.energy.value  + c.energy.uncertainty  >= first.energy.value  - firstUncertainty))).map(c => c.id);
  return { winner: first, certain: trustworthy && ranked.every(c => c.energy.uncertainty !== null) && ties.length === 0, ties, complete };
}
function aggregate(bins                                     , target       )          {
  range(target);
  if (!bins.length) throw new Error("No intervals");
  let at = target.start;
  for (const bin of bins) {
    if (bin.range.start !== at || bin.range.end > target.end) throw new Error("Unaligned or incomplete intervals");
    at = bin.range.end;
  }
  if (at !== target.end) throw new Error("Incomplete intervals");
  return combineResults(bins.map(b => b.result));
}
function combineResults(results           )          {
  if (!results.length) throw new Error("No results");
  const ids = [...new Set(results.flatMap(b => b.allocations.map(c => c.id)))].sort();
  const household = sum(results.map(b => b.household));
  const allocations = ids.map(id => {
    const present = results.flatMap(b => b.allocations.filter(c => c.id === id).map(c => c.energy));
    const energy = sum(present);
    if (present.length !== results.length) energy.issues.push("partial_measurement_period");
    return { id, energy, share: share(energy, household) };
  });
  return { household, allocations, unallocated: sum(results.map(b => b.unallocated)),
    unresolved: sum(results.map(b => b.unresolved)), issues: unique([...results.flatMap(b => b.issues), ...allocations.flatMap(a => a.energy.issues)]) };
}


Object.assign(exports,{unique,measure,missing,range,combine,sum,share,roundoff,validateConsumers,balance,splitSigned,batteryDirections,rank,largest,aggregate,combineResults});
},
"data/energy.ts":(exports,load)=>{
const {measure,missing,range,sum,} = load("data/model.ts");

const ENERGY                         = { Wh: 0.001, kWh: 1, MWh: 1000 };
const POWER                         = { W: 1, kW: 1000 };
function normalize(value         , unit        , kind                    )          {
  const factor = (kind === "energy" ? ENERGY : POWER)[unit];
  if (factor === undefined) return missing("unsupported_unit");
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return missing("invalid_state");
  const number = Number(value);
  return Number.isFinite(number) ? measure(number * factor) : missing("invalid_state");
}
                                                                                              
                                                                 
                                                                                            
function qualityIssues(interval       , quality                   , observedFrom         )           {
  range(interval);
  const relevant = quality.filter(q => q.start < interval.end && q.end > interval.start).sort((a, b) => a.start - b.start);
  const issues           = [];
  let cursor = interval.start;
  for (const q of relevant) {
    if (q.start > cursor) issues.push("historically_unobserved");
    if (q.status !== "available") issues.push(q.status);
    cursor = Math.max(cursor, q.end);
  }
  if (cursor < interval.end || observedFrom === undefined || observedFrom > interval.start) issues.push("historically_unobserved");
  return [...new Set(issues)];
}
function counterEnergy(samples                 , interval       , maxGapMs        , quality                    = [], quantum                = null, observedFrom         )          {
  range(interval);
  if (!Number.isFinite(maxGapMs) || maxGapMs <= 0) throw new Error("Invalid maximum sampling gap");
  if (quantum !== null && (!Number.isFinite(quantum) || quantum < 0)) throw new Error("Invalid counter quantum");
  const parts            = [];
  let cursor = interval.start;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] , b = samples[i] ;
    if (!Number.isFinite(a.at) || !Number.isFinite(b.at) || b.at <= a.at) throw new Error("Unordered counter samples");
    const start = Math.max(a.at, interval.start), end = Math.min(b.at, interval.end);
    if (end <= start) continue;
    if (start !== cursor) return missing("missing_counter_boundary");
    if (a.unit !== b.unit) return missing("unit_change");
    const left = normalize(a.value, a.unit, "energy"), right = normalize(b.value, b.unit, "energy");
    if (left.value === null || right.value === null) return missing("unavailable_counter");
    const delta = right.value - left.value;
    if (delta < 0) return missing("counter_reset_or_decrease");
    const issues           = [...(a.issues ?? []), ...(b.issues ?? [])];
    if (b.at - a.at > maxGapMs) issues.push("sampling_gap");
    const fraction = (end - start) / (b.at - a.at);
    if (fraction < 1) issues.push("estimated_boundary");
    // Interpolation is explicitly estimated; the full bracketing growth bounds its error.
    parts.push(measure(delta * fraction, issues, quantum === null ? null : quantum + (fraction < 1 ? delta : 0)));
    cursor = end;
  }
  if (cursor !== interval.end) return missing("missing_counter_boundary");
  const result = sum(parts);
  result.issues.push(...qualityIssues(interval, quality, observedFrom));
  if (result.issues.some(i => ["unknown", "unavailable", "invalid", "observer_gap"].includes(i))) result.value = null;
  return result;
}
function statisticsEnergy(rows                , interval       , quality           = ["historically_unobserved"])          {
  range(interval);
  const relevant = rows.filter(r => r.end > interval.start && r.start < interval.end).sort((a, b) => a.start - b.start);
  let cursor = interval.start;
  const parts            = [];
  for (const row of relevant) {
    range(row);
    if (row.start !== cursor || row.end > interval.end) return missing("partial_or_missing_statistics");
    if (row.change === null || !Number.isFinite(row.change)) return missing("invalid_statistics");
    if (row.change < 0) return missing("negative_statistics_change");
    parts.push(measure(row.change, quality));
    cursor = row.end;
  }
  if (cursor !== interval.end) return missing("partial_or_missing_statistics");
  return sum(parts);
}


Object.assign(exports,{normalize,qualityIssues,counterEnergy,statisticsEnergy});
},
"data/dashboard.ts":(exports,load)=>{
const {combine,measure,missing,roundoff,sum,unique,} = load("data/model.ts");
const {NativeData,reading,} = load("data/ha.ts");
const {historical,intervals,snapshotIds,sourceParts,} = load("data/pipeline.ts");
const {} = load("data/energy.ts");
const {local,instant} = load("data/periods.ts");

                                                               
                                   
                                                                 
                                                                  
                                               
                                        
 
const keys = ['gridImport', 'gridExport', 'solar', 'batteryCharge', 'batteryDischarge']         ;
const sourceSum = (parts           )          => Object.fromEntries(keys.map(k => [k, sum(parts.map(p => p[k]))]))                      ;
function historicalSources(snapshot          , target       , rows                                )          {
  return sourceSum(sourceParts(snapshot, target).map(p => {
    const read = (id        ) => reading(id, p, rows, snapshot, p.refs[id]);
    return { gridImport: read(p.sources.gridImportEnergy), gridExport: read(p.sources.gridExportEnergy),
      solar: read(p.sources.solarEnergy), batteryCharge: sum(p.sources.batteries.map(b => read(b.chargeEnergy))),
      batteryDischarge: sum(p.sources.batteries.map(b => read(b.dischargeEnergy))) };
  }));
}
function closedRange(target       , now        )        {
  const end = Math.floor(Math.min(target.end, now) / 300_000) * 300_000;
  if (end <= target.start) throw new Error('Nog geen afgerond meetinterval in deze periode.');
  return { start: target.start, end };
}
function resolutionFor(duration        )             {
  return duration <= 90_000_000 ? '15minute' : duration <= 7 * 86_400_000 ? 'hour' : 'day';
}
function queryPlan(target       , resolution            , zone        )                                                                   {
  if (resolution === '15minute') return [{ range: target, period: '5minute' }];
  const p = local(target.end, zone);
  const boundary = resolution === 'hour' ? Math.floor(target.end / 3_600_000) * 3_600_000 :
    instant({ ...p, day: resolution === 'month' ? 1 : p.day, hour: 0, minute: 0, second: 0 }, zone);
  const cut = Math.max(target.start, boundary);
  return [ ...(cut > target.start ? [{ range: { start: target.start, end: cut }, period: resolution }] : []),
    ...(cut < target.end ? [{ range: { start: cut, end: target.end }, period: '5minute'          }] : []) ];
}
async function loadDashboardHistory(data            , snapshot          , target       , resolution            , zone        )                            {
  const ids = snapshotIds(snapshot, target);
  const plan = queryPlan(target, resolution, zone);
  const groups = await Promise.all(plan.map(p => data.statistics(ids, p.range, p.period, zone)));
  // Discard API boundary rows that straddle requests; never prorate a cumulative interval.
  const rows = Object.fromEntries(ids.map(id => [id, groups.flatMap((g, index) => (g[id] ?? []).filter(r =>
    r.start >= plan[index] .range.start && r.end <= plan[index] .range.end)).sort((a,b) => a.start-b.start)]));
  // Short-term statistics expire; use retained hours without inventing quarters.
  if(resolution==='15minute'&&Object.values(rows).every(list=>list.length===0)) {
    return loadDashboardHistory(data,snapshot,target,'hour',zone);
  }
  const bins = intervals(target, resolution, zone), result = historical(snapshot, target, bins, rows);
  const binFlows = bins.map(bin => historicalSources(snapshot, bin, rows));
  const good = result.bins.flatMap((b, i) => b.result.household.value !== null ? [binFlows[i] ] : []);
  const duration = result.bins.reduce((n,b) => n + (b.result.household.value !== null ? b.range.end-b.range.start : 0), 0);
  return { range: target, resolution, result, rows, binFlows, flows: sourceSum(binFlows), knownFlows: good.length ? sourceSum(good) : null,
    numericalComplete: result.totals.household.value !== null && result.totals.unallocated.value !== null &&
      result.totals.allocations.every(a => a.energy.value !== null), coverage: duration/(target.end-target.start) };
}
function visibleBalance(history                  )                 {
  return history.result.totals.household.value === null ? history.result.knownSubtotal : history.result.totals;
}
function categoryEnergy(snapshot          , result                , category        )          {
  const ids = snapshot.consumers.filter(c => c.category === category).map(c => c.id);
  if (!ids.length || !result) return missing('missing_category');
  const values = ids.map(id => result.allocations.find(a => a.id === id)?.energy ?? missing('outside_measurement_period'));
  return sum(values);
}
const netGrid = (flows         )          => combine([{ reading: flows.gridImport, sign: 1 },{ reading: flows.gridExport, sign: -1 }]);
const netBattery = (flows         )          => combine([{ reading: flows.batteryCharge, sign: 1 },{ reading: flows.batteryDischarge, sign: -1 }]);

                                                                                                                    
function stackParts(result         , hidden              = new Set())                     {
  if (result.household.value === null || result.household.value < 0) return null;
  // Aggregates retain interval warnings; validate the selected partition itself.
  const tolerance=roundoff(result.household.value);
  if ((result.unallocated.value!==null&&result.unallocated.value < -tolerance) ||
    result.allocations.some(a=>a.energy.value!==null&&a.energy.value < -tolerance)) return null;
  const parts              = []; let hiddenValue = 0;
  for (const a of result.allocations) if (a.energy.value !== null) {
    if (hidden.has(a.id)) hiddenValue += Math.max(0,a.energy.value);
    else parts.push({ id: a.id, value: Math.max(0,a.energy.value), kind: 'consumer' });
  }
  if (hiddenValue) parts.push({ id: '__hidden', value: hiddenValue, kind: 'hidden' });
  if (result.unallocated.value !== null) parts.push({ id: '__unallocated', value: Math.max(0,result.unallocated.value), kind: 'unallocated' });
  if (result.unresolved.value !== null && result.unresolved.value > 0) parts.push({ id: '__unresolved', value: result.unresolved.value, kind: 'unresolved' });
  return Math.abs(parts.reduce((n,p) => n+p.value,0)-result.household.value) <= 1e-8*Math.max(1,result.household.value) ? parts : null;
}

/** Display subtotals reuse accepted chart partitions; the strict period balance stays unchanged. */
function measuredBreakdown(history                  ) {
  const ids=[...new Set(history.bins.flatMap(b=>b.result.allocations.map(a=>a.id)))];
  const consumers=ids.map(id=>({id,energy:missing('no_usable_interval'),share:null               ,measuredMs:0,activeMs:0}));
  const amounts=new Map                  ();let coveredMs=0,unallocatedMs=0,invalid=false;
  const totals          =[],issues=[...history.totals.issues];
  for(const bin of history.bins){
    const duration=bin.range.end-bin.range.start,b=bin.result;
    for(const a of b.allocations)consumers.find(c=>c.id===a.id) .activeMs+=duration;
    if(b.household.value===null)continue;
    totals.push(b.household);coveredMs+=duration;
    let parts=stackParts(b);
    if(!parts){
      issues.push('inconsistent_partition');
      if(b.household.value<0){invalid=true;continue;}
      // A conflicting interval cannot establish any consumer allocation or confirmed residual.
      parts=[{id:'__unresolved',kind:'unresolved',value:b.household.value}];
    }else{
      if(b.unallocated.value!==null)unallocatedMs+=duration;
      for(const a of b.allocations){
        const c=consumers.find(c=>c.id===a.id) ;
        if(a.energy.value===null)continue;
        c.energy=c.measuredMs?sum([c.energy,a.energy]):a.energy;c.measuredMs+=duration;
      }
    }
    for(const p of parts){const old=amounts.get(p.id);if(old)old.value+=p.value;else amounts.set(p.id,{...p});}
  }
  const total=totals.length?sum(totals):missing('no_usable_interval');
  if(coveredMs<history.requested.end-history.requested.start)total.issues.push('partial_coverage');
  for(const c of consumers){
    if(c.measuredMs<c.activeMs)c.energy=measure(c.energy.value,[...c.energy.issues,'partial_coverage'],c.energy.uncertainty);
    c.share=c.energy.value!==null&&total.value!==null&&total.value>0?c.energy.value/total.value*100:null;
  }
  const parts=total.value===null||invalid?null:[...amounts.values()];
  return {total,parts,consumers,coveredMs,unallocatedMs,issues:unique(issues),
    unallocated:unallocatedMs?measure(amounts.get('__unallocated')?.value??0):missing('unresolved_attribution')};
}

Object.assign(exports,{historicalSources,closedRange,resolutionFor,queryPlan,loadDashboardHistory,visibleBalance,categoryEnergy,netGrid,netBattery,stackParts,measuredBreakdown});
},
"data/pipeline.ts":(exports,load)=>{
const {aggregate,balance,batteryDirections,combineResults,largest,missing,range,splitSigned,sum,} = load("data/model.ts");
const {counterEnergy,normalize,} = load("data/energy.ts");
const {consumerInputs,liveReading,NativeData,reading,statisticIds,} = load("data/ha.ts");
const {instant,local,rollingHour} = load("data/periods.ts");

                                                                          
                                                                                          
                                               
                                   
                                                                                                                     
 
                                                                                                                                                            

function sourceParts(snapshot          , target       )               {
  range(target);
  const history = snapshot.sourceHistory ?? [{ start: target.start, end: target.end, sources: snapshot.sources, refs: snapshot.sourceRegistryIds ?? {} }];
  const parts = history.filter(v => v.start < target.end && (v.end === null || v.end > target.start)).map(v => ({
    start: Math.max(v.start, target.start), end: Math.min(v.end ?? target.end, target.end), sources: v.sources, refs: v.refs,
  })).sort((a, b) => a.start - b.start);
  let cursor = target.start;
  for (const part of parts) { if (part.start !== cursor) throw new Error("Source binding overlap or gap"); cursor = part.end; }
  if (cursor !== target.end) throw new Error("Source binding coverage missing");
  return parts;
}
function snapshotIds(snapshot          , target       )           {
  return [...new Set(sourceParts(snapshot, target).flatMap(p => statisticIds(p.sources, snapshot.consumers, target)))].sort();
}
function evaluate(snapshot          , target       , read        )          {
  const parts = sourceParts(snapshot, target);
  const bins = parts.map(part => {
    const s = part.sources;
    const source = (id        ) => read(id, part, part.refs[id] ?? snapshot.sourceRegistryIds?.[id]);
    return { range: { start: part.start, end: part.end }, result: balance({
      gridImport: source(s.gridImportEnergy), gridExport: source(s.gridExportEnergy), solar: source(s.solarEnergy),
      batteryCharge: sum(s.batteries.map(b => source(b.chargeEnergy))),
      batteryDischarge: sum(s.batteries.map(b => source(b.dischargeEnergy))),
    }, consumerInputs(snapshot, part, {}, read)) };
  });
  return bins.length === 1 ? bins[0] .result : aggregate(bins, target);
}
function historical(snapshot          , target       , bins         , rows                                )                   {
  range(target);
  const read         = (id, interval, registryId) => reading(id, interval, rows, snapshot, registryId);
  const evaluated = bins.map(interval => ({ range: interval, result: evaluate(snapshot, interval, read) }));
  const totals = aggregate(evaluated, target);
  const known = evaluated.filter(b => b.result.household.value !== null);
  // Disconnected valid buckets form a subtotal, never an unqualified period total.
  const knownSubtotal = known.length ? combineResults(known.map(b => b.result)) : null;
  if (knownSubtotal && known.length !== evaluated.length) knownSubtotal.issues.push("partial_coverage");
  return { requested: target, bins: evaluated, totals, knownSubtotal,
    complete: evaluated.every(b => b.result.household.value !== null && b.result.unallocated.value !== null &&
      b.result.allocations.every(a => a.energy.value !== null) && b.result.issues.length === 0),
    missing: evaluated.filter(b => b.result.household.value === null).map(b => b.range) };
}
function intervals(target       , resolution                                                   , zone        )          {
  range(target);
  const result          = [];
  let cursor = target.start;
  while (cursor < target.end) {
    let end        ;
    if (resolution === "day" || resolution === "month") {
      const p = local(cursor, zone);
      const d = resolution === "day" ? new Date(Date.UTC(p.year, p.month - 1, p.day + 1)) : new Date(Date.UTC(p.year, p.month, 1));
      end = instant({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: 0, minute: 0, second: 0 }, zone);
    } else {
      const size = resolution === "5minute" ? 300_000 : resolution === "15minute" ? 900_000 : 3_600_000;
      end = (Math.floor(cursor / size) + 1) * size;
    }
    if (end <= cursor || result.length >= 100_000) throw new Error("Invalid or excessive interval grid");
    result.push({ start: cursor, end: Math.min(end, target.end) });
    cursor = end;
  }
  return result;
}
async function loadHistorical(data            , snapshot          , target       , resolution                                                   , zone        )                            {
  const rows = await data.statistics(snapshotIds(snapshot, target), target, resolution === "15minute" ? "5minute" : resolution, zone);
  return historical(snapshot, target, intervals(target, resolution, zone), rows);
}
async function loadLatestRolling(data            , snapshot          , at        , zone        , maxLagMs = 600_000) {
  if (!Number.isFinite(at) || !Number.isFinite(maxLagMs) || maxLagMs < 0 || maxLagMs > 3_600_000) throw new Error("Invalid rolling freshness limit");
  const step = 300_000, closedEnd = Math.floor(at / step) * step;
  const search = { start: Math.floor((closedEnd - 3_600_000 - maxLagMs) / step) * step, end: closedEnd };
  const rows = await data.statistics(snapshotIds(snapshot, search), search, "5minute", zone);
  let end = closedEnd, reason                = null;
  // Only meters active at the endpoint determine its age. Retired sources remain in the interval balance.
  while (true) {
    const ids = snapshotIds(snapshot, { start: end - 0.001, end });
    const ends = ids.map(id => Math.max(-Infinity, ...(rows[id] ?? []).filter(r => r.end <= end && r.end % step === 0).map(r => r.end)));
    const common = Math.min(...ends);
    if (!Number.isFinite(common)) { reason = "missing_rolling_statistics"; break; }
    if (at - common > maxLagMs) { reason = "stale_rolling_statistics"; break; }
    if (common === end) break;
    end = common;
  }
  const target = rollingHour(end);
  // Never search backwards past a hole or unavailable interval to manufacture a winner.
  const history = reason ? null : historical(snapshot, target, intervals(target, "5minute", zone), rows);
  const result = history ? history.totals : evaluate(snapshot, target, () => missing(reason ));
  return { requestedAt: at, range: target, dataThrough: reason ? null : end,
    lagMs: reason ? null : at - end, resolution: "5minute"         , result,
    largest: largest(result), history, reason, endpointPolicy: "completed_statistics"          };
}
function positive(reading         )          {
  return reading.value !== null && reading.value < 0 ? missing("negative_consumer_or_source") : reading;
}
function liveSources(snapshot          , states                                     , at        )          {
  const source = sourceParts(snapshot, { start: at - 0.001, end: at })[0] .sources;
  const grid = splitSigned(liveReading(states[source.gridPower]));
  const batteries = batteryDirections(source.batteries.map(b => liveReading(states[b.power])));
  return { gridImport: grid.positive, gridExport: grid.negative, solar: positive(liveReading(states[source.solarPower])),
    batteryCharge: batteries.charge, batteryDischarge: batteries.discharge };
}
function live(snapshot          , states                                     , at        )          {
  const consumers = snapshot.consumers.flatMap(c => {
    const binding = c.bindings.find(b => b.start <= at && (b.end === null || b.end > at));
    if (!binding) return [];
    return [{ id: c.id, parentId: binding.parentId ?? null,
      energy: binding.powerEntity ? positive(liveReading(states[binding.powerEntity])) : missing("missing_power_sensor") }];
  });
  const resolved = consumers.map(c => ({ ...c, parentId: consumers.some(p => p.id === c.parentId) ? c.parentId : null }));
  return balance(liveSources(snapshot, states, at), resolved);
}
async function loadRolling(data            , snapshot          , states                                     , at        , zone        ,
  options                                                                                                  = {}) {
  const target = rollingHour(at), step = 300_000;
  const center = { start: Math.ceil(target.start / step) * step, end: Math.floor(target.end / step) * step };
  const ids = snapshotIds(snapshot, target);
  const [rows, left, right] = await Promise.all([
    data.statistics(ids, center, "5minute", zone),
    data.counters(ids, { start: target.start - step, end: center.start + step }),
    data.counters(ids, { start: center.end - step, end: target.end }),
  ]);
  if (options.endpointPolicy === "estimate") {
    for (const id of ids) {
      const state = states[id];
      const last = right[id]?.at(-1);
      if (state && normalize(state.state, state.attributes.unit_of_measurement ?? "", "energy").value !== null && (!last || last.at < at)) {
        right[id] = [...(right[id] ?? []), { at, value: state.state, unit: state.attributes.unit_of_measurement ,
          issues: ["held_ha_state_endpoint", "freshness_unverified"] }];
      }
    }
  }
  const rawRead = (samples                                 )         => (id, interval, registryId) => {
    const key = registryId ?? snapshot.sourceRegistryIds?.[id] ?? id;
    return counterEnergy(samples[id] ?? [], interval, options.maxGapMs ?? step,
      snapshot.quality[key]?.intervals ?? [], options.quantum?.[id] ?? null, snapshot.observedFrom);
  };
  const parts        = [];
  if (target.start < center.start) parts.push({ range: { start: target.start, end: center.start }, result:
    evaluate(snapshot, { start: target.start, end: center.start }, rawRead(left)) });
  for (const interval of intervals(center, "5minute", zone)) {
    parts.push({ range: interval, result: evaluate(snapshot, interval, (id, span, ref) => reading(id, span, rows, snapshot, ref)) });
  }
  if (center.end < target.end) parts.push({ range: { start: center.end, end: target.end }, result:
    evaluate(snapshot, { start: center.end, end: target.end }, rawRead(right)) });
  const result = aggregate(parts, target);
  return { range: target, result, largest: largest(result), endpointPolicy: options.endpointPolicy ?? "strict" };
}


Object.assign(exports,{sourceParts,snapshotIds,historical,intervals,loadHistorical,loadLatestRolling,liveSources,live,loadRolling});
},
"data/periods.ts":(exports,load)=>{
const {range,} = load("data/model.ts");
                                                                                   
                                                                                                          
const formatters = new Map                             ();
function local(at        , zone        )        {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(at).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  return parts                    ;
}
const utc = (p       )         => Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
function instant(p       , zone        )         {
  let candidate = utc(p);
  for (let i = 0; i < 4; i++) {
    const adjustment = utc(p) - utc(local(candidate, zone));
    if (adjustment === 0) return candidate;
    candidate += adjustment;
  }
  throw new Error("Nonexistent local time");
}
function shift(p       , days        )        {
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { ...p, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}
function period(preset        , now        , zone        )        {
  const current = local(now, zone);
  const today = { ...current, hour: 0, minute: 0, second: 0 };
  let start = today, end = now;
  switch (preset) {
    case "today": break;
    case "yesterday": start = shift(today, -1); end = instant(today, zone); break;
    case "last7": start = shift(today, -6); break;
    case "last30": start = shift(today, -29); break;
    case "month": start = { ...today, day: 1 }; break;
    case "year": start = { ...today, month: 1, day: 1 }; break;
  }
  return range({ start: instant(start, zone), end });
}
const rollingHour = (now        )        => range({ start: now - 3_600_000, end: now });
function customDays(first        , lastInclusive        , zone        )        {
  function parse(date        )        {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid date");
    const [year, month, day] = date.split("-").map(Number)                            ;
    const p = { year, month, day, hour: 0, minute: 0, second: 0 };
    const d = new Date(utc(p));
    if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) throw new Error("Invalid date");
    return p;
  }
  return range({ start: instant(parse(first), zone), end: instant(shift(parse(lastInclusive), 1), zone) });
}
function previous(preset                   , selected       , zone        )               {
  range(selected);
  if (preset === "custom") return { start: selected.start - (selected.end - selected.start), end: selected.start };
  const move = (at        )                => {
    const p = local(at, zone);
    let shifted       ;
    if (preset === "month" || preset === "year") {
      const d = new Date(Date.UTC(p.year - (preset === "year" ? 1 : 0), p.month - 1 - (preset === "month" ? 1 : 0), 1));
      shifted = { ...p, year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
      if (new Date(Date.UTC(shifted.year, shifted.month, 0)).getUTCDate() < shifted.day) return null;
    } else shifted = shift(p, preset === "last7" ? -7 : preset === "last30" ? -30 : -1);
    try {
      const result = instant(shifted, zone);
      // Ambiguous repeated wall-clock times do not have one comparable endpoint.
      if (utc(local(result - 3_600_000, zone)) === utc(shifted) || utc(local(result + 3_600_000, zone)) === utc(shifted)) return null;
      return result;
    } catch { return null; }
  };
  const start = move(selected.start), end = move(selected.end);
  return start === null || end === null || end <= start ? null : { start, end };
}
class PeriodController    {
  revision = 0;
  selected       ;
  result           = null;
  constructor(initial       ) { this.selected = range(initial); }
  async select(next       , fetch                              )                   {
    this.selected = range(next);
    this.result = null;
    const revision = ++this.revision;
    const result = await fetch(this.selected);
    if (revision !== this.revision) return false;
    this.result = result;
    return true;
  }
}


Object.assign(exports,{local,instant,period,rollingHour,customDays,previous,PeriodController});
},
"chart.ts":(exports,load)=>{
const {stackParts,} = load("data/dashboard.ts");
                                             
const {esc,num,pct,clock,date,issueText} = load("format.ts");
const {chartSeries,seriesStyle} = load("series.ts");
                                                             

class HistoryChart {
          canvas                   ;         tooltip             ;         observer                ;
          history                  ;         consumers            ;         zone        ;
  hidden = new Set        (); mode               = 'bar'; totalLine = true;
          start = 0;         end        ;         selected = -1;         pinned = false;
          vehicles                     ;
  constructor(canvas                   , tooltip             , history                  , consumers            , zone        , vehicles                     =[]) {
    this.vehicles=vehicles;
    this.canvas=canvas;this.tooltip=tooltip;this.history=history;this.consumers=consumers;this.zone=zone;this.end=history.result.bins.length;
    this.observer=new ResizeObserver(()=>this.draw());this.observer.observe(canvas);
    canvas.onpointermove=e=>{if(!this.pinned && e.pointerType!=='touch')this.point(e);};
    canvas.onpointerdown=e=>{const before=this.selected,wasPinned=this.pinned;this.pinned=true;this.point(e);if(wasPinned&&before===this.selected)this.close();};
    canvas.onpointerleave=()=>{if(!this.pinned){this.selected=-1;this.tooltip.hidden=true;this.draw();}};
    canvas.onkeydown=e=>{
      if(e.key==='Escape'){this.close();return;}
      if(e.key==='ArrowRight'||e.key==='ArrowLeft') {e.preventDefault();this.pinned=true;
        this.selected=Math.max(this.start,Math.min(this.end-1,this.selected<0?this.start:this.selected+(e.key==='ArrowRight'?1:-1)));this.showTooltip();this.draw();}
    };
    this.draw();
  }
  destroy(){this.observer.disconnect();this.canvas.onpointermove=null;this.canvas.onpointerdown=null;this.canvas.onpointerleave=null;this.canvas.onkeydown=null;}
  close(){this.pinned=false;this.selected=-1;this.tooltip.hidden=true;this.draw();}
  zoom(direction        ){
    if(!direction){this.start=0;this.end=this.history.result.bins.length;}
    else {const size=this.end-this.start, next=Math.min(this.history.result.bins.length,Math.max(4,Math.round(size*(direction>0?.5:2))));
      const center=this.selected>=0?this.selected:(this.start+this.end)/2;this.start=Math.max(0,Math.min(this.history.result.bins.length-next,Math.round(center-next/2)));this.end=this.start+next;}
    this.selected=-1;this.pinned=false;this.tooltip.hidden=true;this.draw();
  }
  toggle(id       ){this.hidden.has(id)?this.hidden.delete(id):this.hidden.add(id);this.draw();}
  setVehicles(vehicles                     ){this.vehicles=vehicles;if(this.selected>=0)this.showTooltip();}
  get hasHiddenEnergy(){return this.history.result.bins.some(b=>stackParts(b.result,this.hidden)?.some(p=>p.kind==='hidden'&&p.value>0));}
          tone(id       ){return seriesStyle(id,this.consumers).color;}
          point(e             ){const box=this.canvas.getBoundingClientRect();const fraction=(e.clientX-box.left-43)/(box.width-55);
    this.selected=Math.max(this.start,Math.min(this.end-1,this.start+Math.floor(fraction*(this.end-this.start))));this.showTooltip();this.draw();}
          showTooltip(){
    const bin=this.history.result.bins[this.selected];if(!bin)return;
    const result=bin.result,flows=this.history.binFlows[this.selected] ;
    const row=(name       ,value       ,tone        )=>`<div class="row"><span>${tone?`<i class="swatch" style="--tone:${tone}"></i> `:''}${esc(name)}</span><span>${value}</span></div>`;
    this.tooltip.dataset.pinned=String(this.pinned);
    this.tooltip.innerHTML=`${this.pinned?'<button class="close-tooltip" data-close-tooltip aria-label="Sluit intervaldetails">Sluiten</button>':''}<strong>${esc(date(bin.range.start,this.zone,true))}<br>tot ${esc(date(bin.range.end,this.zone,true))}</strong>`+
      row(chartSeries.__total.label,`${num(result.household.value)} kWh`)+result.allocations.map(a=>row(this.consumers.find(c=>c.id===a.id)?.name??a.id,
        `${num(a.energy.value)} kWh · ${pct(a.share)}`,this.tone(a.id))+this.vehicleRows(a.id,bin.range)).join('')+
      row(chartSeries.__unallocated.label,`${num(result.unallocated.value)} kWh`,this.tone('__unallocated'))+
      (result.unresolved.value?row(chartSeries.__unresolved.label,`${num(result.unresolved.value)} kWh`,this.tone('__unresolved')):'')+
      `<hr>`+row('Zon',`${num(flows.solar.value)} kWh`)+row('Netafname / teruglevering',`${num(flows.gridImport.value)} / ${num(flows.gridExport.value)} kWh`)+
      row('Batterij laden / ontladen',`${num(flows.batteryCharge.value)} / ${num(flows.batteryDischarge.value)} kWh`)+
      (result.issues.length?`<p class="warning">${esc(issueText(result.issues))}</p>`:'');
    this.tooltip.hidden=false;
    this.canvas.setAttribute('aria-label',`Verbruik ${date(bin.range.start,this.zone,true)} tot ${date(bin.range.end,this.zone,true)}: ${num(result.household.value)} kilowattuur. ${issueText(result.issues)}`);
  }
          vehicleRows(consumerId       ,range                          ){
    const data=this.vehicles.find(v=>v.consumerId===consumerId),bin=data?.bins.find(b=>b.start===range.start&&b.end===range.end);
    if(!data||!bin||bin.total===null)return '';
    return data.profiles.filter(p=>(bin.energies[p.id]??0)>0).map(p=>`<div class="row vehicle-tooltip"><span>Auto: ${esc(p.name)}</span><span>${num(bin.energies[p.id] )} kWh</span></div>`).join('')+
      (bin.unknown>0?`<div class="row vehicle-tooltip"><span>Auto onbekend</span><span>${num(bin.unknown)} kWh</span></div>`:'');
  }
  draw(){
    const canvas=this.canvas,box=canvas.getBoundingClientRect(),width=box.width,height=box.height;
    if(width<60||height<60)return;const ratio=Math.min(devicePixelRatio||1,2);
    canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
    const ctx=canvas.getContext('2d');if(!ctx)return;ctx.scale(ratio,ratio);
    const left=43,top=15,right=12,bottom=30,w=width-left-right,h=height-top-bottom;
    const bins=this.history.result.bins.slice(this.start,this.end),count=bins.length;
    const max=Math.max(.1,...bins.map(b=>b.result.household.value??0))*1.12;
    const x=(index       )=>left+index*w/count,y=(value       )=>top+h-value/max*h;
    ctx.font='11px Roboto,system-ui,sans-serif';ctx.fillStyle='#aebacb';ctx.textAlign='right';
    for(let line=0;line<=4;line++){const value=max*line/4,yy=y(value);ctx.strokeStyle='#303845';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(width-right,yy);ctx.stroke();ctx.fillText(num(value),left-8,yy+4);}
    ctx.textAlign='left';ctx.fillText('kWh',0,10);
    bins.forEach((bin,index)=>{
      const parts=stackParts(bin.result,this.hidden),start=x(index),gap=this.mode==='bar'?Math.min(3,w/count*.18):0;
      if(parts){let base=0;for(const part of parts){ctx.fillStyle=this.tone(part.id);const yy=y(base+part.value),hh=part.value/max*h;
        ctx.fillRect(start+gap/2,yy,Math.max(.2,w/count-gap),hh);
        if(part.kind==='unresolved'||part.kind==='hidden'){ctx.save();ctx.beginPath();ctx.rect(start+gap/2,yy,w/count-gap,hh);ctx.clip();ctx.strokeStyle='#11141899';ctx.lineWidth=1;
          for(let dx=start-h;dx<start+w/count;dx+=7){ctx.beginPath();ctx.moveTo(dx,yy+hh);ctx.lineTo(dx+hh,yy);ctx.stroke();}ctx.restore();}base+=part.value;}
      }else{ctx.strokeStyle=chartSeries.__incomplete.color;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(start+1,top+h-7);ctx.lineTo(start+Math.max(2,w/count-1),top+h-7);ctx.stroke();}
    });
    if(this.totalLine){ctx.strokeStyle=chartSeries.__total.color;ctx.lineWidth=1.4;ctx.beginPath();let active=false;
      bins.forEach((bin,index)=>{const v=bin.result.household.value;if(v===null||v<0){active=false;return;}const xx=x(index)+w/count/2,yy=y(v);active?ctx.lineTo(xx,yy):ctx.moveTo(xx,yy);active=true;});ctx.stroke();}
    const labels=Math.max(2,Math.min(7,Math.floor(w/90)));ctx.fillStyle='#aebacb';ctx.textAlign='center';
    for(let i=0;i<labels;i++){const index=Math.round(i*(count-1)/(labels-1)),bin=bins[index];if(!bin)continue;
      const label=this.history.range.end-this.history.range.start<=90_000_000?clock(bin.range.start,this.zone):date(bin.range.start,this.zone);
      ctx.fillText(label,x(index)+w/count/2,height-7);}
    if(this.selected>=this.start&&this.selected<this.end){ctx.strokeStyle='#ffffffa0';ctx.lineWidth=1;const xx=x(this.selected-this.start)+w/count/2;ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,top+h);ctx.stroke();}
  }
}

Object.assign(exports,{HistoryChart});
},
"format.ts":(exports,load)=>{
                                               
                                             
                                                
const esc = (value         )         => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c] ));
const color = (value        )         => /^#[0-9a-f]{6}$/i.test(value) ? value : '#aebacb';
const number = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 2 });
const precise = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 3 });
const num = (value               )         => value === null ? '—' : (Math.abs(value)>0&&Math.abs(value)<.01?precise:number).format(value);
const energy = (reading                            )         => reading?.value === null || reading?.value === undefined ? '—' : `${num(reading.value)} <small>kWh</small>`;
const power = (reading                            )         => reading?.value === null || reading?.value === undefined ? 'Onbekend' :
  Math.abs(reading.value) >= 1000 ? `${num(reading.value/1000)} kW` : `${num(reading.value)} W`;
const pct = (value               )         => value === null ? '—' : `${num(value)}%`;
const date = (at        , zone        , time = false)         => new Intl.DateTimeFormat('nl-NL',
  {timeZone:zone, day:'numeric', month:'short', ...(time ? {hour:'2-digit',minute:'2-digit',timeZoneName:'shortOffset'} : {})}).format(at);
const clock = (at        , zone        )         => new Intl.DateTimeFormat('nl-NL', {timeZone:zone,hour:'2-digit',minute:'2-digit'}).format(at);
function periodContext(selection                ,range      ,zone       ,now       )                                         {
  const names={today:'Vandaag',yesterday:'Gisteren',last7:'Laatste 7 dagen',last30:'Laatste 30 dagen',month:'Deze maand',year:'Dit jaar',custom:'Eigen periode'};
  const day=new Intl.DateTimeFormat('nl-NL',{timeZone:zone,day:'numeric',month:'long',year:'numeric'});
  const first=day.format(range.start),last=day.format(range.end-1),includesToday=first!==last&&last===day.format(now);
  return {name:names[selection],days:first===last?first:`${first} – ${last}`,
    bounds:`Van ${date(range.start,zone,true)} tot ${date(range.end,zone,true)}${includesToday?' · Inclusief vandaag':''}`};
}
const icon = (name        )         => `<ha-icon icon="${esc(/^mdi:[a-z0-9-]+$/.test(name) ? name : 'mdi:power-plug')}"></ha-icon>`;
const issueText = (issues          )         => {
  const messages           = [];
  if (issues.some(i => ['negative_unallocated','negative_household','children_exceed_parent'].includes(i))) messages.push('In één of meer intervallen is een negatieve energiebalans gevonden; controleer meetgrenzen en gelijktijdigheid.');
  if (issues.some(i => ['unknown','unavailable','invalid','observer_gap','missing_interval','incomplete','sampling_gap','partial_measurement_binding'].includes(i))) messages.push('Meetgegevens ontbreken of zijn onderbroken.');
  if (issues.includes('partial_measurement_period')) messages.push('Een verbruiker is slechts een deel van deze periode gemeten.');
  if (issues.includes('historically_unobserved')) messages.push('Beschikbaarheid vóór de registratie is niet bevestigd.');
  if (issues.includes('freshness_unverified')) messages.push('Beschikbaarheid en nauwkeurigheid zijn niet onafhankelijk bevestigd.');
  return messages.join(' ') || (issues.length ? 'Meetkwaliteit is beperkt.' : '');
};

Object.assign(exports,{esc,color,num,energy,power,pct,date,clock,periodContext,icon,issueText});
},
"series.ts":(exports,load)=>{
const {stackParts,} = load("data/dashboard.ts");
                                             
const {color} = load("format.ts");

const chartSeries = {
  __unallocated: { label: 'Overig verbruik', color: '#7c8da4', marker: 'fill', description: 'Gemeten huishoudelijk verbruik min afzonderlijk gemeten verbruikers.' },
  __unresolved: { label: 'Verdeling onbekend', color: '#e8ba6a', marker: 'hatch', description: 'Huishoudelijk verbruik is bekend, maar ontbrekende verbruikersmetingen verhinderen de verdeling.' },
  __hidden: { label: 'Verborgen verbruikers', color: '#536b7e', marker: 'hatch', description: 'Samengevoegd gemeten verbruik van uitgeschakelde legendareeksen; blijft onderdeel van het totaal.' },
  __total: { label: 'Totaal huishouden', color: '#e9f2fc', marker: 'line', description: 'Totaallijn; wordt niet nogmaals opgeteld bij de stapel.' },
  __incomplete: { label: 'Meetgegevens onvolledig', color: '#f87171', marker: 'warning', description: 'Waarschuwingsmarkering voor ontbrekende of tegenstrijdige metingen; geen verbruikscategorie.' },
}         ;

function seriesStyle(id        , consumers            ) {
  const special = chartSeries[id                            ];
  const consumer = consumers.find(c => c.id === id);
  return special ?? { label: consumer?.name ?? id, color: color(consumer?.color ?? '#aebacb'), marker: 'fill', description: '' };
}

function consumerLegend(history                  , consumers            ) {
  const bins = history.result.bins;
  return consumers.flatMap(consumer => {
    const allocations = bins.flatMap(b => b.result.allocations.filter(a => a.id === consumer.id));
    if (!allocations.length) return [];
    const unknown = allocations.some(a => a.energy.value === null);
    const positive = allocations.some(a => a.energy.value !== null && a.energy.value > 0);
    const drawable = bins.some(b => stackParts(b.result)?.some(p => p.id === consumer.id && p.value > 0));
    const state = unknown ? positive ? '' : 'onbekend' : positive ? drawable ? '' : 'niet tekenbaar' : '0 kWh';
    return [{ id: consumer.id, ...seriesStyle(consumer.id, consumers), state }];
  });
}

Object.assign(exports,{chartSeries,seriesStyle,consumerLegend});
},
"view.ts":(exports,load)=>{
const {categoryEnergy,netBattery,netGrid,stackParts,visibleBalance,measuredBreakdown,} = load("data/dashboard.ts");
const {live,liveSources,} = load("data/pipeline.ts");
const {rank,sum,} = load("data/model.ts");
                                             
const {color,esc,energy,icon,num,pct,power,clock,date,issueText} = load("format.ts");
const {chartSeries,consumerLegend} = load("series.ts");
const {currentVehicle,} = load("data/vehicles.ts");

                           
                                                
                                                                                                                 
                                  
 
                                                                       
const tone = { solar:'#f5c65c',grid:'#71b7ec',battery:'#b69af7',home:'#8dd5c2',unallocated:chartSeries.__unallocated.color };
const seriesSwatch = (id                          ) => `<i aria-hidden="true" class="swatch ${chartSeries[id].marker}" style="--tone:${chartSeries[id].color}"></i>`;
const seriesLabel = (id                          ) => `<span class="muted" title="${esc(chartSeries[id].description)}">${seriesSwatch(id)} ${chartSeries[id].label}</span>`;
const empty = (text       ) => `<div class="empty">${icon('mdi:chart-box-outline')}<span>${esc(text)}</span></div>`;
const sourceRows = (flows             )        => [
  ['Netafname',flows?.gridImport,'+'],['Zonneproductie',flows?.solar,'+'],['Batterij ontladen',flows?.batteryDischarge,'+'],
  ['Teruglevering',flows?.gridExport,'−'],['Batterij laden',flows?.batteryCharge,'−']
].map(([name,value,sign])=>`<div class="balance-line"><span>${sign} ${name}</span><span>${energy(value           )}</span></div>`).join('');
function compare(current                  ,old                  )        {
  if(current?.value===null||current?.value===undefined||!old||old.value===null||old.value<=0)return '';
  const delta=(current.value-old.value)/old.value*100;
  return `<div class="subtle">${delta>0?'+':''}${num(delta)}% t.o.v. vorige periode</div>`;
}
function summaries(v         )        {
  const b=visibleBalance(v.history),f=v.history.result.totals.household.value===null?v.history.knownFlows:v.history.flows;
  const partial=v.history.coverage<1,subtitle=partial?'Subtotaal · bekende intervallen':'Geselecteerde periode';
  const comparable=v.history.numericalComplete&&v.previous?.numericalComplete;
  const old=comparable?v.previous :null;
  const card=(name       ,ic       ,t       ,value       ,detail       ,extra='')=>`<section class="panel summary" style="--tone:${t}"><h2>${icon(ic)}${name}</h2><div class="value">${value}</div>${extra}<div class="detail">${detail}</div></section>`;
  return card('Huishoudelijk verbruik','mdi:home-lightning-bolt',tone.home,energy(b?.household),subtitle,old?compare(b?.household,old.result.totals.household):'')+
    card('Zonneproductie','mdi:solar-power',tone.solar,energy(f?.solar),subtitle,old?compare(f?.solar,old.flows.solar):'')+
    card('Netbalans','mdi:transmission-tower',tone.grid,energy(f?netGrid(f):null),f?`Afname ${num(f.gridImport.value)} · terug ${num(f.gridExport.value)} kWh`:'Onvolledige meetgegevens',old&&f?compare(netGrid(f),netGrid(old.flows)):'')+
    card('Thuisbatterijen','mdi:battery-charging',tone.battery,energy(f?netBattery(f):null),f?`Laden ${num(f.batteryCharge.value)} · ontladen ${num(f.batteryDischarge.value)} kWh`:'Onvolledige meetgegevens')+
    card('EV laden','mdi:ev-station','#38BDF8',energy(categoryEnergy(v.snapshot,b,'ev')),subtitle,old?compare(categoryEnergy(v.snapshot,b,'ev'),categoryEnergy(v.snapshot,old.result.totals,'ev')):'');
}
function rollingView(v         )        {
  const r=v.rolling,winner=r?.largest.winner;
  const available=!winner&&!r?.largest.complete&&r?.history?measuredBreakdown(r.history).consumers.filter(c=>c.energy.value!==null&&c.energy.value>0).sort((a,b)=>b.energy.value -a.energy.value ||a.id.localeCompare(b.id))[0]:null;
  const selected=winner??available,c=selected?v.snapshot.consumers.find(c=>c.id===selected.id):null;
  const window=r?.dataThrough?`Van ${date(r.range.start,v.zone,true)} tot ${date(r.range.end,v.zone,true)}`:'Geen volledig meetvenster beschikbaar';
  const lag=r?.dataThrough?`${Math.max(0,Math.round((r.requestedAt-r.range.end)/60000))} min achterstand`:'';
  const detail=winner?`${pct(winner.share)} van het huishouden in dit meetvenster${r?.largest.ties.length?' · gedeelde plaats':!r?.largest.certain?' · voorlopig':''}`:available?`Onvolledige vergelijking · ${measuredTime(available.measuredMs,r .range.end-r .range.start)} · een andere verbruiker kan hoger zijn`:r?.largest.complete?'Geen positief gemeten verbruik':r?.reason?'Geen recente energiestatistieken':'Onvoldoende meetgegevens';
  return `<header class="scope-head"><div><h2 id="rolling-heading">Laatste 60 minuten</h2><p class="scope-context">${esc(window)}</p></div><span class="muted">${esc(lag)}</span></header><section class="panel rolling-card" style="--tone:${c?color(c.color):'#aebacb'}"><div><h3>${icon(c?.icon??'mdi:clock-outline')}${available?'Hoogste gemeten verbruik':'Grootste gemeten verbruiker'}</h3><div class="leader-name">${esc(c?.name??(r?.largest.complete?'Geen verbruik gemeten':'Meetvenster onvolledig'))}</div></div><div class="value">${selected?energy(selected.energy):'—'}</div><p class="detail">${esc(detail)}</p></section>`;
}
const measuredTime=(known       ,total       )=>total>3600000?`Meetdekking ${pct(known/total*100)}`:`Gemeten in ${num(known/60000)} van ${num(total/60000)} min`;
function currentView()        {
  return `<section id="current-scope" class="scope-section" data-time-scope="live" aria-labelledby="live-heading" hidden><header class="scope-head"><div><h2 id="live-heading">Nu · live</h2><p class="scope-context" id="live-clock"></p></div></header><div class="live-layout"><section class="panel flow-panel"><div class="panel-head"><div><h3>Energiestromen</h3><p>Actueel vermogen · AC-meetgrens</p></div>${icon('mdi:lightning-bolt')}</div><div id="live-flow"></div></section><div class="equipment" id="equipment"></div></div></section>`;
}
function historicalView(v         )        {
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
function vehicleView(v         )        {
  if(!v.vehicles?.length)return '';
  return v.vehicles.map(data=>`<section class="panel vehicle-panel"><div class="panel-head"><div><h2>EV-verbruik per auto</h2><p>${data.complete?'Geselecteerde periode':'Subtotaal · bekende EV-intervallen'} · toewijzing via laadpas</p></div><span class="muted">EV-totaal ${energy(data.total)}</span></div><div class="vehicle-breakdown">${data.profiles.map(p=>`<div><span>${icon('mdi:car')}${esc(p.name)}</span><strong>${energy(data.totals[p.id])}</strong></div>`).join('')}<div><span>${icon('mdi:car-question')}Auto onbekend</span><strong>${energy(data.unknown)}</strong></div></div>${!data.available?'<p class="warning">Autoherkenning niet beschikbaar.</p>':''}${data.unknown.value!==null&&data.unknown.value>0?'<p class="muted">Onbekende pas of niet eenduidig meetinterval.</p>':''}</section>`).join('');
}
function donut(v         ,b                                     )        {
  const total=b.total.value ;
  const entries=b.parts .filter(p=>p.value>0).map(p=>({name:p.id==='__unresolved'?chartSeries.__unresolved.label:p.id==='__unallocated'?chartSeries.__unallocated.label:v.snapshot.consumers.find(c=>c.id===p.id)?.name??'Onbekend',
    tone:p.id==='__unresolved'?chartSeries.__unresolved.color:p.id==='__unallocated'?tone.unallocated:color(v.snapshot.consumers.find(c=>c.id===p.id)?.color??'#aebacb'),unknown:p.id==='__unresolved',value:p.value}));
  let offset=0;const circles=entries.map(p=>{const size=total>0?p.value/total*100:0;const circle=`<circle cx="100" cy="100" r="72" fill="none" stroke="${p.unknown?'url(#distribution-unknown)':p.tone}" stroke-width="24" pathLength="100" stroke-dasharray="${size} ${100-size}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)"><title>${esc(p.name)}: ${num(p.value)} kWh · ${pct(size)}</title></circle>`;offset+=size;return circle;}).join('');
  return `<div class="donut-area"><svg viewBox="0 0 200 200" role="img" aria-label="Verdeling totaal ${num(total)} kilowattuur"><defs><pattern id="distribution-unknown" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="${chartSeries.__unresolved.color}"/><path d="M0 0L6 6" stroke="#5b4830" stroke-width="2"/></pattern></defs><circle cx="100" cy="100" r="72" fill="none" stroke="#303845" stroke-width="24"/>${circles}<text x="100" y="98" text-anchor="middle" fill="#edf2f7" font-size="23" font-weight="600">${num(total)}</text><text x="100" y="120" text-anchor="middle" fill="#aebacb" font-size="12">kWh totaal</text></svg><div class="distribution-list">${entries.map(p=>`<div><div class="name" title="${esc(p.name)}"><i class="swatch ${p.unknown?'hatch':''}" style="--tone:${p.tone}"></i> ${esc(p.name)}</div><div class="amount">${num(p.value)} kWh · ${pct(total>0?p.value/total*100:null)}</div></div>`).join('')||'<p class="muted">Geen verbruik gemeten.</p>'}</div></div>`;
}
function ranking(v         ,b                                     )        {
  const negatives=v.history.result.bins.flatMap(bin=>bin.result.unallocated.value!==null&&bin.result.unallocated.value<0?[bin.result.unallocated]:[]);
  const ranked=[...b.consumers].sort((a,b)=>(b.energy.value??-Infinity)-(a.energy.value??-Infinity)||a.id.localeCompare(b.id)),largest=ranked[0]?.energy.value??0;
  const items=ranked.map(a=>{const c=v.snapshot.consumers.find(c=>c.id===a.id);const partial=a.measuredMs<a.activeMs;
    return `<div style="--tone:${color(c?.color??'#aebacb')}"><div class="rank-head">${icon(c?.icon??'mdi:power-plug')}<span class="name" title="${esc(c?.name??a.id)}">${esc(c?.name??a.id)}</span><span class="amount">${energy(a.energy)}</span></div><div class="rank-meta"><span>${a.energy.value===null?'Geen bruikbare metingen':partial?measuredTime(a.measuredMs,a.activeMs):a.activeMs<v.history.range.end-v.history.range.start?'Vanaf meetstart':'Gemeten aandeel'}</span><span>${pct(a.share)}</span></div><div class="bar"><span style="width:${a.energy.value!==null&&largest>0?Math.min(100,Math.max(0,a.energy.value/largest*100)):0}%"></span></div></div>`;
  }).join('');
  const inactive=v.snapshot.consumers.filter(c=>!b.consumers.some(a=>a.id===c.id));
  return `<div class="ranking">${items||'<p class="muted">Geen verbruikers gemeten in deze periode.</p>'}${inactive.map(c=>`<div class="muted">${esc(c.name)} · ${c.bindings.some(binding=>binding.start<v.history.range.end&&(binding.end===null||binding.end>v.history.range.start))?'geen bruikbaar interval':'buiten meetperiode'}</div>`).join('')}</div><div class="balance-line residual"><span><i class="swatch" style="--tone:${tone.unallocated}"></i> ${chartSeries.__unallocated.label}${b.unallocatedMs<b.coveredMs?' · bekend subtotaal':''}</span><span>${energy(b.unallocated)}</span></div>${negatives.length?`<p class="warning">Negatief restant in meetintervallen: ${energy(sum(negatives))} · meetbalans controleren.</p>`:b.issues.includes('negative_unallocated')?'<p class="warning">Negatief restant: meetbalans controleren.</p>':''}`;
}
function liveView(v         ,states                                 ,at       )        {
  const b=live(v.snapshot,states,at),s=liveSources(v.snapshot,states,at);
  const node=(x       ,y       ,label       ,value       ,t       )=>`<g><rect x="${x-48}" y="${y-26}" width="96" height="52" rx="10" fill="#222e3b" stroke="#405368"/><text x="${x}" y="${y-5}" text-anchor="middle" fill="#c6d0dd" font-size="11">${esc(label)}</text><text x="${x}" y="${y+14}" text-anchor="middle" fill="${t}" font-size="13" font-weight="600">${esc(value)}</text></g>`;
  const arrow=(path       ,t       ,m        )=>`<path d="${path}" fill="none" stroke="${m.value===null?'#5c6571':m.value>0?t:'#364454'}" stroke-width="${m.value&&m.value>0?2.5:1}" ${m.value===null?'stroke-dasharray="4 4"':''} marker-end="url(#${m.value===null?'unknown':t.slice(1)})"/>`;
  const markers=[...Object.values(tone),'#5c6571'].map(t=>`<marker id="${t==='#5c6571'?'unknown':t.slice(1)}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${t}"/></marker>`).join('');
  const top=rank(b).slice(0,4),other=rank(b).slice(4);const list=(name       ,value       ,t       )=>`<div class="row"><span><i class="swatch" style="--tone:${t}"></i> ${esc(name)}</span><strong>${esc(value)}</strong></div>`;
  return `<div class="flow-content"><div><svg viewBox="0 0 360 225" role="img" aria-label="Live energiestromen: huishouden ${esc(power(b.household))}"><defs>${markers}</defs>
    ${arrow('M180 59 V91',tone.solar,s.solar)}${arrow('M101 112 H126',tone.grid,s.gridImport)}${arrow('M126 130 H101',tone.grid,s.gridExport)}${arrow('M234 112 H259',tone.battery,s.batteryCharge)}${arrow('M259 130 H234',tone.battery,s.batteryDischarge)}
    ${node(180,32,'Zon',power(s.solar),tone.solar)}${node(52,121,'Elektriciteitsnet',power(netGrid(s)),tone.grid)}${node(180,121,'Huishouden',power(b.household),tone.home)}${node(308,121,'Batterijen',power(netBattery(s)),tone.battery)}
    <text x="180" y="180" text-anchor="middle" fill="#aebacb" font-size="10">Net: afname ${esc(power(s.gridImport))} · terug ${esc(power(s.gridExport))}</text><text x="180" y="198" text-anchor="middle" fill="#aebacb" font-size="10">Batterij: laden ${esc(power(s.batteryCharge))} · ontladen ${esc(power(s.batteryDischarge))}</text><text x="180" y="217" text-anchor="middle" fill="#aebacb" font-size="10">${esc(clock(at,v.zone))} · actuele sensorstanden</text></svg></div><div class="flow-consumers"><p class="muted">Binnen het huishouden</p>${top.map(a=>{const c=v.snapshot.consumers.find(c=>c.id===a.id);return list(c?.name??a.id,power(a.energy),color(c?.color??'#aebacb'));}).join('')}${other.length?list(`Overige gemeten (${other.length})`,power(sum(other.map(a=>a.energy))),'#536b7e'):''}${b.allocations.filter(a=>a.energy.value===null).map(a=>list(v.snapshot.consumers.find(c=>c.id===a.id)?.name??a.id,'Onbekend','#aebacb')).join('')}${list(chartSeries.__unallocated.label,power(b.unallocated),tone.unallocated)}${b.issues.some(i=>['negative_unallocated','negative_household','children_exceed_parent'].includes(i))?'<p class="warning">Meetbalans wijkt af.</p>':''}</div></div>`;
}
function equipmentView(v         ,states                                 ,at       ,equipment          )        {
  const b=live(v.snapshot,states,at),f=liveSources(v.snapshot,states,at),ev=categoryEnergy(v.snapshot,b,'ev');
  const card=(label       ,ic       ,t       ,value       ,detail       ,extra='')=>`<section class="panel" style="--tone:${t}"><div class="status-title">${icon(ic)}<h3>${label}</h3></div><div class="equipment-value">${esc(value)}</div>${extra}<div class="equipment-details">${detail}</div></section>`;
  const soc=equipment.soc.map((id,i)=>{const state=id?states[id]:undefined;const n=state&&state.state!==''&&state.attributes.unit_of_measurement==='%'&&Number.isFinite(Number(state.state))?Number(state.state):null;return `<span>Batterij ${i+1}: ${n!==null&&n>=0&&n<=100?num(n)+'%':'onbekend'}</span>`;}).join('');
  const translations                      ={suspended:'Laden onderbroken',charging:'Aan het laden',error:'Foutmelding',fault:'Storing',invalid:'Ongeldige status',no_ev_connected:'Geen auto aangesloten'};
  const status=equipment.evStatus.map(id=>states[id]?.state).filter(s=>typeof s==='string'&&!['unknown','unavailable'].includes(s          )).map(s=>translations[String(s)]??String(s));
  const noVehicle=equipment.evStatus.some(id=>states[id]?.state==='no_ev_connected');
  const vehicleNames=(v.vehicles??[]).map(data=>currentVehicle(data,at));
  const vehicleLabel=v.vehicles?.length&&!noVehicle?`<p class="vehicle-current">${icon('mdi:car')} Huidige sessie: ${esc(vehicleNames.filter(Boolean).join(' · ')||'Auto onbekend')}</p>`:'';
  return card('Zonnepanelen','mdi:solar-power',tone.solar,power(f.solar),'<span>Eigen Enphase-meting</span>')+
    card('Thuisbatterijen','mdi:battery-charging',tone.battery,power(netBattery(f)),`<span>Laden ${esc(power(f.batteryCharge))}</span><span>Ontladen ${esc(power(f.batteryDischarge))}</span>`,`<div class="soc">${soc||'<span>Laadtoestand onbekend</span>'}</div>`)+
    card('Peblar laadpaal','mdi:ev-station','#38BDF8',power(ev),'<span>Onderdeel huishouden</span>',vehicleLabel+(status.length?`<p class="muted">${esc(status.join(' · '))}</p>`:''));
}

Object.assign(exports,{summaries,rollingView,currentView,historicalView,vehicleView,liveView,equipmentView});
},
"data/vehicles.ts":(exports,load)=>{
const {measure,} = load("data/model.ts");
const {queryPlan,} = load("data/dashboard.ts");
                                                                          
                                                

                                                                                                                                                                                         
                                  
                                                                                                                                     
 
                                                                                                                     
                                     
                                                                                                 
                                                                                        
                                        
 

function parseVehicleSessions(input         , consumerId        )                  {
  if (!input || typeof input !== 'object') throw new Error('Invalid vehicle session response');
  const d = input                   ;
  if (d.counterUnit !== undefined && d.counterUnit !== 'mWh') throw new Error('Unsupported session counter unit');
  const counter = (v         )                => {if(v === undefined || v === null)return null;if(!Number.isSafeInteger(v)||Number(v)<0)throw new Error('Invalid session counter');return Number(v);};
  if (d.consumerId !== consumerId || !/^sensor\.[a-z0-9_]+$/.test(d.energyEntity) ||
      !Number.isFinite(d.dataThrough) || d.dataThrough < 0 || !Number.isFinite(d.queryStart) || d.queryStart > d.dataThrough || !Array.isArray(d.sessions) || d.sessions.length > 5000) throw new Error('Invalid vehicle session response');
  const seen = new Set        ();
  const sessions = d.sessions.map(s => {
    if (!s || typeof s !== 'object' || !Number.isSafeInteger(s.number) || s.number < 0 || seen.has(s.number) ||
        !Number.isFinite(s.start) || s.start < 0 || s.start > d.dataThrough ||
        (s.end !== null && (!Number.isFinite(s.end) || s.end < s.start || s.end > d.dataThrough)) ||
        typeof s.valid !== 'boolean' || (s.vehicleId !== null && typeof s.vehicleId !== 'string')) throw new Error('Invalid vehicle session');
    seen.add(s.number);
    return { number: s.number, start: s.start, end: s.end, valid: s.valid, vehicleId: s.vehicleId,
      startCounter:counter(s.startCounter),endCounter:counter(s.endCounter) };
  });
  return { consumerId: d.consumerId, energyEntity: d.energyEntity, dataThrough: d.dataThrough, queryStart: d.queryStart, sessions, counterUnit:d.counterUnit };
}

function vehicleForInterval(data                        , interval       , profileIds             )                {
  if (!data || interval.start < data.queryStart || interval.end > data.dataThrough) return null;
  const matches = data.sessions.filter(s => s.start < interval.end && (s.end ?? data.dataThrough) > interval.start);
  if (matches.length !== 1) return null;
  const s = matches[0] ;
  return s.valid && s.vehicleId !== null && profileIds.has(s.vehicleId) && s.start <= interval.start &&
    (s.end ?? data.dataThrough) >= interval.end ? s.vehicleId : null;
}

function splitInterval(data                     ,row             ,left            ,ids            )                                                 {
  const total=row.change ,none={energies:{},unknown:total};
  if(!data||row.start<data.queryStart||row.end>data.dataThrough)return none;
  const right=row.state??null;
  const epsilon=1e-8*Math.max(1,total);
  if(left!==null&&right!==null&&(!Number.isFinite(left)||!Number.isFinite(right)||right<left||Math.abs(right-left-total)>epsilon))return none;
  const full=vehicleForInterval(data,row,ids);if(full)return {energies:{[full]:total},unknown:0};
  if(data.counterUnit!=='mWh'||left===null||right===null||!Number.isFinite(left)||!Number.isFinite(right))return none;
  const sessions=data.sessions.filter(s=>s.start<row.end&&(s.end??data.dataThrough)>row.start).sort((a,b)=>a.start-b.start);
  if(sessions.some((s,i)=>!s.valid||(i>0&&(sessions[i-1] .end??data.dataThrough)>s.start)))return none;
  // Peblar's native Wh register truncates the finer session mWh counter to whole Wh.
  const counter=(v                      )=>v!==null&&v!==undefined&&Number.isSafeInteger(v)&&v>=0?Math.floor(v/1000)/1000:null;
  let cursor=left,known=0;const energies                      ={};
  for(const s of sessions){
    let start=s.start<=row.start?left:counter(s.startCounter),end=s.end===null||s.end>=row.end?right:counter(s.endCounter);
    if(start===null||end===null||start<cursor-epsilon||end<start-epsilon||end>right+epsilon)return none;
    start=Math.max(cursor,start);end=Math.min(right,Math.max(start,end));cursor=end;
    if(s.vehicleId!==null&&ids.has(s.vehicleId)){const value=end-start;energies[s.vehicleId]=(energies[s.vehicleId]??0)+value;known+=value;}
  }
  if(known>total+epsilon)return none;
  const unknown=total-known;return {energies,unknown:Math.abs(unknown)<=epsilon?0:unknown};
}

function attributeVehicles(snapshot          , consumer          , history                  ,
  data                        , rows                                )                     {
  const profiles = (snapshot.vehicleProfiles ?? []).filter(p => p.consumerId === consumer.id).map(p => ({ id: p.id, name: p.name }));
  const ids = new Set(profiles.map(p => p.id));
  const totals = Object.fromEntries(profiles.map(p => [p.id, 0]));
  const states = new Map(Object.entries(rows).map(([id,list])=>[id,new Map(list.map(r=>[r.end,r.state??null]))]));
  let total = 0, unknown = 0, known = 0, complete = history.coverage === 1;
  const useSubtotal = history.result.totals.household.value === null;
  const bins = history.result.bins.map(bin => {
    const parent = bin.result.allocations.find(a => a.id === consumer.id)?.energy.value;
    const energies = Object.fromEntries(profiles.map(p => [p.id, 0]));
    let remainder = 0;
    if (parent === null || parent === undefined || parent < 0 || (useSubtotal && bin.result.household.value === null)) {
      complete = false;
      return { ...bin.range, energies, unknown: 0, total: null };
    }
    known++;
    total += parent;
    const binding = consumer.bindings.find(b => b.start <= bin.range.start && (b.end === null || b.end >= bin.range.end));
    const relevant = binding ? (rows[binding.energyEntity] ?? []).filter(r => r.start >= bin.range.start && r.end <= bin.range.end) : [];
    let cursor = bin.range.start, growth = 0;
    const valid = relevant.length > 0 && relevant.every(r => {
      if (r.start !== cursor || r.end <= r.start || r.change === null || !Number.isFinite(r.change) || r.change < 0) return false;
      cursor = r.end; growth += r.change; return true;
    }) && cursor === bin.range.end && Math.abs(growth - parent) <= 1e-8 * Math.max(1, parent);
    if (valid && data?.energyEntity === binding?.energyEntity) {
      for (const row of relevant) {
        const split=splitInterval(data,row,states.get(binding .energyEntity)?.get(row.start)??null,ids);
        for(const [id,value] of Object.entries(split.energies))energies[id] +=value;
        remainder+=split.unknown;
      }
    } else remainder = parent;
    for (const id of ids) totals[id]  += energies[id] ;
    unknown += remainder;
    return { ...bin.range, energies, unknown: remainder, total: parent };
  });
  const issue = complete ? [] : ['partial_coverage'];
  return { consumerId: consumer.id, profiles, sessions: data, available: data !== null, complete,
    bins, total: measure(known ? total : null, issue), unknown: measure(known ? unknown : null, issue),
    totals: Object.fromEntries(profiles.map(p => [p.id, measure(known ? totals[p.id]  : null, issue)])) };
}

async function loadVehicleAttributions(connection            , entryId        , data            ,
  snapshot          , history                  , now        , zone        )                                {
  const consumers = snapshot.consumers.filter(c => (snapshot.vehicleProfiles ?? []).some(p => p.consumerId === c.id));
  return Promise.all(consumers.map(async consumer => {
    const ids = [...new Set(consumer.bindings.filter(b => b.start < history.range.end && (b.end === null || b.end > history.range.start)).map(b => b.energyEntity))];
    const sessions = connection.callWS         ({ type: 'dynamic_energy_dashboard/vehicle_sessions', entry_id: entryId,
      consumer_id: consumer.id, start: history.range.start, end: now }).then(r => parseVehicleSessions(r, consumer.id)).catch(() => null);
    let rows = history.rows ?? {};
    if (ids.length) {
      try {
        const plan = queryPlan(history.range, history.resolution==='15minute'?'15minute':'hour', zone);
        const groups = await Promise.all(plan.map(p => data.statistics(ids, {start:p.range.start-(p.period==='5minute'?300000:3600000),end:p.range.end}, p.period, zone, true)));
        rows = Object.fromEntries(ids.map(id => [id, groups.flatMap((g,i)=>(g[id]??[]).filter(r=>
          (r.start>=plan[i] .range.start&&r.end<=plan[i] .range.end)||(i===0&&r.end===plan[i] .range.start))).sort((a,b)=>a.start-b.start)]));
      } catch { rows = {}; }
    }
    return attributeVehicles(snapshot, consumer, history, await sessions, rows);
  }));
}

function currentVehicle(data                    , at        )                {
  const sessions = data.sessions;
  if (!sessions || at < sessions.dataThrough || at - sessions.dataThrough > 120000) return null;
  const open = sessions.sessions.filter(s => s.end === null && s.start <= at);
  if (open.length !== 1 || !open[0] .valid) return null;
  return data.profiles.find(p => p.id === open[0] .vehicleId)?.name ?? null;
}

Object.assign(exports,{parseVehicleSessions,vehicleForInterval,attributeVehicles,loadVehicleAttributions,currentVehicle});
},
"styles.ts":(exports,load)=>{
const styles = `
:host{display:block;container-type:inline-size;color:#edf2f7;background:#111418;font:14px/1.45 var(--paper-font-body1_-_font-family,Roboto,system-ui,sans-serif);color-scheme:dark;--muted:#aebacb;--border:#303845;--panel:#1b2027;--accent:#38bdf8;font-variant-numeric:tabular-nums}
*{box-sizing:border-box}::selection{background:#155e75;color:#fff}button,input,select{font:inherit}button{min-height:44px;cursor:pointer;color:inherit;background:#222a35;border:1px solid var(--border);border-radius:8px;padding:8px 13px;transition:background .15s}button:hover{background:#313d4d}button[aria-pressed=true],button.active{background:#123b51;border-color:#38bdf8;color:#e2f6ff}button:disabled{cursor:default;opacity:.45}button:focus-visible,input:focus-visible,select:focus-visible,canvas:focus-visible,summary:focus-visible{outline:2px solid #7dd3fc;outline-offset:3px}input,select{min-height:44px;color:inherit;background:#111820;border:1px solid var(--border);border-radius:8px;padding:7px 10px;caret-color:var(--accent)}h1,h2,h3,p{margin:0}h1{font-size:24px;font-weight:600;letter-spacing:-.02em}h2{font-size:16px;font-weight:600}h3{font-size:14px;font-weight:500}small,.muted{color:var(--muted);font-size:12px}.page{max-width:1800px;margin:auto;padding:20px;display:grid;gap:16px}.heading,.panel-head,.row,.legend,.controls,.dates{display:flex;align-items:center;gap:10px}.heading{justify-content:space-between;flex-wrap:wrap}.heading p{margin-top:2px}.periods{display:flex;gap:5px;flex-wrap:wrap}.periods button{padding-inline:11px}.period-info{font-size:12px;color:var(--muted);margin-top:7px}.dates{flex-wrap:wrap;margin-top:12px}.dates label{display:grid;gap:4px}.dates[hidden]{display:none}.summaries{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}.panel{background:var(--panel);border:1px solid var(--border);border-radius:14px;min-width:0;padding:18px}.summary{padding:15px;min-height:149px;display:flex;flex-direction:column;gap:8px}.summary h2{font-size:13px;font-weight:400;color:#c6d0dd;display:flex;gap:8px;align-items:center}.summary ha-icon{--mdc-icon-size:20px;color:var(--tone,#aebacb)}.summary .value{font-size:25px;font-weight:600;line-height:1.2;overflow-wrap:anywhere}.summary .value small{font-size:14px;font-weight:400}.summary .detail{font-size:12px;color:var(--muted);margin-top:auto}.summary .leader-name{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.summary .subtle{font-size:11px}.primary{display:grid;grid-template-columns:minmax(0,2.3fr) minmax(310px,1fr);gap:16px}.analysis{display:grid;grid-template-columns:1fr 1fr 1.25fr;gap:16px}.equipment{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.panel-head{justify-content:space-between;align-items:flex-start;margin-bottom:14px;flex-wrap:wrap}.panel-head p{font-size:12px;color:var(--muted);margin-top:4px}.controls{gap:5px;flex-wrap:wrap}.controls button{min-width:44px;padding:7px 10px;font-size:12px}.chart-wrap{position:relative;height:290px}.chart-wrap canvas{width:100%;height:100%;display:block;touch-action:pan-y;border-radius:6px}.chart-status{min-height:20px;font-size:12px;color:var(--muted);margin-top:4px}.legend{flex-wrap:wrap;gap:4px 12px;margin-top:9px}.legend button{font-size:12px;border:0;background:none;padding:4px 0;min-height:44px;color:#cbd5e1;display:flex;align-items:center;gap:7px}.legend button[aria-pressed=false]{opacity:.55;text-decoration:line-through}.swatch{display:inline-block;width:9px;height:9px;border-radius:3px;background:var(--tone);flex:none}.tooltip{position:absolute;z-index:3;inset:8px 8px auto auto;width:min(360px,calc(100% - 16px));max-height:260px;overflow:auto;background:#111820f7;border:1px solid #58687b;border-radius:10px;padding:12px;pointer-events:none;font-size:12px}.tooltip[hidden]{display:none}.tooltip[data-pinned=true]{pointer-events:auto;overscroll-behavior:contain;touch-action:pan-y}.close-tooltip{float:right;margin:0 0 5px 8px;padding:5px 9px;font-size:12px}.tooltip strong{display:block;margin-bottom:7px}.tooltip .row{justify-content:space-between;gap:8px;padding:2px 0}.tooltip .row span:first-child{min-width:0;overflow-wrap:anywhere}.tooltip .warning{margin-top:6px}.balance-list{display:grid;gap:10px}.balance-line{display:flex;justify-content:space-between;gap:12px;font-size:13px}.balance-line.total{border-top:1px solid var(--border);padding-top:12px;font-size:15px;font-weight:600}.balance-line small{font-size:11px}.warning{color:#fcd28a;font-size:12px}.notice{color:#d0d9e5;font-size:12px}.quality{margin-top:12px;padding-top:10px;border-top:1px solid var(--border)}details summary{cursor:pointer;min-height:32px;color:#fcd28a;font-size:12px}details p{color:var(--muted);font-size:12px;max-width:75ch;padding:5px 0}.donut-area{display:grid;grid-template-columns:minmax(130px,1fr) minmax(100px,1fr);align-items:center;gap:12px}.donut-area svg{width:100%;max-height:190px}.distribution-list{display:grid;gap:8px;min-width:0;max-height:200px;overflow:auto;scrollbar-color:#58687b #1b2027}.distribution-list .name{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.distribution-list .amount{font-size:11px;color:var(--muted)}.ranking{display:grid;gap:13px;max-height:265px;overflow:auto;padding-right:5px;scrollbar-color:#58687b #1b2027}.rank-head{display:flex;align-items:center;gap:8px;font-size:13px}.rank-head ha-icon{--mdc-icon-size:18px;color:var(--tone)}.rank-head .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rank-head .amount{white-space:nowrap}.rank-meta{display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin:3px 0 4px 26px}.bar{height:5px;background:#303845;border-radius:5px;margin-left:26px;overflow:hidden}.bar span{display:block;height:100%;background:var(--tone);border-radius:5px}.residual{margin-top:13px;border-top:1px solid var(--border);padding-top:12px}.flow-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:center;gap:4px;margin:12px 0}.flow-node{text-align:center;font-size:12px}.flow-node ha-icon{--mdc-icon-size:24px;display:block;margin:0 auto 4px;color:var(--tone)}.flow-node strong{display:block;font-size:14px;margin-top:4px}.flow-node.home{background:#222e3b;padding:14px 3px;border-radius:12px;border:1px solid #4b657d}.flow-lines svg{width:100%;height:96px;display:block}.flow-lines text{font:11px Roboto,system-ui;fill:#aebacb}.flow-consumers{display:grid;gap:7px;margin-top:12px}.flow-consumers .row{justify-content:space-between;font-size:12px}.flow-consumers .row span:first-child{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.status-title{display:flex;align-items:center;gap:10px;margin-bottom:9px}.status-title ha-icon{--mdc-icon-size:23px;color:var(--tone)}.status-title .tag{margin-left:auto;color:var(--muted);font-size:11px}.equipment-value{font-size:25px;font-weight:600;margin-bottom:6px}.equipment-details{font-size:12px;color:var(--muted);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.soc{display:flex;gap:12px;flex-wrap:wrap;margin:7px 0;font-size:12px}.empty{min-height:160px;display:grid;place-content:center;text-align:center;gap:7px;color:var(--muted);font-size:13px}.empty ha-icon{margin:0 auto;--mdc-icon-size:28px}.skeleton{height:20px;background:#2a3441;border-radius:5px;margin:8px 0;max-width:70%}.skeleton.big{height:34px;max-width:80%}.error{padding:16px;border:1px solid #a96d40;border-radius:12px;background:#30251e;color:#ffddb0;display:flex;justify-content:space-between;gap:16px;align-items:center}.footnote{font-size:11px;color:var(--muted);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@container(min-width:1600px){.chart-wrap{height:330px}.summary{min-height:155px}.summary .value{font-size:29px}}
@container(max-width:1200px){.summaries{grid-template-columns:repeat(3,minmax(0,1fr))}.summary{min-height:132px}.primary{grid-template-columns:minmax(0,1.8fr) minmax(280px,1fr)}.analysis{grid-template-columns:1fr 1fr}.analysis .rank-panel{grid-column:1/-1}.ranking{grid-template-columns:repeat(2,minmax(0,1fr));max-height:none}.donut-area{grid-template-columns:minmax(140px,1fr) 1fr}}
@container(max-width:850px){.page{padding:12px;gap:12px}.primary{grid-template-columns:1fr}.flow-panel .flow-content{display:grid;grid-template-columns:1fr 1fr;gap:20px}.analysis{gap:12px}.equipment{gap:12px}.panel{padding:14px}.summary .value{font-size:23px}.chart-wrap{height:275px}.donut-area{grid-template-columns:1fr}.donut-area svg{max-height:160px}.distribution-list{grid-template-columns:1fr 1fr}.heading{align-items:flex-start}.periods{gap:4px}.periods button{padding:7px 9px}}
@container(max-width:580px){.summaries{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.analysis,.equipment{grid-template-columns:1fr}.analysis .rank-panel{grid-column:auto}.ranking{grid-template-columns:1fr}.flow-panel .flow-content{grid-template-columns:1fr}.donut-area{grid-template-columns:1fr 1fr}.distribution-list{grid-template-columns:1fr}.summary{min-height:136px}.chart-wrap{height:250px}h1{font-size:22px}.panel-head{gap:10px}.tooltip{max-height:220px}.page{padding:10px}.footnote{font-size:10px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}

.legend>span{display:inline-flex;align-items:center;gap:6px;min-height:32px}.legend [hidden]{display:none}.legend small{font-size:11px}.swatch.line{width:18px;height:0;border-top:2px solid var(--tone);border-radius:0;background:none}.swatch.hatch{background:repeating-linear-gradient(135deg,transparent 0 3px,#11141899 3px 4px),var(--tone)}.swatch.warning{width:14px;height:0;border-top:2px solid var(--tone);border-radius:0;background:none}.chart-warning{display:flex;align-items:center;gap:7px;color:#fca5a5;font-size:12px;margin-top:7px}
.vehicle-breakdown{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.vehicle-breakdown>div{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}.vehicle-breakdown>div>span,.vehicle-current{display:flex;align-items:center;gap:7px}.vehicle-breakdown ha-icon,.vehicle-current ha-icon{--mdc-icon-size:20px;color:#aebacb}.vehicle-breakdown strong{white-space:nowrap;font-size:16px}.vehicle-breakdown strong small{font-weight:400}.vehicle-panel>p{margin-top:9px}.vehicle-current{font-size:13px;margin-bottom:7px}.vehicle-tooltip{padding-left:13px!important;color:#aebacb}@container(max-width:850px){.vehicle-breakdown{grid-template-columns:1fr;gap:12px}}#vehicle-analysis:empty{display:none}
.page{gap:24px}.page-heading p{margin-top:3px}.scope-section,#rolling,.historical-content{display:grid;gap:16px;min-width:0}.scope-section[hidden],#error:empty,.footnote:empty{display:none}.scope-section+.scope-section{border-top:1px solid var(--border);padding-top:28px;margin-top:12px}.scope-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}.scope-head h2{font-size:22px;letter-spacing:-.015em}.scope-range{font-size:16px;font-weight:500;margin-top:5px}.scope-context{font-size:12px;color:var(--muted);margin-top:5px;max-width:85ch}#period-name{font-weight:400}.summaries{grid-template-columns:repeat(5,minmax(0,1fr))}.live-layout{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:16px}.live-layout .flow-content{display:grid;grid-template-columns:1fr 1fr;gap:22px;align-items:center}.live-layout .flow-consumers{margin-top:0}.flow-panel h3{font-size:16px;font-weight:600}.live-layout .equipment{grid-template-columns:1fr;gap:12px}.equipment .panel{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px;align-content:start}.equipment .status-title{grid-column:1;grid-row:1;margin-bottom:0;min-width:0}.status-title h3{font-size:16px;font-weight:600}.equipment .equipment-value{grid-column:2;grid-row:1;margin-bottom:0;text-align:right}.equipment .soc,.equipment .equipment-details,.equipment .panel>p{grid-column:1/-1}.equipment .soc{margin:1px 0}.equipment .panel>p{margin:0}.rolling-card{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px 24px;align-items:center}.rolling-card h3{display:flex;gap:8px;align-items:center;color:#c6d0dd;font-size:13px}.rolling-card h3 ha-icon{--mdc-icon-size:20px;color:var(--tone)}.rolling-card .leader-name{font-size:21px;font-weight:500;margin-top:6px;overflow-wrap:anywhere}.rolling-card .value{font-size:29px;font-weight:600;white-space:nowrap}.rolling-card .value small{font-size:14px;font-weight:400}.rolling-card .detail{grid-column:1/-1;color:var(--muted);font-size:12px}
.live-layout .flow-content svg{display:block;width:100%;height:auto}
@container(max-width:1200px){.summaries{grid-template-columns:repeat(6,minmax(0,1fr))}.summaries>.summary{grid-column:span 2}.summaries>.summary:nth-last-child(-n+2){grid-column:span 3}}
@container(max-width:1100px){.live-layout{grid-template-columns:1fr}.live-layout .equipment{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container(max-width:850px){.page{gap:20px}.scope-section+.scope-section{margin-top:8px;padding-top:24px}.scope-head h2{font-size:21px}.live-layout{gap:12px}.live-layout .equipment{gap:12px}.equipment .panel{grid-template-columns:1fr}.equipment .equipment-value{grid-column:1;grid-row:auto;text-align:left}.equipment .status-title{grid-row:auto}.scope-range{font-size:15px}}
@container(max-width:580px){.summaries{grid-template-columns:repeat(2,minmax(0,1fr))}.summaries>.summary,.summaries>.summary:nth-last-child(-n+2){grid-column:auto}.summaries>.summary:first-child{grid-column:1/-1}.live-layout .flow-content,.live-layout .equipment{grid-template-columns:1fr}.rolling-card{gap:10px}.rolling-card .value{font-size:24px}.rolling-card .leader-name{font-size:18px}.scope-head h2{font-size:20px}}
`;

Object.assign(exports,{styles});
}};const cache=Object.create(null);function load(id){if(cache[id])return cache[id];if(!factories[id])throw new Error('Unknown module '+id);const exports=cache[id]={};factories[id](exports,load);return exports;}load('card.ts');})();
