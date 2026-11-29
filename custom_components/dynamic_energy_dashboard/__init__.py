"""HA-hosted consumer/quality metadata. Energy arithmetic lives in TypeScript."""
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError

from .const import DOMAIN
from .runtime import Runtime
from .websocket import register


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if DOMAIN not in hass.data:
        hass.data[DOMAIN] = {}
        register(hass)
    try:
        runtime = await Runtime.create(hass, entry)
        await runtime.start()
    except (ValueError, KeyError, TypeError) as error:
        raise ConfigEntryError(f"Invalid energy metadata configuration: {error}") from error
    hass.data[DOMAIN][entry.entry_id] = runtime
    entry.async_on_unload(entry.add_update_listener(_options_updated))
    return True


async def _options_updated(hass: HomeAssistant, entry: ConfigEntry):
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    runtime = hass.data[DOMAIN][entry.entry_id]
    await runtime.close()
    hass.data[DOMAIN].pop(entry.entry_id)
    return True

