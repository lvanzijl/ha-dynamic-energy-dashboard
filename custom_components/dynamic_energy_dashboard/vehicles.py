"""Read-only Peblar sessions and private card-to-vehicle metadata; no energy arithmetic."""
import asyncio
from copy import deepcopy
from datetime import UTC, datetime, timedelta
import hashlib
import hmac
import math
import secrets
from time import monotonic
import uuid

from homeassistant.helpers import entity_registry as er


def stamp(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Invalid session timestamp")
    return value


def meter_counter(value):
    if value is not None and (type(value) is not int or not 0 <= value <= 9007199254740991):
        raise ValueError("Invalid session counter")
    return value


class VehicleProfiles:
    def __init__(self, saved=None):
        data = deepcopy(saved) if saved is not None else {"salt": secrets.token_hex(32), "profiles": []}
        if not isinstance(data, dict) or set(data) != {"salt", "profiles"}:
            raise ValueError("Invalid vehicle metadata")
        if not isinstance(data["salt"], str) or len(data["salt"]) != 64:
            raise ValueError("Invalid vehicle metadata")
        try:
            bytes.fromhex(data["salt"])
        except ValueError as error:
            raise ValueError("Invalid vehicle metadata") from error
        if not isinstance(data["profiles"], list) or len(data["profiles"]) > 100:
            raise ValueError("Invalid vehicle profiles")
        seen = set()
        ids = set()
        for profile in data["profiles"]:
            if not isinstance(profile, dict) or set(profile) != {"id", "consumerId", "identity", "name"}:
                raise ValueError("Invalid vehicle profile")
            if not all(isinstance(profile[k], str) and profile[k] for k in profile):
                raise ValueError("Invalid vehicle profile")
            if len(profile["name"]) > 80 or len(profile["identity"]) != 64:
                raise ValueError("Invalid vehicle profile")
            try:
                uuid.UUID(profile["id"])
                bytes.fromhex(profile["identity"])
            except ValueError as error:
                raise ValueError("Invalid vehicle profile") from error
            key = (profile["consumerId"], profile["identity"])
            if key in seen or profile["id"] in ids:
                raise ValueError("Duplicate vehicle profile")
            seen.add(key)
            ids.add(profile["id"])
        self.data = data

    def export(self):
        return deepcopy(self.data)

    def public(self):
        return [{k: p[k] for k in ("id", "consumerId", "name")} for p in self.data["profiles"]]

    def identity(self, token):
        if not isinstance(token, str) or not token.strip():
            return None
        return hmac.new(bytes.fromhex(self.data["salt"]), token.strip().encode(), hashlib.sha256).hexdigest()

    def match(self, consumer_id, token):
        identity = self.identity(token)
        return next((p["id"] for p in self.data["profiles"]
                     if p["consumerId"] == consumer_id and identity and p["identity"] == identity), None)

    def assign(self, consumer_id, token, name):
        identity = self.identity(token)
        if identity is None or not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            raise ValueError("A named vehicle needs an identified session")
        profile = next((p for p in self.data["profiles"]
                        if p["consumerId"] == consumer_id and p["identity"] == identity), None)
        if profile is None:
            if len(self.data["profiles"]) >= 100:
                raise ValueError("Too many vehicle profiles")
            profile = {"id": str(uuid.uuid4()), "consumerId": consumer_id, "identity": identity, "name": name.strip()}
            self.data["profiles"].append(profile)
        else:
            profile["name"] = name.strip()
        return profile["id"]

    def remove(self, profile_id):
        found = [p for p in self.data["profiles"] if p["id"] == profile_id]
        if not found:
            raise ValueError("Unknown vehicle")
        self.data["profiles"].remove(found[0])


def validate_sessions(history, through):
    """Whitelist the library model; card identifiers never leave the server."""
    if not isinstance(history.session, list) or len(history.session) > 5000:
        raise ValueError("Unexpected charger history")
    flags = history.corrupted_session
    if not isinstance(flags, list) or any(type(flag) is not bool for flag in flags):
        raise ValueError("Invalid charger validation flags")
    if type(history.corrupted) is not bool:
        raise ValueError("Invalid charger validation")
    result = []
    seen = set()
    for index, item in enumerate(history.session):
        number = item.session_number
        if type(number) is not int or number < 0 or number in seen:
            raise ValueError("Invalid session number")
        seen.add(number)
        start = stamp(item.session_start_time) * 1000
        end = stamp(item.session_end_time) * 1000 if item.session_end_time is not None else None
        if start < 0 or start > through or (end is not None and (end < start or end > through)):
            raise ValueError("Invalid session bounds")
        token = item.auth_token
        if token is not None and (not isinstance(token, str) or len(token) > 512):
            raise ValueError("Invalid session identity")
        # Filtered history can carry lifetime flags. Do not guess their row indices.
        aligned = bool(flags) and len(flags) == len(history.session)
        valid = not flags[index] if aligned else not history.corrupted and not any(flags)
        start_counter = meter_counter(getattr(item, "session_start_energy_mwh", None))
        end_counter = meter_counter(getattr(item, "session_end_energy_mwh", None))
        if end is None:
            end_counter = None  # A changing live counter is not a session-end boundary.
        if start_counter is not None and end_counter is not None and end_counter < start_counter:
            valid = False
        result.append({"number": number, "start": start, "end": end, "valid": valid, "_identity": token,
                       "startCounter": start_counter, "endCounter": end_counter})
    return sorted(result, key=lambda s: (s["start"], s["number"]))


class PeblarSessions:
    """One version-guarded adapter to the existing integration's authenticated client.

    HA config-entry runtime_data is integration-specific. Keep that coupling here;
    missing/changed clients fail closed, never create another login or modify a charger.
    """
    def __init__(self, hass):
        self.hass = hass
        self.cache = {}
        self.lock = asyncio.Lock()

    def source(self, consumer):
        binding = next((b for b in reversed(consumer["bindings"]) if b["end"] is None), None)
        if consumer.get("category") != "ev" or binding is None:
            raise ValueError("Vehicle profiles require an active EV consumer")
        entity = er.async_get(self.hass).async_get(binding["energyEntity"])
        if entity is None or entity.platform != "peblar":
            raise ValueError("Vehicle identification is available for Peblar consumers")
        entry = self.hass.config_entries.async_get_entry(entity.config_entry_id)
        vendor = getattr(entry, "runtime_data", None)
        coordinator = getattr(vendor, "authorization_coordinator", None)
        client = getattr(coordinator, "peblar", None)
        if entry is None or entry.domain != "peblar" or not callable(getattr(client, "meter_history", None)):
            raise ValueError("Peblar session reader is unavailable; integration may have changed")
        return entry.entry_id, binding, client

    async def read(self, consumer, start, end):
        stamp(start)
        stamp(end)
        now = datetime.now(UTC).timestamp() * 1000
        end = min(end, now)
        if end <= start or end - start > 400 * 86400000:
            raise ValueError("Session range must be positive and at most 400 days")
        entry_id, binding, client = self.source(consumer)
        # Query starts before the displayed range to find already-connected sessions.
        start = max(start, binding["start"])
        query_start = datetime.fromtimestamp(start / 1000, UTC).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=7)
        query_end = datetime.fromtimestamp(end / 1000, UTC).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
        if query_end <= query_start:
            raise ValueError("No session range for this meter")
        key = (entry_id, binding["energyEntity"], query_start.isoformat(), query_end.isoformat())
        async with self.lock:
            cached = self.cache.get(key)
            ttl = 60 if end > now - 86400000 else 900
            if cached and monotonic() - cached["cachedAt"] < ttl:
                return deepcopy(cached)
            cursor, by_number = query_start, {}
            through = datetime.now(UTC).timestamp() * 1000
            # Small bounded reads, not an unbounded lifetime-history download.
            while cursor < query_end:
                stop = min(cursor + timedelta(days=31), query_end)
                async with asyncio.timeout(30):
                    history = await client.meter_history(start=cursor, stop=stop)
                through = datetime.now(UTC).timestamp() * 1000
                for session in validate_sessions(history, through):
                    previous = by_number.get(session["number"])
                    if previous is not None and previous != session:
                        raise ValueError("Conflicting session records")
                    by_number[session["number"]] = session
                if len(by_number) > 5000:
                    raise ValueError("Too many session records")
                cursor = stop
            sessions = sorted(by_number.values(), key=lambda s: (s["start"], s["number"]))
            result = {"sessions": sessions, "through": through, "cachedAt": monotonic(),
                      "energyEntity": binding["energyEntity"], "queryStart": query_start.timestamp() * 1000}
            self.cache[key] = result
            while len(self.cache) > 8:
                self.cache.pop(next(iter(self.cache)))
            return deepcopy(result)

    async def public(self, consumer, profiles, start, end):
        result = await self.read(consumer, start, end)
        return {"consumerId": consumer["id"], "energyEntity": result["energyEntity"],
                "dataThrough": result["through"], "queryStart": result["queryStart"], "counterUnit": "mWh",
                "sessions": [{"number": s["number"], "start": s["start"], "end": s["end"],
                              "startCounter": s["startCounter"], "endCounter": s["endCounter"],
                              "valid": s["valid"], "vehicleId": profiles.match(consumer["id"], s["_identity"])}
                             for s in result["sessions"]]}
