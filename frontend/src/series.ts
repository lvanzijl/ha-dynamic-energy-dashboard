import { stackParts, type DashboardHistory } from './data/dashboard.ts';
import type { Consumer } from './data/ha.ts';
import { color } from './format.ts';

export const chartSeries = {
  __unallocated: { label: 'Overig verbruik', color: '#7c8da4', marker: 'fill', description: 'Gemeten huishoudelijk verbruik min afzonderlijk gemeten verbruikers.' },
  __unresolved: { label: 'Verdeling onbekend', color: '#e8ba6a', marker: 'hatch', description: 'Huishoudelijk verbruik is bekend, maar ontbrekende verbruikersmetingen verhinderen de verdeling.' },
  __hidden: { label: 'Verborgen verbruikers', color: '#536b7e', marker: 'hatch', description: 'Samengevoegd gemeten verbruik van uitgeschakelde legendareeksen; blijft onderdeel van het totaal.' },
  __total: { label: 'Totaal huishouden', color: '#e9f2fc', marker: 'line', description: 'Totaallijn; wordt niet nogmaals opgeteld bij de stapel.' },
  __incomplete: { label: 'Meetgegevens onvolledig', color: '#f87171', marker: 'warning', description: 'Waarschuwingsmarkering voor ontbrekende of tegenstrijdige metingen; geen verbruikscategorie.' },
} as const;

export function seriesStyle(id: string, consumers: Consumer[]) {
  const special = chartSeries[id as keyof typeof chartSeries];
  const consumer = consumers.find(c => c.id === id);
  return special ?? { label: consumer?.name ?? id, color: color(consumer?.color ?? '#aebacb'), marker: 'fill', description: '' };
}

export function consumerLegend(history: DashboardHistory, consumers: Consumer[]) {
  const bins = history.result.bins;
  return consumers.flatMap(consumer => {
    const allocations = bins.flatMap(b => b.result.allocations.filter(a => a.id === consumer.id));
    if (!allocations.length) return [];
    const unknown = allocations.some(a => a.energy.value === null);
    const positive = allocations.some(a => a.energy.value !== null && a.energy.value > 0);
    const drawable = bins.some(b => stackParts(b.result)?.some(p => p.id === consumer.id && p.value > 0));
    const state = unknown ? positive ? 'deels onbekend' : 'onbekend' : positive ? drawable ? '' : 'niet tekenbaar' : '0 kWh';
    return [{ id: consumer.id, ...seriesStyle(consumer.id, consumers), state }];
  });
}
