"""HA lifecycle adapter for consumer metadata and observed quality only."""
import asyncio
from copy import deepcopy
from datetime import timedelta
import logging
from math import isfinite

from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.event import (
    async_call_later, async_track_state_change_event, async_track_state_report_event,
    async_track_time_interval,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .configuration import bind_sources, meter, sensor, source_entities, validate_history
from .const import CHECKPOINT_SECONDS, DOMAIN, STORE_VERSION
from .quality import QualityLog
from .registry import ConsumerRegistry
from .vehicles import PeblarSessions, VehicleProfiles

_LOGGER = logging.getLogger(__name__)


def now_ms():
    return dt_util.utcnow().timestamp() * 1000


class Runtime:
    def __init__(self, hass, entry, saved=None):
        self.hass, self.entry = hass, entry
        self.store = Store(hass, STORE_VERSION, DOMAIN, private=True, atomic_writes=True)
        self.lock = asyncio.Lock()
        self.registry = ConsumerRegistry(saved["registry"] if saved else None)
        self.vehicles = VehicleProfiles(saved.get("vehicles")) if saved else VehicleProfiles()
        self.peblar_sessions = PeblarSessions(hass)
        self.quality = QualityLog(now_ms(), saved["quality"] if saved else None)
        self.units = deepcopy(saved.get("units", {})) if saved else {}
        self.source_history = deepcopy(saved.get("sourceHistory", [])) if saved else []
        if saved:
            validate_history(self.source_history)
        options = entry.options or entry.data
        self.label = options["consumerLabel"]
        self.source_revision = options["sourceRevision"]
        previous = self.source_history[-1] if self.source_history else None
        same_revision = previous and previous["revision"] == self.source_revision
        sources, refs = bind_sources(hass, options["sources"],
                                     deepcopy(previous["refs"]) if same_revision else None)
        at = now_ms()
        if same_revision:
            previous.update(sources=sources, refs=refs)
        else:
            if previous:
                previous["end"] = at
            self.source_history.append({"start": at if previous else 0, "end": None,
                                        "sources": sources, "refs": refs, "revision": self.source_revision})
        self.sources = sources
        self.pending = {}
        self.awaiting_baseline = set()
        self.source_issues = []
        self.tracked = {}
        self.unsubscribers = []
        self.state_unsubscribers = []
        self.reconcile_cancel = None
        self.closed = False

    @classmethod
    async def create(cls, hass, entry):
        store = Store(hass, STORE_VERSION, DOMAIN, private=True, atomic_writes=True)
        saved = await store.async_load()
        if saved is not None and saved.get("schemaVersion") != 1:
            raise ValueError("Unsupported companion storage schema")
        return cls(hass, entry, saved)

    async def start(self):
        self.unsubscribers.extend([
            self.hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, self._registry_event),
            self.hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, self._registry_event),
            async_track_time_interval(self.hass, self._checkpoint, timedelta(seconds=CHECKPOINT_SECONDS)),
            self.hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STOP, self._shutdown),
        ])
        try:
            await self.reconcile()
        except Exception:
            self._unsubscribe()
            raise

    @callback
    def _registry_event(self, event):
        if self.reconcile_cancel or self.closed:
            return
        self.reconcile_cancel = async_call_later(self.hass, 0.2, self._scheduled_reconcile)

    async def _scheduled_reconcile(self, _):
        self.reconcile_cancel = None
        try:
            await self.reconcile()
        except Exception:
            _LOGGER.exception("Consumer metadata reconciliation failed")

    def _export(self, at, registry=None):
        return {"schemaVersion": 1, "registry": (registry or self.registry).export(), "vehicles": self.vehicles.export(),
                "quality": self.quality.export(at), "units": deepcopy(self.units),
                "sourceHistory": deepcopy(self.source_history),
                "configuration": dict(self.entry.options or self.entry.data)}

    @staticmethod
    def _source_signature(version):
        refs, sources = version["refs"], version["sources"]
        fixed = tuple(refs[key] for key, _ in source_entities({**sources, "batteries": []}))
        batteries = sorted(tuple(refs[b[key]] for key in ("chargeEnergy", "dischargeEnergy", "power")) for b in sources["batteries"])
        return fixed, batteries

    async def restore(self, saved, revision):
        async with self.lock:
            if type(revision) is not int or revision != self.registry.export()["revision"] or type(saved.get("schemaVersion")) is not int or saved["schemaVersion"] != 1:
                raise ValueError("Unsupported backup or stale metadata revision")
            validate_history(saved["sourceHistory"])
            if self._source_signature(saved["sourceHistory"][-1]) != self._source_signature(self.source_history[-1]):
                raise ValueError("Backup belongs to different sources; configure matching sources first")
            candidate = ConsumerRegistry(saved["registry"])
            vehicles = VehicleProfiles(saved.get("vehicles"))
            data = candidate.export()
            data["revision"] = max(data["revision"], revision) + 1
            candidate = ConsumerRegistry(data)
            quality = QualityLog(now_ms(), saved["quality"])
            history = deepcopy(saved["sourceHistory"])
            history[-1]["revision"] = self.source_revision
            units = deepcopy(saved["units"])
            if not isinstance(units, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in units.items()):
                raise ValueError("Invalid unit metadata")
            exported = self._export(now_ms(), candidate)
            exported.update(quality=quality.export(now_ms()), units=units, sourceHistory=history)
            exported["vehicles"] = vehicles.export()
            await self.store.async_save(exported)
            self.registry, self.quality, self.units, self.source_history = candidate, quality, units, history
            self.vehicles = vehicles
        await self.reconcile()

    async def _checkpoint(self, _=None):
        async with self.lock:
            await self.store.async_save(self._export(now_ms()))

    def _unsubscribe(self):
        self.closed = True
        if self.reconcile_cancel:
            self.reconcile_cancel()
            self.reconcile_cancel = None
        for unsubscribe in self.unsubscribers + self.state_unsubscribers:
            unsubscribe()
        self.unsubscribers.clear()
        self.state_unsubscribers.clear()

    async def _shutdown(self, _):
        await self.close()

    async def close(self):
        if self.closed:
            return
        at = now_ms()
        for registry_id, _ in self.tracked.values():
            self.quality.observe(registry_id, at, "observer_gap")
        self._unsubscribe()
        await self._checkpoint()

    def _power_candidates(self, entry):
        if not entry.device_id:
            return []
        found = []
        for candidate in er.async_get(self.hass).entities.values():
            if candidate.device_id == entry.device_id:
                try:
                    found.append(sensor(self.hass, candidate.entity_id, "power"))
                except ValueError:
                    continue
        return found

    async def reconcile(self):
        if self.closed:
            return
        async with self.lock:
            at, entities = now_ms(), er.async_get(self.hass)
            candidate = ConsumerRegistry(self.registry.export())
            self.pending, self.source_issues = {}, []
            self.awaiting_baseline = set()
            blocked = set()
            for version in self.source_history:
                # Archived source roles keep their original registry identities too.
                for configured_id, registry_id in list(version["refs"].items()):
                    current = entities.async_get(registry_id)
                    if current:
                        old = next((entity_id for entity_id, _ in source_entities(version["sources"])
                                    if entity_id == configured_id or entities.async_get(entity_id) is current), None)
                        if old is None:
                            old = configured_id
                        version["sources"] = self._rename_source(version["sources"], old, current.entity_id)
                        version["refs"][current.entity_id] = registry_id
                    blocked.add(registry_id)
            latest = self.source_history[-1]
            try:
                self.sources, latest["refs"] = bind_sources(self.hass,
                    (self.entry.options or self.entry.data)["sources"], deepcopy(latest["refs"]))
                latest["sources"] = deepcopy(self.sources)
            except ValueError as error:
                self.source_issues.append(str(error))

            for consumer in candidate.export()["consumers"]:
                for binding in consumer["bindings"]:
                    for key, ref in (("energyEntity", "energyRegistryId"), ("powerEntity", "powerRegistryId")):
                        current = entities.async_get(binding.get(ref, "")) if binding.get(ref) else None
                        if current and current.entity_id != binding.get(key):
                            candidate.renamed(current.id, current.entity_id)
                binding = consumer["bindings"][-1]
                current = entities.async_get(binding["energyRegistryId"])
                label_missing = consumer.get("origin", "label") == "label" and (
                    current is None or current.disabled_by or self.label not in current.labels)
                if label_missing and binding["end"] is None:
                    candidate.suspend(consumer["id"], max(at, binding["start"] + 0.001))

            for entry in list(entities.entities.values()):
                if self.label not in entry.labels or entry.disabled_by:
                    continue
                if entry.id in blocked:
                    self.pending[entry.entity_id] = "source_cannot_be_consumer"
                    continue
                try:
                    sensor(self.hass, entry.entity_id, "energy", numeric=True)
                    powers = self._power_candidates(entry)
                    power = powers[0] if len(powers) == 1 else None
                    device = dr.async_get(self.hass).async_get(entry.device_id) if entry.device_id else None
                    state = self.hass.states.get(entry.entity_id)
                    name = entry.name or (device.name_by_user if device else None) or (device.name if device else None) or state.name
                    consumer_id = candidate.register(meter(self.hass, entry.entity_id, power_entity=power.entity_id if power else None),
                                       at, name=name, area=entry.area_id or (device.area_id if device else None))
                    registered = next(c for c in candidate.export()["consumers"] if c["id"] == consumer_id)
                    if len(powers) > 1 and not registered.get("powerConfirmed"):
                        self.pending[entry.entity_id] = "ambiguous_power_sensor"
                except ValueError as error:
                    self.pending[entry.entity_id] = str(error)
                    try:
                        sensor(self.hass, entry.entity_id, "energy", numeric=True)
                    except ValueError:
                        try:
                            sensor(self.hass, entry.entity_id, "energy")
                        except ValueError:
                            pass
                        else:
                            self.awaiting_baseline.add(entry.entity_id)

            tracked = {}
            for entity_id, kind in source_entities(self.sources):
                entry = entities.async_get(entity_id)
                if entry:
                    tracked[entity_id] = (entry.id, kind)
            for consumer in candidate.export()["consumers"]:
                binding = consumer["bindings"][-1]
                if binding["end"] is not None:
                    continue
                for key, ref, kind in (("energyEntity", "energyRegistryId", "energy"), ("powerEntity", "powerRegistryId", "power")):
                    if binding.get(key):
                        tracked[binding[key]] = (binding.get(ref) or binding[key], kind)
            for entity_id in self.awaiting_baseline:
                entry = entities.async_get(entity_id)
                tracked[entity_id] = (entry.id, "energy")
            for entity_id, (registry_id, _) in self.tracked.items():
                if entity_id not in tracked or tracked[entity_id][0] != registry_id:
                    self.quality.observe(registry_id, at, "unknown")
            for unsubscribe in self.state_unsubscribers:
                unsubscribe()
            self.tracked = tracked
            self.state_unsubscribers = [
                async_track_state_change_event(self.hass, tracked, self._state_event),
                async_track_state_report_event(self.hass, tracked, self._state_event),
            ] if tracked else []
            self._observe_all(at)
            await self.store.async_save(self._export(now_ms(), candidate))
            self.registry = candidate

    @staticmethod
    def _rename_source(sources, old, new):
        result = deepcopy(sources)
        for key in ("gridImportEnergy", "gridExportEnergy", "solarEnergy", "gridPower", "solarPower"):
            if result[key] == old:
                result[key] = new
        for battery in result["batteries"]:
            for key in battery:
                if battery[key] == old:
                    battery[key] = new
        return result

    @callback
    def _state_event(self, event):
        self._observe(event.data["entity_id"], now_ms())
        if event.data["entity_id"] in self.awaiting_baseline:
            try:
                sensor(self.hass, event.data["entity_id"], "energy", numeric=True)
            except ValueError:
                return
            self._registry_event(event)

    def _observe_all(self, at):
        for entity_id in self.tracked:
            self._observe(entity_id, at)

    def _observe(self, entity_id, at):
        if self.closed or entity_id not in self.tracked:
            return
        registry_id, kind = self.tracked[entity_id]
        state = self.hass.states.get(entity_id)
        status = "unknown"
        if state:
            if state.state in {"unknown", "unavailable"}:
                status = state.state
            else:
                try:
                    sensor(self.hass, entity_id, kind, numeric=True)
                    unit = state.attributes.get("unit_of_measurement")
                    reference = self.units.setdefault(registry_id, unit)
                    status = "available" if unit == reference else "invalid"
                except ValueError:
                    status = "invalid"
        self.quality.observe(registry_id, at, status)

    def required_entities(self):
        ids = {entity_id for version in self.source_history for entity_id, _ in source_entities(version["sources"])}
        for consumer in self.registry.export()["consumers"]:
            for binding in consumer["bindings"]:
                ids.add(binding["energyEntity"])
                if binding.get("powerEntity"):
                    ids.add(binding["powerEntity"])
        return ids

    def snapshot(self, start, end, *, admin=False):
        at = now_ms()
        if not all(isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value) for value in (start, end)):
            raise ValueError("Invalid snapshot range")
        end = min(end, at)
        if end <= start:
            raise ValueError("No elapsed interval")
        registry = self.registry.export()
        refs = {}
        for version in self.source_history:
            for configured_id, registry_id in version["refs"].items():
                refs[configured_id] = registry_id
                if entry := er.async_get(self.hass).async_get(registry_id):
                    refs[entry.entity_id] = registry_id
        result = {"revision": registry["revision"], "consumers": registry["consumers"],
                  "sources": deepcopy(self.sources), "sourceHistory": deepcopy(self.source_history),
                  "sourceRegistryIds": refs, "quality": self.quality.snapshot(start, end, at),
                  "observedFrom": self.quality.observed_from, "dataThrough": at,
                  "issues": list(self.source_issues), "freshness": "not_independently_verified",
                  "vehicleProfiles": self.vehicles.public()}
        if admin:
            result["pending"] = dict(self.pending)
        return result

    async def mutate(self, operation, payload, revision):
        enrollment = None
        if operation == "vehicle" and "sessionNumber" in payload:
            if type(payload["sessionNumber"]) is not int:
                raise ValueError("Invalid session number")
            consumer = next((c for c in self.registry.export()["consumers"] if c["id"] == payload.get("consumerId")), None)
            if consumer is None:
                raise ValueError("Unknown EV consumer")
            at = now_ms()
            try:
                records = await self.peblar_sessions.read(consumer, at - 7 * 86400000, at)
            except Exception:
                raise ValueError("Peblar session reader unavailable") from None
            enrollment = next((s for s in records["sessions"] if s["number"] == payload["sessionNumber"] and s["valid"]), None)
            if enrollment is None or not enrollment["_identity"]:
                raise ValueError("No identified, valid session found")
        async with self.lock:
            if type(revision) is not int or revision != self.registry.export()["revision"]:
                raise ValueError("Metadata changed; reload before editing")
            candidate, at = ConsumerRegistry(self.registry.export()), now_ms()
            updated_units = deepcopy(self.units)
            vehicles = VehicleProfiles(self.vehicles.export())
            consumer_id = payload.get("consumerId")
            if operation == "vehicle":
                if enrollment is not None:
                    vehicles.assign(consumer_id, enrollment["_identity"], payload.get("name"))
                elif isinstance(payload.get("removeId"), str):
                    if not any(p["id"] == payload["removeId"] and p["consumerId"] == consumer_id for p in vehicles.public()):
                        raise ValueError("Unknown vehicle for this consumer")
                    vehicles.remove(payload["removeId"])
                else:
                    raise ValueError("A vehicle needs a session number or removal identifier")
                data = candidate.export()
                data["revision"] += 1
                candidate = ConsumerRegistry(data)
            elif operation in {"register", "replace", "enable"}:
                energy_entity = payload["energyEntity"]
                entry = sensor(self.hass, energy_entity, "energy", numeric=True)
                if any(entry.id in version["refs"].values() for version in self.source_history):
                    raise ValueError("An energy source cannot be registered as a load")
                mapped = meter(self.hass, energy_entity, power_entity=payload.get("powerEntity"),
                               scope_key=payload.get("scopeKey"))
                if payload.get("scopeKey") and (not isinstance(payload.get("scopeEvidence"), str) or not payload["scopeEvidence"].strip()):
                    raise ValueError("A channel/scope override needs explicit evidence")
                if operation == "register":
                    if not payload.get("newConsumer", False) and any(b["energyRegistryId"] == entry.id for c in candidate.export()["consumers"] for b in c["bindings"]):
                        raise ValueError("Meter already registered; manage that consumer or explicitly create a new physical load")
                    consumer_id = candidate.register(mapped, at, name=payload.get("name") or entry.name or energy_entity,
                                                     icon=payload.get("icon", "mdi:power-plug"), origin="manual",
                                                     force_new=payload.get("newConsumer", False))
                    if payload.get("scopeEvidence"):
                        data = candidate.export()
                        next(c for c in data["consumers"] if c["id"] == consumer_id)["scopeEvidence"] = payload["scopeEvidence"]
                        candidate = ConsumerRegistry(data)
                elif operation == "replace":
                    candidate.replace(consumer_id, mapped, at)
                else:
                    candidate.enable(consumer_id, mapped, at)
            elif operation == "update":
                allowed = {"name", "icon", "color", "area", "category"}
                kwargs = {key: value for key, value in payload.items() if key in allowed}
                if "parentId" in payload:
                    kwargs["parent_id"] = payload["parentId"] or None
                candidate.configure(consumer_id, at, **kwargs)
            elif operation == "disable":
                candidate.suspend(consumer_id, at, disable=True)
            elif operation == "baseline":
                candidate.set_baseline(consumer_id, payload["start"], payload["evidence"], at)
                consumer = next(c for c in candidate.export()["consumers"] if c["id"] == consumer_id)
                binding = consumer["bindings"][-1]
                sensor(self.hass, binding["energyEntity"], "energy", numeric=True)
                updated_units[binding["energyRegistryId"]] = self.hass.states.get(binding["energyEntity"]).attributes["unit_of_measurement"]
            elif operation == "power":
                consumer = next(c for c in candidate.export()["consumers"] if c["id"] == consumer_id)
                binding = consumer["bindings"][-1]
                mapped = meter(self.hass, binding["energyEntity"], power_entity=payload.get("powerEntity"))
                candidate.set_power(consumer_id, mapped["powerEntity"], mapped["powerRegistryId"], at)
            else:
                raise ValueError("Unsupported metadata operation")
            exported = self._export(now_ms(), candidate)
            exported["units"] = updated_units
            exported["vehicles"] = vehicles.export()
            await self.store.async_save(exported)
            self.registry = candidate
            self.units = updated_units
            self.vehicles = vehicles
        await self.reconcile()
        return {"consumerId": consumer_id, "revision": self.registry.export()["revision"]}

