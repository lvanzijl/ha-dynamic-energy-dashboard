"""Synthetic Peblar read adapter: privacy, validation and bounded cache contracts."""
from datetime import UTC, datetime
import json
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest

from custom_components.dynamic_energy_dashboard.vehicles import PeblarSessions, VehicleProfiles, validate_sessions


def session(number=1, start=100, end=None, token="synthetic-private-token"):
    return NS(session_number=number, session_start_time=start, session_end_time=end, auth_token=token,
              session_start_energy_mwh=10000000, session_end_energy_mwh=20000000 if end is not None else None)


def history(*sessions, corrupted=False, flags=None):
    return NS(session=list(sessions), corrupted=corrupted, corrupted_session=flags or [])


def test_private_profiles_roundtrip_rename_and_public_whitelist():
    profiles = VehicleProfiles()
    identifier = profiles.assign("ev", "synthetic-private-token", "Private car")
    assert profiles.assign("ev", "synthetic-private-token", "Renamed") == identifier
    exported = profiles.export()
    assert "synthetic-private-token" not in json.dumps(exported)
    assert VehicleProfiles(exported).match("ev", "synthetic-private-token") == identifier
    assert profiles.match("other-ev", "synthetic-private-token") is None
    assert profiles.match("ev", "different-card") is None
    assert profiles.public() == [{"id": identifier, "consumerId": "ev", "name": "Renamed"}]
    assert "identity" not in json.dumps(profiles.public())
    assert VehicleProfiles().identity("synthetic-private-token") != profiles.identity("synthetic-private-token")
    profiles.remove(identifier)
    assert profiles.public() == []
    with pytest.raises(ValueError):
        profiles.remove(identifier)
    for number in range(100):
        profiles.assign("ev", f"fixture-card-{number}", f"Car {number}")
    with pytest.raises(ValueError, match="Too many"):
        profiles.assign("ev", "one-too-many", "Rejected")
    assert len(VehicleProfiles(profiles.export()).public()) == 100


@pytest.mark.parametrize("saved", [{}, {"salt": "x" * 64, "profiles": []}, {"salt": "00" * 32, "profiles": [{}]}])
def test_malformed_profile_storage_rejected(saved):
    with pytest.raises(ValueError):
        VehicleProfiles(saved)


def test_validation_retains_unknown_identity_and_corrupt_status():
    data = validate_sessions(history(session(token=None), session(2, 200, 300), flags=[False, True]), 400000)
    assert data[0]["_identity"] is None
    assert data[0]["valid"] is True
    assert data[1]["valid"] is False
    assert data[1]["end"] == 300000
    assert not validate_sessions(history(session(), corrupted=True), 400000)[0]["valid"]


def test_session_counters_are_raw_milliwatt_hours_and_resets_invalidate_attribution():
    item = session(end=200)
    item.session_start_energy_mwh = 10000999
    item.session_end_energy_mwh = 10400999
    row = validate_sessions(history(item), 400000)[0]
    assert row["startCounter"] == 10000999
    assert row["endCounter"] == 10400999
    item.session_end_energy_mwh = 1
    assert not validate_sessions(history(item), 400000)[0]["valid"]
    for value in (True, -1, float("nan"), 1.5, 9007199254740992):
        item.session_start_energy_mwh = value
        with pytest.raises(ValueError, match="counter"):
            validate_sessions(history(item), 400000)
    opened = session()
    opened.session_end_energy_mwh = 20000000
    assert validate_sessions(history(opened), 400000)[0]["endCounter"] is None


def test_filtered_sessions_accept_clean_whole_charger_validation_without_guessing_flag_indices():
    # Actual firmware shape: 11 selected sessions, 43 lifetime validation flags.
    selected = [session(number, 100 + number) for number in range(32, 43)]
    assert all(s["valid"] for s in validate_sessions(history(*selected, flags=[False] * 43), 400000))
    # A flagged lifetime row cannot safely be assigned to a selected row by position.
    flags = [False] * 43
    flags[0] = True
    assert not any(s["valid"] for s in validate_sessions(history(*selected, flags=flags), 400000))
    assert not any(s["valid"] for s in validate_sessions(history(*selected, flags=[False] * 43, corrupted=True), 400000))


@pytest.mark.parametrize("value", [history(session(start=float("nan"))), history(session(start=True)),
    history(session(start=300, end=200)), history(session(start=1000)), history(session(), session()),
    history(session(token=123)), history(session(), flags=[0])])
def test_invalid_session_history_rejected(value):
    with pytest.raises(ValueError):
        validate_sessions(value, 400000)


@pytest.mark.asyncio
async def test_bounded_read_cache_and_no_card_identity_on_public_api(monkeypatch):
    reader = PeblarSessions(None)
    client = NS(meter_history=AsyncMock(return_value=history(session())))
    consumer = {"id": "ev", "category": "ev", "bindings": [{"start": 0, "end": None, "energyEntity": "sensor.ev"}]}
    monkeypatch.setattr(reader, "source", lambda c: ("entry", c["bindings"][0], client))
    profiles = VehicleProfiles()
    identifier = profiles.assign("ev", "synthetic-private-token", "Private car")
    start = datetime(2025, 1, 1, tzinfo=UTC).timestamp() * 1000
    end = datetime(2025, 4, 1, tzinfo=UTC).timestamp() * 1000
    result = await reader.public(consumer, profiles, start, end)
    assert result["counterUnit"] == "mWh"
    assert result["sessions"][0]["startCounter"] == 10000000
    assert result["sessions"][0]["endCounter"] is None
    assert result["sessions"][0]["vehicleId"] == identifier
    assert "synthetic-private-token" not in json.dumps(result)
    assert "_identity" not in json.dumps(result)
    calls = client.meter_history.call_args_list
    assert 3 <= len(calls) <= 4
    assert all(0 < (c.kwargs["stop"] - c.kwargs["start"]).days <= 31 for c in calls)
    assert all(c.kwargs["start"].tzinfo == UTC for c in calls)
    count = len(calls)
    result["sessions"].clear()
    assert (await reader.public(consumer, profiles, start, end))["sessions"]
    assert client.meter_history.await_count == count
    for bounds in [(start, start), (start, start + 401 * 86400000), (True, end), (float("nan"), end)]:
        with pytest.raises(ValueError):
            await reader.read(consumer, *bounds)


@pytest.mark.asyncio
async def test_conflicting_duplicate_sessions_fail_closed(monkeypatch):
    reader = PeblarSessions(None)
    client = NS(meter_history=AsyncMock(side_effect=[history(session()), history(session(end=200))]))
    monkeypatch.setattr(reader, "source", lambda _: ("entry", {"start": 0, "energyEntity": "sensor.ev"}, client))
    with pytest.raises(ValueError, match="Conflicting"):
        await reader.read({}, 1700000000000, 1703000000000)
    assert not reader.cache
