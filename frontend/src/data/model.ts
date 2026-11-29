export interface Range { start: number; end: number }
export interface Measure {
  value: number | null;
  issues: string[];
  uncertainty: number | null;
}
export interface ConsumerInput {
  id: string;
  parentId?: string | null;
  energy: Measure;
}
export interface Sources {
  gridImport: Measure;
  solar: Measure;
  batteryDischarge: Measure;
  gridExport: Measure;
  batteryCharge: Measure;
}
export interface Allocation {
  id: string;
  energy: Measure;
  share: number | null;
}
export interface Balance {
  household: Measure;
  unallocated: Measure;
  allocations: Allocation[];
  unresolved: Measure;
  issues: string[];
}
export const unique = (values: string[]): string[] => [...new Set(values)];
export function measure(value: number | null, issues: string[] = [], uncertainty: number | null = null): Measure {
  if (value !== null && !Number.isFinite(value)) throw new Error("Non-finite measurement");
  if (uncertainty !== null && (!Number.isFinite(uncertainty) || uncertainty < 0)) throw new Error("Invalid uncertainty");
  return { value, issues: unique(issues), uncertainty };
}
export const missing = (issue: string): Measure => measure(null, [issue]);
export function range(value: Range): Range {
  if (!Number.isFinite(value.start) || !Number.isFinite(value.end) || value.end <= value.start) throw new Error("Invalid interval");
  return value;
}
export function combine(parts: { reading: Measure; sign: number }[]): Measure {
  if (parts.length === 0) return measure(0, [], 0);
  const issues = parts.flatMap(p => p.reading.issues);
  if (parts.some(p => p.reading.value === null)) return measure(null, [...issues, "incomplete"]);
  return measure(
    parts.reduce((sum, p) => sum + p.sign * p.reading.value!, 0),
    issues,
    parts.some(p => p.reading.uncertainty === null) ? null : parts.reduce((sum, p) => sum + Math.abs(p.sign) * p.reading.uncertainty!, 0),
  );
}
export const sum = (readings: Measure[]): Measure => combine(readings.map(reading => ({ reading, sign: 1 })));
export const share = (reading: Measure, total: Measure): number | null =>
  reading.value !== null && total.value !== null && total.value > 0 ? reading.value / total.value * 100 : null;
export const roundoff = (scale: number): number => 1e-9 * Math.max(1, Math.abs(scale));

export function validateConsumers(consumers: ConsumerInput[]): void {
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

export function balance(sources: Sources, consumers: ConsumerInput[], physicalTolerance = 0): Balance {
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

export function splitSigned(reading: Measure): { positive: Measure; negative: Measure } {
  if (reading.value === null) return { positive: measure(null, reading.issues), negative: measure(null, reading.issues) };
  return {
    positive: measure(Math.max(reading.value, 0), reading.issues, reading.uncertainty),
    negative: measure(Math.max(-reading.value, 0), reading.issues, reading.uncertainty),
  };
}
export function batteryDirections(readings: Measure[]): { charge: Measure; discharge: Measure } {
  const split = readings.map(splitSigned);
  return { charge: sum(split.map(s => s.positive)), discharge: sum(split.map(s => s.negative)) };
}
export function rank(result: Balance): Allocation[] {
  return result.allocations.filter(a => a.energy.value !== null).sort((a, b) =>
    b.energy.value! - a.energy.value! || a.id.localeCompare(b.id));
}
export function largest(result: Balance): { winner: Allocation | null; certain: boolean; ties: string[]; complete: boolean } {
  const complete = result.household.value !== null && result.unallocated.value !== null &&
    result.allocations.every(c => c.energy.value !== null) && !result.issues.some(i =>
      ["children_exceed_parent", "negative_household", "negative_unallocated", "unknown", "unavailable", "invalid", "observer_gap"].includes(i));
  if (!complete) return { winner: null, certain: false, ties: [], complete: false };
  const ranked = rank(result);
  const first = ranked[0];
  const trustworthy = result.household.value !== null && result.allocations.every(c => c.energy.value !== null) &&
    result.issues.every(i => !["children_exceed_parent", "negative_household", "negative_unallocated", "estimated_boundary",
      "sampling_gap", "synthetic_start_snapshot", "freshness_unverified", "historically_unobserved", "partial_measurement_period"].includes(i));
  if (!first || first.energy.value! <= 0) return { winner: null, certain: trustworthy && result.allocations.every(c => c.energy.uncertainty !== null), ties: [], complete };
  const firstUncertainty = first.energy.uncertainty;
  // Unknown physical precision is not proof that different recorded values are tied.
  const ties = ranked.filter(c => c !== first && (Math.abs(c.energy.value! - first.energy.value!) <= roundoff(first.energy.value!) ||
    (firstUncertainty !== null && c.energy.uncertainty !== null &&
      c.energy.value! + c.energy.uncertainty! >= first.energy.value! - firstUncertainty))).map(c => c.id);
  return { winner: first, certain: trustworthy && ranked.every(c => c.energy.uncertainty !== null) && ties.length === 0, ties, complete };
}
export function aggregate(bins: { range: Range; result: Balance }[], target: Range): Balance {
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
export function combineResults(results: Balance[]): Balance {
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

