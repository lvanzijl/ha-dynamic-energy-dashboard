"""Consumer metadata only; no energy balances or duplicated Recorder readings."""
from copy import deepcopy
import hashlib
import math
import re
from uuid import uuid4

PALETTE = (
    "#38BDF8", "#FB923C", "#A78BFA", "#34D399", "#F472B6", "#FACC15",
    "#818CF8", "#2DD4BF", "#F87171", "#A3E635", "#E879F9", "#94A3B8",
)
ENTITY = re.compile(r"sensor\.[a-z0-9_]+")
COLOR = re.compile(r"#[0-9A-Fa-f]{6}|hsl\(\d{1,3} 65% 65%\)")
_UNSET = object()


def timestamp(value):
    """Wire timestamps use milliseconds, as native Recorder statistics do."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Invalid timestamp")
    return value


def meter_binding(meter, now, parent_id=None):
    timestamp(now)
    for key in ("registryId", "scopeKey"):
        if not isinstance(meter.get(key), str) or not meter[key]:
            raise ValueError(f"Missing {key}")
    if not isinstance(meter.get("entityId"), str) or not ENTITY.fullmatch(meter["entityId"]):
        raise ValueError("Invalid energy entity")
    power = meter.get("powerEntity")
    if power is not None and (not isinstance(power, str) or not ENTITY.fullmatch(power)):
        raise ValueError("Invalid power entity")
    return {
        "start": now, "end": None, "baselineAt": now,
        "energyRegistryId": meter["registryId"], "energyEntity": meter["entityId"],
        "scopeKey": meter["scopeKey"], "powerEntity": power,
        "powerRegistryId": meter.get("powerRegistryId"), "parentId": parent_id,
    }


class ConsumerRegistry:
    """Validate every transaction before replacing the shared metadata state."""

    def __init__(self, data=None):
        self._data = deepcopy(data) if data is not None else {
            "schemaVersion": 1, "revision": 0, "consumers": []
        }
        self._validate(self._data)

    def export(self):
        return deepcopy(self._data)

    def _commit(self, data):
        self._validate(data)
        data["revision"] += 1
        self._data = data

    @staticmethod
    def _validate(data):
        if type(data.get("schemaVersion")) is not int or data["schemaVersion"] != 1:
            raise ValueError("Unsupported registry schema; refusing automatic downgrade")
        if type(data.get("revision")) is not int or data["revision"] < 0:
            raise ValueError("Invalid revision")
        consumers = data.get("consumers")
        if not isinstance(consumers, list):
            raise ValueError("Invalid consumers")
        ids = [c.get("id") for c in consumers]
        if len(set(ids)) != len(ids) or any(not isinstance(i, str) or not i for i in ids):
            raise ValueError("Invalid or duplicate consumer ID")
        boundaries = set()
        for consumer in consumers:
            if not isinstance(consumer.get("name"), str) or not consumer["name"].strip():
                raise ValueError("Invalid display name")
            if not isinstance(consumer.get("enabled"), bool):
                raise ValueError("Invalid enabled flag")
            if consumer.get("origin", "label") not in {"label", "manual"}:
                raise ValueError("Invalid registration origin")
            for key in ("area", "category"):
                if consumer.get(key) is not None and not isinstance(consumer[key], str):
                    raise ValueError("Invalid consumer metadata")
            if not isinstance(consumer.get("icon"), str) or not re.fullmatch(r"mdi:[a-z0-9-]+", consumer["icon"]):
                raise ValueError("Invalid icon")
            if not isinstance(consumer.get("color"), str) or not COLOR.fullmatch(consumer["color"]):
                raise ValueError("Invalid color")
            if not isinstance(consumer.get("bindings"), list):
                raise ValueError("Invalid bindings")
            last_end = None
            for index, binding in enumerate(consumer["bindings"]):
                start, end = timestamp(binding["start"]), binding["end"]
                baseline = timestamp(binding["baselineAt"])
                if end is not None and timestamp(end) <= start:
                    raise ValueError("Invalid binding interval")
                if baseline < start or (end is not None and baseline > end):
                    raise ValueError("Invalid measurement baseline")
                if index and (last_end is None or start < last_end):
                    raise ValueError("Overlapping consumer bindings")
                last_end = end
                meter_binding({"registryId": binding["energyRegistryId"],
                               "entityId": binding["energyEntity"],
                               "scopeKey": binding["scopeKey"],
                               "powerEntity": binding.get("powerEntity")}, start)
                boundaries.add(start)
                if end is not None:
                    boundaries.add(end)
        # Check temporal overlap and parent cycles at every metadata boundary.
        for at in sorted(boundaries):
            active = {
                c["id"]: b for c in consumers for b in c["bindings"]
                if b["start"] <= at and (b["end"] is None or b["end"] > at)
            }
            scopes = [b["scopeKey"] for b in active.values()]
            meters = [b["energyRegistryId"] for b in active.values()]
            if len(scopes) != len(set(scopes)) or len(meters) != len(set(meters)):
                raise ValueError("Overlapping meter scopes")
            for consumer_id in active:
                seen = {consumer_id}
                current = consumer_id
                while current in active and (parent := active[current].get("parentId")):
                    if parent not in ids:
                        raise ValueError("Unknown parent consumer")
                    if parent in seen:
                        raise ValueError("Parent cycle")
                    seen.add(parent)
                    current = parent

    def register(self, meter, now, *, name, icon="mdi:power-plug", force_new=False, origin="label", area=None, category=None):
        """A fresh meter starts at its first accepted baseline, never at raw zero."""
        binding = meter_binding(meter, now)
        data = self.export()
        matches = [c for c in data["consumers"]
                   if any(b["energyRegistryId"] == meter["registryId"] for b in c["bindings"])]
        matches.sort(key=lambda c: max(b["start"] for b in c["bindings"]), reverse=True)
        existing = None if force_new or not matches else matches[0]
        if existing is not None:
            if not existing["enabled"] or (existing["bindings"] and existing["bindings"][-1]["end"] is None):
                return existing["id"]
            existing["bindings"].append(binding)
            self._commit(data)
            return existing["id"]
        consumer_id = str(uuid4())
        used = {c["color"] for c in data["consumers"]}
        color = next((color for color in PALETTE if color not in used), None)
        if color is None:
            hue = int(hashlib.sha256(consumer_id.encode()).hexdigest()[:8], 16) % 360
            while f"hsl({hue} 65% 65%)" in used:
                hue = (hue + 137) % 360
                if len(used) >= 360 + len(PALETTE):
                    raise ValueError("Display palette exhausted; configure grouping/colors")
            color = f"hsl({hue} 65% 65%)"
        data["consumers"].append({
            "id": consumer_id, "name": name, "icon": icon, "color": color,
            "enabled": True, "bindings": [binding], "origin": origin, "area": area, "category": category,
            "powerConfirmed": origin == "manual" and binding["powerEntity"] is not None,
        })
        self._commit(data)
        return consumer_id

    def suspend(self, consumer_id, now, *, disable=False):
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        if consumer["bindings"] and consumer["bindings"][-1]["end"] is None:
            binding = consumer["bindings"][-1]
            if timestamp(now) <= binding["start"]:
                raise ValueError("Removal must follow measurement start")
            binding["end"] = now
        if disable:
            consumer["enabled"] = False
        self._commit(data)

    def configure(self, consumer_id, now, *, name=None, icon=None, color=None, parent_id=_UNSET, area=_UNSET, category=_UNSET):
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        for key, value in (("name", name), ("icon", icon), ("color", color)):
            if value is not None:
                consumer[key] = value
        for key, value in (("area", area), ("category", category)):
            if value is not _UNSET:
                consumer[key] = value
        if consumer["bindings"] and consumer["bindings"][-1]["end"] is None:
            old = consumer["bindings"][-1]
            if parent_id is not _UNSET and old.get("parentId") != parent_id:
                if timestamp(now) <= old["start"]:
                    raise ValueError("Relationship change must follow binding start")
                old["end"] = now
                new = deepcopy(old)
                new.update(start=now, end=None, baselineAt=now, parentId=parent_id)
                consumer["bindings"].append(new)
        self._commit(data)

    def replace(self, consumer_id, meter, now):
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        if not consumer["enabled"]:
            raise ValueError("Enable explicitly before replacement")
        parent = None
        if consumer["bindings"] and consumer["bindings"][-1]["end"] is None:
            old = consumer["bindings"][-1]
            if timestamp(now) <= old["start"]:
                raise ValueError("Replacement must follow binding start")
            old["end"] = now
            parent = old.get("parentId")
        consumer["bindings"].append(meter_binding(meter, now, parent))
        consumer["origin"] = "manual"
        consumer["powerConfirmed"] = bool(meter.get("powerEntity"))
        self._commit(data)

    def enable(self, consumer_id, meter, now):
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        if consumer["enabled"]:
            raise ValueError("Consumer already enabled")
        consumer["enabled"] = True
        consumer["origin"] = "manual"
        consumer["powerConfirmed"] = bool(meter.get("powerEntity"))
        consumer["bindings"].append(meter_binding(meter, now))
        self._commit(data)

    def set_baseline(self, consumer_id, start, evidence, now):
        if timestamp(start) < 0 or start > timestamp(now) or not isinstance(evidence, str) or not evidence.strip():
            raise ValueError("A past baseline needs explicit evidence")
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        binding = consumer["bindings"][-1]
        if binding["end"] is not None:
            raise ValueError("No active binding")
        binding.update(start=start, baselineAt=start, baselineEvidence=evidence)
        self._commit(data)

    def set_power(self, consumer_id, power_entity, power_registry_id, now):
        if power_entity is not None and (not isinstance(power_entity, str) or not ENTITY.fullmatch(power_entity)):
            raise ValueError("Invalid power entity")
        data = self.export()
        consumer = next(c for c in data["consumers"] if c["id"] == consumer_id)
        binding = consumer["bindings"][-1]
        if binding["end"] is not None or timestamp(now) < binding["start"]:
            raise ValueError("No current measurement binding")
        consumer.setdefault("powerChanges", []).append({"at": now, "from": binding.get("powerEntity"), "to": power_entity})
        binding.update(powerEntity=power_entity, powerRegistryId=power_registry_id)
        consumer["powerConfirmed"] = True
        self._commit(data)

    def renamed(self, registry_id, entity_id):
        if not ENTITY.fullmatch(entity_id):
            raise ValueError("Invalid entity ID")
        data = self.export()
        for consumer in data["consumers"]:
            for binding in consumer["bindings"]:
                if binding["energyRegistryId"] == registry_id:
                    aliases = binding.setdefault("entityAliases", [])
                    if binding["energyEntity"] != entity_id:
                        aliases.append(binding["energyEntity"])
                        binding["energyEntity"] = entity_id
                if binding.get("powerRegistryId") == registry_id:
                    binding["powerEntity"] = entity_id
        self._commit(data)

