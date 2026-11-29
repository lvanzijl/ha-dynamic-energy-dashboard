"""Validate meter metadata at the HA boundary; do not infer physical wiring."""
from copy import deepcopy
from math import isfinite

from homeassistant.helpers import entity_registry as er

from .const import ENERGY_UNITS, POWER_UNITS
from .registry import ENTITY, timestamp


def sensor(hass, entity_id, kind, *, numeric=False):
    entry = er.async_get(hass).async_get(entity_id)
    if entry is None or entry.domain != "sensor" or entry.disabled_by:
        raise ValueError("Sensor is missing or disabled")
    state = hass.states.get(entry.entity_id)
    attrs = state.attributes if state else {}
    device_class = attrs.get("device_class") or entry.device_class or entry.original_device_class
    unit = attrs.get("unit_of_measurement") or entry.unit_of_measurement
    state_class = attrs.get("state_class") or (entry.capabilities or {}).get("state_class")
    allowed = ENERGY_UNITS if kind == "energy" else POWER_UNITS
    if device_class != kind or unit not in allowed:
        raise ValueError("Incompatible sensor unit or device class")
    if state_class not in ({"total", "total_increasing"} if kind == "energy" else {"measurement"}):
        raise ValueError("Incompatible sensor state class")
    if numeric:
        if attrs.get("unit_of_measurement") not in allowed:
            raise ValueError("Current measurement unit missing")
        try:
            value = float(state.state) if state else float("nan")
        except (ValueError, TypeError):
            value = float("nan")
        if not isfinite(value) or (kind == "energy" and value < 0):
            raise ValueError("No valid current baseline")
    return entry


def source_entities(sources):
    return [
        (sources["gridImportEnergy"], "energy"), (sources["gridExportEnergy"], "energy"),
        (sources["solarEnergy"], "energy"), (sources["gridPower"], "power"),
        (sources["solarPower"], "power"),
        *[(battery[key], kind) for battery in sources["batteries"]
          for key, kind in (("chargeEnergy", "energy"), ("dischargeEnergy", "energy"), ("power", "power"))],
    ]


def validate_source_shape(sources):
    if not isinstance(sources, dict) or set(sources) != {
        "gridImportEnergy", "gridExportEnergy", "solarEnergy", "gridPower", "solarPower", "batteries"
    }:
        raise ValueError("Invalid source configuration")
    if not isinstance(sources["batteries"], list):
        raise ValueError("Invalid battery configuration")
    for battery in sources["batteries"]:
        if not isinstance(battery, dict) or set(battery) != {"chargeEnergy", "dischargeEnergy", "power"}:
            raise ValueError("Invalid battery mapping")
    if not all(isinstance(entity_id, str) and ENTITY.fullmatch(entity_id) for entity_id, _ in source_entities(sources)):
        raise ValueError("Invalid source entity ID")


def validate_sources(hass, sources):
    validate_source_shape(sources)
    entries = [(sensor(hass, entity_id, kind), kind) for entity_id, kind in source_entities(sources)]
    energy_ids = [entry.id for entry, kind in entries if kind == "energy"]
    if len(energy_ids) != len(set(energy_ids)):
        raise ValueError("A directional energy source is used more than once")
    for battery in sources["batteries"]:
        devices = {sensor(hass, battery[key], kind).device_id for key, kind in
                   (("chargeEnergy", "energy"), ("dischargeEnergy", "energy"), ("power", "power"))}
        if None in devices or len(devices) != 1:
            raise ValueError("Battery measurements must refer to one physical device")
    return deepcopy(sources)


def validate_history(history):
    if not isinstance(history, list) or not history:
        raise ValueError("Missing source history")
    cursor = 0
    for index, version in enumerate(history):
        if not isinstance(version, dict) or timestamp(version["start"]) != cursor:
            raise ValueError("Source history overlap or gap")
        end = version["end"]
        if end is None:
            if index != len(history)-1:
                raise ValueError("Open non-final source binding")
        elif timestamp(end) <= cursor:
            raise ValueError("Invalid source binding interval")
        if index == len(history)-1 and end is not None:
            raise ValueError("Source history lacks active binding")
        validate_source_shape(version["sources"])
        refs = version["refs"]
        if not isinstance(refs, dict) or not all(isinstance(k, str) and ENTITY.fullmatch(k) and isinstance(v, str) and v for k, v in refs.items()):
            raise ValueError("Invalid source identity map")
        ids = [refs[entity_id] for entity_id, kind in source_entities(version["sources"]) if kind == "energy"]
        if len(ids) != len(set(ids)) or not isinstance(version.get("revision"), str):
            raise ValueError("Invalid source roles or revision")
        cursor = end


def bind_sources(hass, configured, previous=None):
    """Keep registry identities across renames; explicit options changes permit rebinding."""
    bindings = previous or {}
    result = deepcopy(configured)
    registry = er.async_get(hass)
    resolved = {}
    for entity_id, _ in source_entities(configured):
        entry = registry.async_get(bindings.get(entity_id, entity_id))
        if entry is None:
            raise ValueError("Source registry identity missing; reconfigure sources explicitly")
        resolved[entity_id] = entry.entity_id
        bindings[entity_id] = entry.id
    for key in ("gridImportEnergy", "gridExportEnergy", "solarEnergy", "gridPower", "solarPower"):
        result[key] = resolved[result[key]]
    for battery in result["batteries"]:
        for key in battery:
            battery[key] = resolved[battery[key]]
    return validate_sources(hass, result), bindings


def meter(hass, energy_entity, *, power_entity=None, scope_key=None):
    entry = sensor(hass, energy_entity, "energy", numeric=True)
    power = sensor(hass, power_entity, "power") if power_entity else None
    if power and (entry.device_id is None or power.device_id != entry.device_id):
        raise ValueError("Power and energy sensors must belong to the same device")
    return {
        "entityId": entry.entity_id, "registryId": entry.id,
        "scopeKey": scope_key or (f"device:{entry.device_id}" if entry.device_id else f"entity:{entry.id}"),
        "powerEntity": power.entity_id if power else None,
        "powerRegistryId": power.id if power else None,
    }

