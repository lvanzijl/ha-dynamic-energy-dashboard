import type { Measure } from './data/model.ts';
import type { Range } from './data/model.ts';
import type { Preset } from './data/periods.ts';
export const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const color = (value: string): string => /^#[0-9a-f]{6}$/i.test(value) ? value : '#aebacb';
const number = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 2 });
const precise = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 3 });
export const num = (value: number | null): string => value === null ? '—' : (Math.abs(value)>0&&Math.abs(value)<.01?precise:number).format(value);
export const energy = (reading: Measure | null | undefined): string => reading?.value === null || reading?.value === undefined ? '—' : `${num(reading.value)} <small>kWh</small>`;
export const power = (reading: Measure | null | undefined): string => reading?.value === null || reading?.value === undefined ? 'Onbekend' :
  Math.abs(reading.value) >= 1000 ? `${num(reading.value/1000)} kW` : `${num(reading.value)} W`;
export const pct = (value: number | null): string => value === null ? '—' : `${num(value)}%`;
export const date = (at: number, zone: string, time = false): string => new Intl.DateTimeFormat('nl-NL',
  {timeZone:zone, day:'numeric', month:'short', ...(time ? {hour:'2-digit',minute:'2-digit',timeZoneName:'shortOffset'} : {})}).format(at);
export const clock = (at: number, zone: string): string => new Intl.DateTimeFormat('nl-NL', {timeZone:zone,hour:'2-digit',minute:'2-digit'}).format(at);
export function periodContext(selection:Preset|'custom',range:Range,zone:string,now:number):{name:string;days:string;bounds:string} {
  const names={today:'Vandaag',yesterday:'Gisteren',last7:'Laatste 7 dagen',last30:'Laatste 30 dagen',month:'Deze maand',year:'Dit jaar',custom:'Eigen periode'};
  const day=new Intl.DateTimeFormat('nl-NL',{timeZone:zone,day:'numeric',month:'long',year:'numeric'});
  const first=day.format(range.start),last=day.format(range.end-1),includesToday=first!==last&&last===day.format(now);
  return {name:names[selection],days:first===last?first:`${first} – ${last}`,
    bounds:`Van ${date(range.start,zone,true)} tot ${date(range.end,zone,true)}${includesToday?' · Inclusief vandaag':''}`};
}
export const icon = (name: string): string => `<ha-icon icon="${esc(/^mdi:[a-z0-9-]+$/.test(name) ? name : 'mdi:power-plug')}"></ha-icon>`;
export const issueText = (issues: string[]): string => {
  const messages: string[] = [];
  if (issues.some(i => ['negative_unallocated','negative_household','children_exceed_parent'].includes(i))) messages.push('In één of meer intervallen is een negatieve energiebalans gevonden; controleer meetgrenzen en gelijktijdigheid.');
  if (issues.some(i => ['unknown','unavailable','invalid','observer_gap','missing_interval','incomplete','sampling_gap','partial_measurement_binding'].includes(i))) messages.push('Meetgegevens ontbreken of zijn onderbroken.');
  if (issues.includes('partial_measurement_period')) messages.push('Een verbruiker is slechts een deel van deze periode gemeten.');
  if (issues.includes('historically_unobserved')) messages.push('Beschikbaarheid vóór de registratie is niet bevestigd.');
  if (issues.includes('freshness_unverified')) messages.push('Beschikbaarheid en nauwkeurigheid zijn niet onafhankelijk bevestigd.');
  return messages.join(' ') || (issues.length ? 'Meetkwaliteit is beperkt.' : '');
};
