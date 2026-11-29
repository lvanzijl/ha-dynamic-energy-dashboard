import { stackParts, type DashboardHistory } from './data/dashboard.ts';
import type { Consumer } from './data/ha.ts';
import { esc, num, pct, clock, date, issueText } from './format.ts';
import { chartSeries, seriesStyle } from './series.ts';
import type { VehicleAttribution } from './data/vehicles.ts';

export class HistoryChart {
  private canvas: HTMLCanvasElement; private tooltip: HTMLElement; private observer: ResizeObserver;
  private history: DashboardHistory; private consumers: Consumer[]; private zone: string;
  hidden = new Set<string>(); mode: 'bar'|'area' = 'bar'; totalLine = true;
  private start = 0; private end: number; private selected = -1; private pinned = false;
  private vehicles:VehicleAttribution[];
  constructor(canvas: HTMLCanvasElement, tooltip: HTMLElement, history: DashboardHistory, consumers: Consumer[], zone: string, vehicles:VehicleAttribution[]=[]) {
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
  zoom(direction: number){
    if(!direction){this.start=0;this.end=this.history.result.bins.length;}
    else {const size=this.end-this.start, next=Math.min(this.history.result.bins.length,Math.max(4,Math.round(size*(direction>0?.5:2))));
      const center=this.selected>=0?this.selected:(this.start+this.end)/2;this.start=Math.max(0,Math.min(this.history.result.bins.length-next,Math.round(center-next/2)));this.end=this.start+next;}
    this.selected=-1;this.pinned=false;this.tooltip.hidden=true;this.draw();
  }
  toggle(id:string){this.hidden.has(id)?this.hidden.delete(id):this.hidden.add(id);this.draw();}
  setVehicles(vehicles:VehicleAttribution[]){this.vehicles=vehicles;if(this.selected>=0)this.showTooltip();}
  get hasHiddenEnergy(){return this.history.result.bins.some(b=>stackParts(b.result,this.hidden)?.some(p=>p.kind==='hidden'&&p.value>0));}
  private tone(id:string){return seriesStyle(id,this.consumers).color;}
  private point(e:PointerEvent){const box=this.canvas.getBoundingClientRect();const fraction=(e.clientX-box.left-43)/(box.width-55);
    this.selected=Math.max(this.start,Math.min(this.end-1,this.start+Math.floor(fraction*(this.end-this.start))));this.showTooltip();this.draw();}
  private showTooltip(){
    const bin=this.history.result.bins[this.selected];if(!bin)return;
    const result=bin.result,flows=this.history.binFlows[this.selected]!;
    const row=(name:string,value:string,tone?:string)=>`<div class="row"><span>${tone?`<i class="swatch" style="--tone:${tone}"></i> `:''}${esc(name)}</span><span>${value}</span></div>`;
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
  private vehicleRows(consumerId:string,range:{start:number;end:number}){
    const data=this.vehicles.find(v=>v.consumerId===consumerId),bin=data?.bins.find(b=>b.start===range.start&&b.end===range.end);
    if(!data||!bin||bin.total===null)return '';
    return data.profiles.filter(p=>(bin.energies[p.id]??0)>0).map(p=>`<div class="row vehicle-tooltip"><span>Auto: ${esc(p.name)}</span><span>${num(bin.energies[p.id]!)} kWh</span></div>`).join('')+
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
    const x=(index:number)=>left+index*w/count,y=(value:number)=>top+h-value/max*h;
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
