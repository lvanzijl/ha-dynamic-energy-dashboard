"""Native config/options flows. Administration stays outside the dashboard."""
from copy import deepcopy
from datetime import datetime
from math import isfinite
from uuid import uuid4

import probatio as vol
from homeassistant import config_entries
from homeassistant.core import callback
from homeassistant.helpers import label_registry as lr, selector

from .configuration import validate_sources
from .const import DOMAIN


def entity_selector(kind):
    return selector.EntitySelector({"filter": {"domain": "sensor", "device_class": kind}})


def schema(existing=None):
    existing = existing or {}
    defaults = {**existing.get("sources", {}), "consumerLabel": existing.get("consumerLabel")}
    fields = {}
    for key in ("gridImportEnergy", "gridExportEnergy", "solarEnergy", "gridPower", "solarPower"):
        marker = vol.Required(key, default=defaults[key]) if defaults.get(key) else vol.Required(key)
        fields[marker] = entity_selector("power" if key.endswith("Power") else "energy")
    fields[vol.Required("batteries", default=defaults.get("batteries", []))] = selector.ObjectSelector({
        "multiple": True,
        "fields": {key: {"selector": entity_selector(kind), "label": label, "required": True}
                   for key, kind, label in (("chargeEnergy", "energy", "Energie geladen"),
                                           ("dischargeEnergy", "energy", "Energie ontladen"),
                                           ("power", "power", "Vermogen (positief = laden)"))},
    })
    marker = vol.Required("consumerLabel", default=defaults["consumerLabel"]) if defaults.get("consumerLabel") else vol.Required("consumerLabel")
    fields[marker] = selector.LabelSelector()
    return vol.Schema(fields)


def validate_input(hass, user_input):
    if not lr.async_get(hass).async_get_label(user_input["consumerLabel"]):
        raise ValueError("Consumer label is missing")
    sources = validate_sources(hass, {key: value for key, value in user_input.items() if key != "consumerLabel"})
    return {"sources": sources, "consumerLabel": user_input["consumerLabel"], "sourceRevision": str(uuid4())}


class ConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")
        errors = {}
        if user_input is not None:
            try:
                data = validate_input(self.hass, user_input)
            except (ValueError, KeyError, TypeError):
                errors["base"] = "invalid_sources"
            else:
                return self.async_create_entry(title="Dynamisch energieoverzicht", data=data)
        return self.async_show_form(step_id="user", data_schema=schema(), errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry):
        return OptionsFlow()


class OptionsFlow(config_entries.OptionsFlow):
    async def async_step_init(self, user_input=None):
        return self.async_show_menu(step_id="init", menu_options=["sources", "consumer", "register"])

    async def async_step_sources(self, user_input=None):
        errors = {}
        if user_input is not None:
            try:
                data = validate_input(self.hass, user_input)
            except (ValueError, KeyError, TypeError):
                errors["base"] = "invalid_sources"
            else:
                return self.async_create_entry(title="", data=data)
        return self.async_show_form(step_id="sources", data_schema=schema(self.config_entry.options or self.config_entry.data), errors=errors)

    def _runtime(self):
        return self.hass.data[DOMAIN][self.config_entry.entry_id]

    async def async_step_register(self, user_input=None):
        errors = {}
        runtime = self._runtime()
        if user_input is not None:
            try:
                await runtime.mutate("register", dict(user_input), self._revision)
            except (ValueError, KeyError, StopIteration):
                errors["base"] = "invalid_metadata"
            else:
                return self.async_create_entry(title="", data=dict(self.config_entry.options))
        self._revision = runtime.registry.export()["revision"]
        return self.async_show_form(step_id="register", data_schema=vol.Schema({
            vol.Required("energyEntity"): entity_selector("energy"),
            vol.Optional("powerEntity"): entity_selector("power"),
            vol.Required("name"): selector.TextSelector(),
            vol.Optional("newConsumer", default=False): selector.BooleanSelector(),
            vol.Optional("scopeKey"): selector.TextSelector(),
            vol.Optional("scopeEvidence"): selector.TextSelector({"multiline": True}),
        }), errors=errors)

    async def async_step_consumer(self, user_input=None):
        consumers = self._runtime().registry.export()["consumers"]
        if not consumers:
            return self.async_abort(reason="no_consumers")
        if user_input is not None:
            if not any(c["id"] == user_input.get("consumerId") for c in consumers):
                return self.async_abort(reason="consumer_missing")
            self._consumer_id = user_input["consumerId"]
            self._operation = user_input["operation"]
            self._revision = self._runtime().registry.export()["revision"]
            return await self.async_step_edit()
        return self.async_show_form(step_id="consumer", data_schema=vol.Schema({
            vol.Required("consumerId"): selector.SelectSelector({"options": [{"value": c["id"], "label": c["name"]} for c in consumers]}),
            vol.Required("operation", default="update"): selector.SelectSelector({
                "options": ["update", "power", "baseline", "replace", "disable", "enable", "vehicle", "vehicle_remove"], "translation_key": "operation",
            }),
        }))

    async def async_step_edit(self, user_input=None):
        runtime = self._runtime()
        consumer = next((c for c in runtime.registry.export()["consumers"] if c["id"] == self._consumer_id), None)
        if consumer is None:
            return self.async_abort(reason="consumer_missing")
        errors = {}
        if user_input is not None:
            payload = {**deepcopy(user_input), "consumerId": self._consumer_id}
            try:
                if self._operation == "vehicle":
                    number = payload.get("sessionNumber")
                    if isinstance(number, bool) or not isinstance(number, (int, float)) or not isfinite(number) or int(number) != number:
                        raise ValueError("A whole session number is required")
                    payload["sessionNumber"] = int(number)
                if self._operation == "disable" and not payload.pop("confirm", False):
                    raise ValueError("Confirm disabling first")
                if self._operation == "baseline":
                    at = datetime.fromisoformat(payload["start"])
                    if at.tzinfo is None:
                        raise ValueError("An explicit timezone is required")
                    payload["start"] = at.timestamp() * 1000
                await runtime.mutate("vehicle" if self._operation == "vehicle_remove" else self._operation, payload, self._revision)
            except (ValueError, KeyError, StopIteration):
                errors["base"] = "invalid_metadata"
                self._revision = runtime.registry.export()["revision"]
            else:
                return self.async_create_entry(title="", data=dict(self.config_entry.options))
        binding = consumer["bindings"][-1]
        fields = {}
        if self._operation == "vehicle":
            fields[vol.Required("sessionNumber")] = selector.NumberSelector({"min": 0, "step": 1, "mode": "box"})
            fields[vol.Required("name")] = selector.TextSelector()
        elif self._operation == "vehicle_remove":
            profiles = [p for p in runtime.vehicles.public() if p["consumerId"] == self._consumer_id]
            if not profiles:
                return self.async_abort(reason="no_vehicles")
            fields[vol.Required("removeId")] = selector.SelectSelector({"options": [{"value": p["id"], "label": p["name"]} for p in profiles]})
        elif self._operation == "update":
            for key in ("name", "icon", "color", "category", "area"):
                fields[vol.Optional(key, default=consumer.get(key) or "")] = selector.TextSelector()
            parents = [{"value": "", "label": "Geen"}] + [
                {"value": c["id"], "label": c["name"]} for c in runtime.registry.export()["consumers"] if c["id"] != consumer["id"]]
            fields[vol.Optional("parentId", default=binding.get("parentId") or "")] = selector.SelectSelector({"options": parents})
        elif self._operation in {"replace", "enable"}:
            fields[vol.Required("energyEntity")] = entity_selector("energy")
            fields[vol.Optional("powerEntity")] = entity_selector("power")
        elif self._operation == "power":
            fields[vol.Optional("powerEntity")] = entity_selector("power")
        elif self._operation == "baseline":
            fields[vol.Required("start")] = selector.TextSelector()
            fields[vol.Required("evidence")] = selector.TextSelector({"multiline": True})
        elif self._operation == "disable":
            fields[vol.Required("confirm", default=False)] = selector.BooleanSelector()
        else:
            return self.async_abort(reason="invalid_operation")
        return self.async_show_form(step_id="edit", data_schema=vol.Schema(fields), errors=errors,
                                    description_placeholders={"consumer": consumer["name"]})

