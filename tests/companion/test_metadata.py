"""Pure metadata tests; these do not simulate HA Store, config flows or permissions."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]


def load(name):
    spec = importlib.util.spec_from_file_location(
        name, ROOT / "custom_components" / "dynamic_energy_dashboard" / f"{name}.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


registry = load("registry")
quality = load("quality")


def meter(number, *, scope=None):
    return {"registryId": f"registry-{number}", "entityId": f"sensor.meter_{number}",
            "scopeKey": scope or f"scope-{number}", "powerEntity": f"sensor.power_{number}",
            "powerRegistryId": f"power-registry-{number}"}


class RegistryTests(unittest.TestCase):
    def test_registration_idempotent_and_colors_survive_roundtrip(self):
        r = registry.ConsumerRegistry()
        first = r.register(meter(1), 100, name="Droger")
        snapshot = r.export()
        self.assertEqual(r.register(meter(1), 200, name="Ignored"), first)
        self.assertEqual(r.export()["revision"], snapshot["revision"])
        restored = registry.ConsumerRegistry(snapshot)
        restored.register(meter(2), 300, name="Study group")
        self.assertEqual(restored.export()["consumers"][0]["color"], snapshot["consumers"][0]["color"])
        self.assertNotEqual(restored.export()["consumers"][1]["color"], snapshot["consumers"][0]["color"])

    def test_export_has_no_shared_mutable_reference(self):
        r = registry.ConsumerRegistry()
        r.register(meter(1), 100, name="One")
        exported = r.export()
        exported["consumers"][0]["name"] = "Changed"
        self.assertEqual(r.export()["consumers"][0]["name"], "One")

    def test_suspend_and_resume_preserve_old_history_and_first_valid_baselines(self):
        r = registry.ConsumerRegistry()
        first = r.register(meter(1), 100, name="One")
        r.suspend(first, 200)
        self.assertEqual(r.register(meter(1), 300, name="One"), first)
        bindings = r.export()["consumers"][0]["bindings"]
        self.assertEqual(bindings[0]["end"], 200)
        self.assertEqual(bindings[1]["baselineAt"], 300)
        self.assertEqual(bindings[1]["start"], 300)

    def test_disabled_consumer_is_not_automatically_reenabled(self):
        r = registry.ConsumerRegistry()
        first = r.register(meter(1), 100, name="One")
        r.suspend(first, 200, disable=True)
        r.register(meter(1), 300, name="One")
        self.assertEqual(len(r.export()["consumers"][0]["bindings"]), 1)
        r.enable(first, meter(1), 400)
        self.assertEqual(r.export()["consumers"][0]["bindings"][-1]["baselineAt"], 400)

    def test_replacement_keeps_identity_color_without_subtracting_unrelated_counters(self):
        r = registry.ConsumerRegistry()
        first = r.register(meter(1), 100, name="Droger")
        color = r.export()["consumers"][0]["color"]
        r.replace(first, meter(2), 200)
        consumer = r.export()["consumers"][0]
        self.assertEqual(consumer["id"], first)
        self.assertEqual(consumer["color"], color)
        self.assertEqual(consumer["bindings"][0]["end"], 200)
        self.assertEqual(consumer["bindings"][1]["energyRegistryId"], "registry-2")

    def test_rename_uses_registry_identity_and_retains_alias(self):
        r = registry.ConsumerRegistry()
        r.register(meter(1), 100, name="Droger")
        r.renamed("registry-1", "sensor.droger_energy")
        binding = r.export()["consumers"][0]["bindings"][0]
        self.assertEqual(binding["energyEntity"], "sensor.droger_energy")
        self.assertEqual(binding["entityAliases"], ["sensor.meter_1"])
        self.assertEqual(binding["baselineAt"], 100)

    def test_alias_scope_rejected_transactionally(self):
        r = registry.ConsumerRegistry()
        r.register(meter(1), 100, name="One")
        before = r.export()
        with self.assertRaisesRegex(ValueError, "Overlapping"):
            r.register(meter(2, scope="scope-1"), 200, name="Alias")
        self.assertEqual(r.export(), before)

    def test_parent_cycle_rejected_and_name_edit_does_not_remove_parent(self):
        r = registry.ConsumerRegistry()
        parent = r.register(meter(1), 100, name="Parent")
        child = r.register(meter(2), 100, name="Child")
        r.configure(child, 200, parent_id=parent)
        r.configure(child, 250, name="Renamed child")
        self.assertEqual(r.export()["consumers"][1]["bindings"][-1]["parentId"], parent)
        before = r.export()
        with self.assertRaisesRegex(ValueError, "cycle"):
            r.configure(parent, 300, parent_id=child)
        self.assertEqual(r.export(), before)

    def test_explicit_new_load_on_reused_meter_has_new_identity(self):
        r = registry.ConsumerRegistry()
        old = r.register(meter(1), 100, name="Old appliance")
        r.suspend(old, 200)
        new = r.register(meter(1), 300, name="New appliance", force_new=True)
        self.assertNotEqual(old, new)
        self.assertEqual(r.register(meter(1), 400, name="New appliance"), new)

    def test_future_schema_invalid_units_and_invalid_metadata_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unsupported"):
            registry.ConsumerRegistry({"schemaVersion": 2, "revision": 0, "consumers": []})
        r = registry.ConsumerRegistry()
        with self.assertRaises(ValueError):
            r.register({**meter(1), "entityId": "switch.relay"}, 100, name="Not an energy sensor")
        self.assertEqual(r.export()["revision"], 0)


class QualityTests(unittest.TestCase):
    def test_unchanged_availability_coalesces(self):
        q = quality.QualityLog(100)
        q.observe("one", 100, "available")
        q.observe("one", 200, "available")
        self.assertEqual(len(q.export(200)["sources"]["one"]), 1)
        q.observe("one", 300, "unavailable")
        self.assertEqual(q.snapshot(100, 400, 400)["one"]["intervals"][0]["end"], 300)

    def test_restart_gap_is_explicit_after_last_durable_checkpoint(self):
        q = quality.QualityLog(100)
        q.observe("one", 100, "available")
        saved = q.export(200)
        restarted = quality.QualityLog(500, saved)
        restarted.observe("one", 500, "available")
        intervals = restarted.snapshot(100, 600, 600)["one"]["intervals"]
        self.assertEqual(intervals, [
            {"start": 100, "end": 200, "status": "available"},
            {"start": 200, "end": 500, "status": "observer_gap"},
            {"start": 500, "end": 600, "status": "available"},
        ])

    def test_no_retroactive_certification_before_monitoring(self):
        q = quality.QualityLog(100)
        q.observe("one", 150, "available")
        intervals = q.snapshot(0, 200, 200)["one"]["intervals"]
        self.assertEqual(intervals[0]["start"], 150)
        with self.assertRaises(ValueError):
            q.observe("one", 99, "available")

    def test_corrupt_or_future_storage_and_backwards_clock_rejected(self):
        with self.assertRaises(ValueError):
            quality.QualityLog(100, {"schemaVersion": 2})
        q = quality.QualityLog(100)
        q.observe("one", 200, "available")
        with self.assertRaises(ValueError):
            q.export(150)
        with self.assertRaises(ValueError):
            quality.QualityLog(250, q.export(300))


if __name__ == "__main__":
    unittest.main()

