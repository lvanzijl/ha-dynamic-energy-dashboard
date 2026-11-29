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
    for command in (snapshot, mutate, export, restore):
        websocket_api.async_register_command(hass, command)

