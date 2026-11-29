"""Authenticated read snapshots; metadata mutations are admin-only."""
import probatio as vol
from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.exceptions import Unauthorized

from .const import DOMAIN


def runtime_for(hass, entry_id):
    runtime = hass.data.get(DOMAIN, {}).get(entry_id)
    if runtime is None:
        raise ValueError("Energy metadata integration is not loaded")
    return runtime


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/snapshot",
    vol.Required("entry_id"): str, vol.Required("start"): vol.Any(int, float), vol.Required("end"): vol.Any(int, float),
})
@callback
def snapshot(hass, connection, msg):
    runtime = runtime_for(hass, msg["entry_id"])
    user = connection.user
    if user is None or any(not user.permissions.check_entity(entity_id, POLICY_READ) for entity_id in runtime.required_entities()):
        raise Unauthorized
    try:
        result = runtime.snapshot(msg["start"], msg["end"], admin=user.is_admin)
    except ValueError as error:
        connection.send_error(msg["id"], "invalid_range", str(error))
    else:
        connection.send_result(msg["id"], result)


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/registry",
    vol.Required("entry_id"): str, vol.Required("operation"): str,
    vol.Required("revision"): int, vol.Optional("payload", default={}): dict,
})
@websocket_api.require_admin
@websocket_api.async_response
async def mutate(hass, connection, msg):
    try:
        result = await runtime_for(hass, msg["entry_id"]).mutate(msg["operation"], msg["payload"], msg["revision"])
    except (ValueError, KeyError, StopIteration) as error:
        connection.send_error(msg["id"], "invalid_metadata", str(error))
    else:
        connection.send_result(msg["id"], result)


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/export", vol.Required("entry_id"): str,
})
@websocket_api.require_admin
@callback
def export(hass, connection, msg):
    runtime = runtime_for(hass, msg["entry_id"])
    from .runtime import now_ms
    connection.send_result(msg["id"], runtime._export(now_ms()))


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/vehicle_sessions", vol.Required("entry_id"): str,
    vol.Required("consumer_id"): str, vol.Required("start"): vol.Any(int, float),
    vol.Required("end"): vol.Any(int, float),
})
@websocket_api.async_response
async def vehicle_sessions(hass, connection, msg):
    runtime = runtime_for(hass, msg["entry_id"])
    user = connection.user
    if user is None or any(not user.permissions.check_entity(entity_id, POLICY_READ) for entity_id in runtime.required_entities()):
        raise Unauthorized
    consumer = next((c for c in runtime.registry.export()["consumers"] if c["id"] == msg["consumer_id"]), None)
    if consumer is None:
        connection.send_error(msg["id"], "invalid_consumer", "Unknown EV consumer")
        return
    try:
        result = await runtime.peblar_sessions.public(consumer, runtime.vehicles, msg["start"], msg["end"])
    except Exception:
        # Vendor errors may contain response bodies. Do not reveal card IDs or credentials.
        connection.send_error(msg["id"], "sessions_unavailable", "Peblar session identification unavailable")
    else:
        connection.send_result(msg["id"], result)


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/restore", vol.Required("entry_id"): str,
    vol.Required("revision"): int, vol.Required("backup"): dict, vol.Required("confirm"): True,
})
@websocket_api.require_admin
@websocket_api.async_response
async def restore(hass, connection, msg):
    try:
        runtime = runtime_for(hass, msg["entry_id"])
        if msg.get("confirm") is not True:
            raise ValueError("Explicit restore confirmation required")
        await runtime.restore(msg["backup"], msg["revision"])
    except (ValueError, KeyError, TypeError) as error:
        connection.send_error(msg["id"], "invalid_backup", str(error))
    else:
        connection.send_result(msg["id"], {"revision": runtime.registry.export()["revision"]})


@callback
def register(hass):
    for command in (snapshot, mutate, export, restore, vehicle_sessions):
        websocket_api.async_register_command(hass, command)

