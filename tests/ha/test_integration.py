"""Exercise project adapters against actual HA 2026.10.4 classes in temporary storage."""
import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from homeassistant.config_entries import ConfigEntries, ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import device_registry as dr, entity_registry as er, frame, label_registry as lr
from homeassistant.helpers.storage import Store

from custom_components.dynamic_energy_dashboard import async_setup_entry, async_unload_entry
from custom_components.dynamic_energy_dashboard.config_flow import ConfigFlow, OptionsFlow
from custom_components.dynamic_energy_dashboard.configuration import bind_sources, validate_sources
from custom_components.dynamic_energy_dashboard.const import DOMAIN
from custom_components.dynamic_energy_dashboard.runtime import Runtime, now_ms
from custom_components.dynamic_energy_dashboard import websocket


def config_entry(domain, data):
    return ConfigEntry(version=1, minor_version=1, domain=domain, title="Test",
                       data=data, options={}, unique_id=None, source="user",
                       discovery_keys={}, subentries_data=[])


@pytest.fixture
async def env(tmp_path, monkeypatch):
    hass = HomeAssistant(str(tmp_path))
    frame.async_setup(hass)
    hass.config_entries = ConfigEntries(hass, {})
    # Fixtures must not start vendor integrations or network services.
    monkeypatch.setattr(hass.config_entries, "async_setup", AsyncMock(return_value=True))
    dr.async_setup(hass)
    await dr.async_load(hass)
    await er.async_load(hass)
    await lr.async_load(hass)
    vendor = config_entry("test_meter", {})
    await hass.config_entries.async_add(vendor)
    label = lr.async_get(hass).async_create(name="energy_consumer")

    def device(name):
        return dr.async_get(hass).async_get_or_create(config_entry_id=vendor.entry_id, identifiers={("test_meter", name)}, name=name)

    def sensor(name, kind="energy", device_id=None, labelled=False, value="0", unit=None):
        unit = unit or ("kWh" if kind == "energy" else "W")
        state_class = "total_increasing" if kind == "energy" else "measurement"
        entry = er.async_get(hass).async_get_or_create(
            "sensor", "test_meter", name, object_id_base=name, device_id=device_id,
            original_device_class=kind, unit_of_measurement=unit,
            capabilities={"state_class": state_class}, original_name=name,
        )
        if labelled:
            entry = er.async_get(hass).async_update_entity(entry.entity_id, labels={label.label_id})
        hass.states.async_set(entry.entity_id, value, {"device_class": kind, "unit_of_measurement": unit, "state_class": state_class})
        return entry

    source = {key: sensor(name, kind).entity_id for key, name, kind in [
        ("gridImportEnergy", "grid_import", "energy"), ("gridExportEnergy", "grid_export", "energy"),
        ("solarEnergy", "solar", "energy"), ("gridPower", "grid_power", "power"), ("solarPower", "solar_power", "power")]}
    battery = device("battery")
    source["batteries"] = [{
        "chargeEnergy": sensor("battery_charge", device_id=battery.id).entity_id,
        "dischargeEnergy": sensor("battery_discharge", device_id=battery.id).entity_id,
        "power": sensor("battery_power", "power", device_id=battery.id).entity_id,
    }]
    entry = config_entry(DOMAIN, {"sources": source, "consumerLabel": label.label_id, "sourceRevision": "test-revision"})
    await hass.config_entries.async_add(entry)
    env = SimpleNamespace(hass=hass, entry=entry, sources=source, label=label, sensor=sensor, device=device, runtimes=[])
    yield env
    for runtime in env.runtimes:
        if not runtime.closed:
            await runtime.close()
    await hass.async_block_till_done()
    await hass.async_stop(force=True)


async def started(env):
    runtime = await Runtime.create(env.hass, env.entry)
    env.runtimes.append(runtime)
    await runtime.start()
    return runtime


def values(runtime):
    return runtime.registry.export()["consumers"]


def flat(env):
    return {**env.sources, "consumerLabel": env.label.label_id}


@pytest.mark.asyncio
async def test_actual_ha_config_and_options_flow(env):
    flow = ConfigFlow()
    flow.hass = env.hass
    # Separate fixture already has an entry: singleton guard is exercised first.
    assert (await flow.async_step_user())["reason"] == "already_configured"
    options = OptionsFlow()
    options.hass, options.handler = env.hass, env.entry.entry_id
    form = await options.async_step_sources()
    submitted = form["data_schema"](flat(env))
    result = await options.async_step_sources(submitted)
    assert result["type"] == "create_entry"
    assert result["data"]["sources"] == env.sources
    assert result["data"]["sourceRevision"] != "test-revision"


@pytest.mark.asyncio
async def test_source_validation_rejects_alias_and_cross_device_battery(env):
    invalid = {**env.sources, "gridExportEnergy": env.sources["gridImportEnergy"]}
    with pytest.raises(ValueError, match="more than once"):
        validate_sources(env.hass, invalid)
    invalid = {**env.sources, "batteries": [{**env.sources["batteries"][0], "power": env.sources["gridPower"]}]}
    with pytest.raises(ValueError, match="one physical device"):
        validate_sources(env.hass, invalid)


@pytest.mark.asyncio
async def test_label_discovery_without_hardcoded_meter_list(env):
    runtime = await started(env)
    assert not values(runtime)
    plug = env.device("new plug")
    power = env.sensor("new_power", "power", device_id=plug.id)
    energy = env.sensor("new_energy", device_id=plug.id, labelled=True, value="123.45")
    await asyncio.sleep(0.3)
    await env.hass.async_block_till_done()
    consumer = values(runtime)[0]
    assert consumer["bindings"][0]["energyRegistryId"] == energy.id
    assert consumer["bindings"][0]["powerRegistryId"] == power.id
    assert consumer["bindings"][0]["baselineAt"] > 0
    assert consumer["bindings"][0]["baselineAt"] >= runtime.quality.observed_from


@pytest.mark.asyncio
async def test_ambiguous_power_is_not_guessed_and_sources_cannot_be_loads(env):
    plug = env.device("plug")
    env.sensor("power_total", "power", device_id=plug.id)
    env.sensor("power_phase_alias", "power", device_id=plug.id)
    energy = env.sensor("energy_total", device_id=plug.id, labelled=True)
    source = er.async_get(env.hass).async_get(env.sources["gridImportEnergy"])
    er.async_get(env.hass).async_update_entity(source.entity_id, labels={env.label.label_id})
    runtime = await started(env)
    assert len(values(runtime)) == 1
    assert values(runtime)[0]["bindings"][-1]["powerEntity"] is None
    assert runtime.pending[energy.entity_id] == "ambiguous_power_sensor"
    assert runtime.pending[source.entity_id] == "source_cannot_be_consumer"


@pytest.mark.asyncio
async def test_outage_retains_binding_and_invalidates_quality(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    before = values(runtime)[0]
    env.hass.states.async_set(energy.entity_id, "unavailable")
    await env.hass.async_block_till_done()
    assert values(runtime)[0]["id"] == before["id"]
    assert values(runtime)[0]["bindings"][-1]["end"] is None
    assert runtime.quality.intervals[energy.id][-1]["status"] == "unavailable"


@pytest.mark.asyncio
async def test_unchanged_zero_does_not_create_transition_or_registry_revision(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    before = runtime.registry.export()["revision"]
    state = env.hass.states.get(energy.entity_id)
    for _ in range(5):
        env.hass.states.async_set(energy.entity_id, state.state, state.attributes)
    await env.hass.async_block_till_done()
    assert runtime.registry.export()["revision"] == before
    assert len(runtime.quality.intervals[energy.id]) == 1


@pytest.mark.asyncio
async def test_registry_rename_keeps_identity_and_source_binding(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    consumer = values(runtime)[0]
    er.async_get(env.hass).async_update_entity(energy.entity_id, new_entity_id="sensor.renamed_load")
    er.async_get(env.hass).async_update_entity(env.sources["gridImportEnergy"], new_entity_id="sensor.renamed_grid")
    for old, new in [(energy.entity_id, "sensor.renamed_load"), (env.sources["gridImportEnergy"], "sensor.renamed_grid")]:
        state = env.hass.states.get(old)
        if state:
            env.hass.states.async_set(new, state.state, state.attributes)
    await runtime.reconcile()
    assert values(runtime)[0]["id"] == consumer["id"]
    assert values(runtime)[0]["color"] == consumer["color"]
    assert values(runtime)[0]["bindings"][-1]["energyEntity"] == "sensor.renamed_load"
    assert runtime.sources["gridImportEnergy"] == "sensor.renamed_grid"


@pytest.mark.asyncio
async def test_unlabel_archive_manual_disable_and_storage_roundtrip(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    first = values(runtime)[0]
    er.async_get(env.hass).async_update_entity(energy.entity_id, labels=set())
    await runtime.reconcile()
    assert values(runtime)[0]["bindings"][0]["end"] is not None
    er.async_get(env.hass).async_update_entity(energy.entity_id, labels={env.label.label_id})
    await runtime.reconcile()
    assert values(runtime)[0]["id"] == first["id"]
    assert len(values(runtime)[0]["bindings"]) == 2
    revision = runtime.registry.export()["revision"]
    await runtime.mutate("disable", {"consumerId": first["id"]}, revision)
    await runtime.reconcile()
    assert not values(runtime)[0]["enabled"]
    await runtime.close()
    restored = await started(env)
    assert values(restored)[0]["color"] == first["color"]
    assert not values(restored)[0]["enabled"]
    assert any(q["status"] == "observer_gap" for q in restored.quality.intervals[energy.id])


@pytest.mark.asyncio
async def test_metadata_write_failure_does_not_commit_and_stale_revision_rejected(env, monkeypatch):
    env.sensor("load", labelled=True)
    runtime = await started(env)
    before = runtime.registry.export()
    monkeypatch.setattr(runtime.store, "async_save", AsyncMock(side_effect=OSError("disk full")))
    with pytest.raises(OSError):
        await runtime.mutate("update", {"consumerId": before["consumers"][0]["id"], "name": "Changed"}, before["revision"])
    assert runtime.registry.export() == before
    with pytest.raises(ValueError, match="reload"):
        await runtime.mutate("update", {"consumerId": before["consumers"][0]["id"], "name": "Changed"}, -1)
    monkeypatch.undo()


@pytest.mark.asyncio
async def test_snapshot_permissions_and_admin_mutation_decorator(env):
    runtime = await started(env)
    env.hass.data.setdefault(DOMAIN, {})[env.entry.entry_id] = runtime
    responses = []
    viewer = SimpleNamespace(is_admin=False, permissions=SimpleNamespace(check_entity=lambda *_: False))
    connection = SimpleNamespace(user=viewer, send_result=lambda *args: responses.append(args), send_error=lambda *args: responses.append(args))
    message = {"id": 1, "entry_id": env.entry.entry_id, "start": now_ms()-1000, "end": now_ms()}
    with pytest.raises(Unauthorized):
        websocket.snapshot(env.hass, connection, message)
    with pytest.raises(Unauthorized):
        websocket.mutate(env.hass, connection, {**message, "operation": "disable", "revision": 0})
    assert not responses
    viewer.permissions.check_entity = lambda *_: True
    websocket.snapshot(env.hass, connection, message)
    assert "pending" not in responses[0][1]


@pytest.mark.asyncio
async def test_unit_changes_do_not_become_trusted_numeric_zero(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    state = env.hass.states.get(energy.entity_id)
    env.hass.states.async_set(energy.entity_id, "0", {**state.attributes, "unit_of_measurement": "Wh"})
    await env.hass.async_block_till_done()
    assert runtime.quality.intervals[energy.id][-1]["status"] == "invalid"
    env.hass.states.async_set(energy.entity_id, "0", {"device_class": "energy", "state_class": "total_increasing"})
    await env.hass.async_block_till_done()
    assert runtime.quality.intervals[energy.id][-1]["status"] == "invalid"
    assert runtime.units[energy.id] == "kWh"


@pytest.mark.asyncio
async def test_companion_entry_setup_and_unload_register_real_ws_handlers(env):
    assert await async_setup_entry(env.hass, env.entry)
    runtime = env.hass.data[DOMAIN][env.entry.entry_id]
    env.runtimes.append(runtime)
    assert f"{DOMAIN}/snapshot" in env.hass.data["websocket_api"]
    assert await async_unload_entry(env.hass, env.entry)
    assert runtime.closed
    assert env.entry.entry_id not in env.hass.data[DOMAIN]

@pytest.mark.asyncio
async def test_explicit_power_mapping_resolves_ambiguity_and_keeps_energy_baseline(env):
    plug = env.device("plug")
    power = env.sensor("power", "power", device_id=plug.id)
    env.sensor("power_alias", "power", device_id=plug.id)
    energy = env.sensor("load", device_id=plug.id, labelled=True)
    runtime = await started(env)
    before = values(runtime)[0]
    await runtime.mutate("power", {"consumerId": before["id"], "powerEntity": power.entity_id}, runtime.registry.export()["revision"])
    after = values(runtime)[0]
    assert after["bindings"][-1]["powerRegistryId"] == power.id
    assert after["bindings"][-1]["baselineAt"] == before["bindings"][-1]["baselineAt"]
    assert energy.entity_id not in runtime.pending


@pytest.mark.asyncio
async def test_baseline_needs_evidence_and_preserves_bad_quality_until_acknowledged(env):
    energy = env.sensor("load", labelled=True)
    runtime = await started(env)
    consumer = values(runtime)[0]
    revision = runtime.registry.export()["revision"]
    with pytest.raises(ValueError, match="evidence"):
        await runtime.mutate("baseline", {"consumerId": consumer["id"], "start": now_ms()-10000, "evidence": ""}, revision)
    at = now_ms()-1000
    await runtime.mutate("baseline", {"consumerId": consumer["id"], "start": at, "evidence": "Controlled historical baseline fixture"}, revision)
    assert values(runtime)[0]["bindings"][-1]["baselineAt"] == at
    assert runtime.quality.observed_from > at


@pytest.mark.asyncio
async def test_restore_is_atomic_and_revision_keeps_increasing(env):
    env.sensor("load", labelled=True)
    runtime = await started(env)
    original = values(runtime)[0]
    backup = runtime._export(now_ms())
    await runtime.mutate("update", {"consumerId": original["id"], "name": "Changed"}, runtime.registry.export()["revision"])
    changed_revision = runtime.registry.export()["revision"]
    await runtime.restore(backup, changed_revision)
    assert values(runtime)[0]["name"] == original["name"]
    assert values(runtime)[0]["color"] == original["color"]
    assert runtime.registry.export()["revision"] > changed_revision
    bad = runtime._export(now_ms())
    bad["registry"]["schemaVersion"] = 999
    before = runtime.registry.export()
    with pytest.raises(ValueError, match="Unsupported"):
        await runtime.restore(bad, before["revision"])
    assert runtime.registry.export() == before


@pytest.mark.asyncio
async def test_future_store_version_refused_without_overwriting(env):
    from homeassistant.exceptions import UnsupportedStorageVersionError
    await Store(env.hass, 2, DOMAIN).async_save({"future": "must survive"})
    with pytest.raises(UnsupportedStorageVersionError):
        await Runtime.create(env.hass, env.entry)
    saved = await Store(env.hass, 2, DOMAIN).async_load()
    assert saved == {"future": "must survive"}


@pytest.mark.asyncio
async def test_source_change_creates_temporal_binding_and_does_not_rewrite_old_source(env):
    runtime = await started(env)
    old = runtime.sources["gridImportEnergy"]
    await runtime.close()
    new = env.sensor("replacement_grid_import")
    config = {**env.entry.data, "sources": {**env.sources, "gridImportEnergy": new.entity_id}, "sourceRevision": "explicit-replacement"}
    env.hass.config_entries.async_update_entry(env.entry, options=config)
    restored = await started(env)
    history = restored.source_history
    assert len(history) == 2
    assert history[0]["sources"]["gridImportEnergy"] == old
    assert history[1]["sources"]["gridImportEnergy"] == new.entity_id
    assert history[0]["end"] == history[1]["start"]


@pytest.mark.asyncio
async def test_closed_runtime_does_not_advance_quality_checkpoint_again(env):
    runtime = await started(env)
    await runtime.close()
    before = await runtime.store.async_load()
    await runtime.close()
    after = await runtime.store.async_load()
    assert after["quality"]["checkpoint"] == before["quality"]["checkpoint"]


@pytest.mark.asyncio
async def test_initial_user_form_rejects_invalid_sources_and_creates_valid_entry(env, monkeypatch):
    flow = ConfigFlow()
    flow.hass = env.hass
    monkeypatch.setattr(flow, "_async_current_entries", lambda: [])
    form = await flow.async_step_user()
    valid = form["data_schema"](flat(env))
    invalid = {**valid, "solarEnergy": valid["gridImportEnergy"]}
    assert (await flow.async_step_user(invalid))["errors"] == {"base": "invalid_sources"}
    result = await flow.async_step_user(valid)
    assert result["type"] == "create_entry"
    assert result["data"]["sources"]["batteries"] == env.sources["batteries"]


@pytest.mark.asyncio
async def test_label_before_first_valid_baseline_recovers_automatically(env):
    energy = env.sensor("delayed_energy", labelled=True, value="unavailable")
    runtime = await started(env)
    assert not values(runtime)
    assert energy.entity_id in runtime.awaiting_baseline
    state = env.hass.states.get(energy.entity_id)
    env.hass.states.async_set(energy.entity_id, "100", state.attributes)
    await asyncio.sleep(0.3)
    await env.hass.async_block_till_done()
    assert len(values(runtime)) == 1
    assert values(runtime)[0]["bindings"][-1]["energyRegistryId"] == energy.id
    assert energy.entity_id not in runtime.awaiting_baseline


@pytest.mark.asyncio
async def test_options_edit_refreshes_revision_after_conflicting_change(env):
    env.sensor("load", labelled=True)
    runtime = await started(env)
    env.hass.data.setdefault(DOMAIN, {})[env.entry.entry_id] = runtime
    consumer = values(runtime)[0]
    options = OptionsFlow()
    options.hass, options.handler = env.hass, env.entry.entry_id
    await options.async_step_consumer({"consumerId": consumer["id"], "operation": "update"})
    await runtime.mutate("update", {"consumerId": consumer["id"], "name": "Other editor"}, runtime.registry.export()["revision"])
    result = await options.async_step_edit({"name": "My edit"})
    assert result["errors"]["base"] == "invalid_metadata"
    assert values(runtime)[0]["name"] == "Other editor"
    assert (await options.async_step_edit({"name": "Reviewed edit"}))["type"] == "create_entry"
    assert values(runtime)[0]["name"] == "Reviewed edit"


@pytest.mark.asyncio
async def test_manual_registration_and_reused_meter_keep_distinct_consumer_history(env):
    energy = env.sensor("reused_meter")
    runtime = await started(env)
    await runtime.mutate("register", {"energyEntity": energy.entity_id, "name": "Old appliance"}, runtime.registry.export()["revision"])
    old = values(runtime)[0]
    with pytest.raises(ValueError, match="already registered"):
        await runtime.mutate("register", {"energyEntity": energy.entity_id, "name": "Accidental duplicate"}, runtime.registry.export()["revision"])
    await runtime.mutate("disable", {"consumerId": old["id"]}, runtime.registry.export()["revision"])
    await runtime.mutate("register", {"energyEntity": energy.entity_id, "name": "New appliance", "newConsumer": True}, runtime.registry.export()["revision"])
    before, after = values(runtime)
    assert before["bindings"][-1]["end"] <= after["bindings"][-1]["start"]
    assert before["id"] != after["id"]
    assert before["color"] != after["color"]


@pytest.mark.asyncio
async def test_vehicle_metadata_is_private_atomic_and_restores_old_backups(env, monkeypatch):
    import json
    env.sensor("ev", labelled=True)
    runtime = await started(env)
    env.hass.data.setdefault(DOMAIN, {})[env.entry.entry_id] = runtime
    consumer = values(runtime)[0]
    records = {"sessions": [{"number": 42, "valid": True, "_identity": "synthetic-private-token"}]}
    monkeypatch.setattr(runtime.peblar_sessions, "read", AsyncMock(return_value=records))
    old_backup = runtime._export(now_ms())
    old_backup.pop("vehicles")  # Existing 0.1.0 backups remain readable.
    revision = runtime.registry.export()["revision"]
    payload = {"consumerId": consumer["id"], "sessionNumber": 42, "name": "Private car"}
    await runtime.mutate("vehicle", payload, revision)
    assert runtime.registry.export()["revision"] == revision + 1
    assert values(runtime) == old_backup["registry"]["consumers"]
    assert "synthetic-private-token" not in json.dumps(runtime._export(now_ms()))
    profile = runtime.snapshot(now_ms()-1000, now_ms())["vehicleProfiles"][0]
    assert set(profile) == {"id", "consumerId", "name"}
    with pytest.raises(ValueError, match="reload"):
        await runtime.mutate("vehicle", payload, revision)
    with pytest.raises(ValueError, match="this consumer"):
        await runtime.mutate("vehicle", {"consumerId": "other", "removeId": profile["id"]}, revision+1)
    saved = runtime.vehicles.export()
    monkeypatch.setattr(runtime.store, "async_save", AsyncMock(side_effect=OSError("fixture disk failure")))
    with pytest.raises(OSError):
        await runtime.mutate("vehicle", {**payload, "name": "Failed rename"}, revision+1)
    assert runtime.vehicles.export() == saved
    monkeypatch.undo()
    await runtime.restore(old_backup, revision+1)
    assert runtime.vehicles.public() == []


@pytest.mark.asyncio
async def test_peblar_existing_runtime_client_contract_and_fail_closed(env):
    from custom_components.dynamic_energy_dashboard.vehicles import PeblarSessions
    vendor = config_entry("peblar", {})
    await env.hass.config_entries.async_add(vendor)
    client = SimpleNamespace(meter_history=AsyncMock())
    vendor.runtime_data = SimpleNamespace(authorization_coordinator=SimpleNamespace(peblar=client))
    meter = er.async_get(env.hass).async_get_or_create("sensor", "peblar", "synthetic-charger", config_entry=vendor)
    consumer = {"category": "ev", "bindings": [{"energyEntity": meter.entity_id, "end": None}]}
    assert PeblarSessions(env.hass).source(consumer)[2] is client
    vendor.runtime_data = SimpleNamespace(changed_contract=True)
    with pytest.raises(ValueError, match="may have changed"):
        PeblarSessions(env.hass).source(consumer)
    consumer["category"] = "appliance"
    with pytest.raises(ValueError, match="active EV"):
        PeblarSessions(env.hass).source(consumer)


@pytest.mark.asyncio
async def test_vehicle_options_accept_integer_selector_and_remove_profile(env, monkeypatch):
    env.sensor("ev", labelled=True)
    runtime = await started(env)
    env.hass.data.setdefault(DOMAIN, {})[env.entry.entry_id] = runtime
    consumer = values(runtime)[0]
    monkeypatch.setattr(runtime.peblar_sessions, "read", AsyncMock(return_value={"sessions": [
        {"number": 42, "valid": True, "_identity": "synthetic-private-token"}]}))
    options = OptionsFlow()
    options.hass, options.handler = env.hass, env.entry.entry_id
    await options.async_step_consumer({"consumerId": consumer["id"], "operation": "vehicle"})
    assert (await options.async_step_edit({"sessionNumber": float("inf"), "name": "Invalid"}))["errors"]
    assert (await options.async_step_edit({"sessionNumber": 42.0, "name": "Private car"}))["type"] == "create_entry"
    profile = runtime.vehicles.public()[0]
    await options.async_step_consumer({"consumerId": consumer["id"], "operation": "vehicle_remove"})
    assert (await options.async_step_edit({"removeId": profile["id"]}))["type"] == "create_entry"
    assert runtime.vehicles.public() == []


@pytest.mark.asyncio
async def test_vehicle_read_permissions_and_vendor_errors_are_sanitized(env, monkeypatch):
    env.sensor("ev", labelled=True)
    runtime = await started(env)
    env.hass.data.setdefault(DOMAIN, {})[env.entry.entry_id] = runtime
    consumer = values(runtime)[0]
    responses = []
    viewer = SimpleNamespace(is_admin=False, permissions=SimpleNamespace(check_entity=lambda *_: False))
    connection = SimpleNamespace(user=viewer, send_result=lambda *a: responses.append(a), send_error=lambda *a: responses.append(a))
    msg = {"id": 1, "entry_id": env.entry.entry_id, "consumer_id": consumer["id"], "start": now_ms()-1000, "end": now_ms()}
    monkeypatch.setattr(runtime.peblar_sessions, "public", AsyncMock(side_effect=ValueError("secret fixture card token")))
    with pytest.raises(Unauthorized):
        await websocket.vehicle_sessions.__wrapped__(env.hass, connection, msg)
    assert not responses
    viewer.permissions.check_entity = lambda *_: True
    await websocket.vehicle_sessions.__wrapped__(env.hass, connection, msg)
    assert responses == [(1, "sessions_unavailable", "Peblar session identification unavailable")]


