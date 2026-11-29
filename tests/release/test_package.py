"""Publication contents are allowlisted; real installation evidence is never distributed."""
import importlib.util
import json
from pathlib import Path
from zipfile import ZipFile

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("build_release", ROOT / "scripts" / "build_release.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def test_publication_excludes_installation_inventory_history_and_credentials():
    files = builder.publication_files("example-owner/example-energy")
    assert "README.md" in files and "LICENSE" in files
    assert not any(path.startswith(("energy-discovery/", ".tools/", ".venv", ".codex", "tests/fixtures/")) for path in files)
    assert not any("native" in path or "backup.json" in path for path in files)
    assert not any(path.endswith(".pyc") for path in files)
    assert [path for path in files if path.endswith(".png")] == ["custom_components/dynamic_energy_dashboard/brand/icon.png"]
    assert files["custom_components/dynamic_energy_dashboard/brand/icon.png"].startswith(b"\x89PNG\r\n\x1a\n")
    private_inventory = ROOT / "energy-discovery" / "sensor-inventory.json"
    if private_inventory.exists():
        records = json.loads(private_inventory.read_text(encoding="utf-8-sig"))["sensors"]
        prohibited = [record["entity_id"].encode() for record in records]
        assert not any(marker in data for marker in prohibited for data in files.values())
    manifest = json.loads(files["custom_components/dynamic_energy_dashboard/manifest.json"])
    assert manifest["documentation"] == "https://github.com/example-owner/example-energy#readme"
    assert manifest["codeowners"] == ["@example-owner"]
    assert manifest["requirements"] == []


def test_build_produces_reviewable_archives_and_refuses_overwrite(tmp_path):
    destination = tmp_path / "candidate"
    manifest = builder.build("example-owner/example-energy", destination)
    assert manifest["published"] is False and manifest["installed"] is False
    with ZipFile(destination / "integration-candidate.zip") as archive:
        assert all(path.startswith("custom_components/dynamic_energy_dashboard/") for path in archive.namelist())
        assert "custom_components/dynamic_energy_dashboard/config_flow.py" in archive.namelist()
    with ZipFile(destination / "publication-candidate.zip") as archive:
        assert set(archive.namelist()) == set(manifest["files"])
    with pytest.raises(FileExistsError):
        builder.build("example-owner/example-energy", destination)


def test_repository_identifier_cannot_be_used_as_path():
    for name in ("../../private", "https://github.com/owner/repo", "owner/repo/extra"):
        with pytest.raises(ValueError):
            builder.publication_files(name)


@pytest.mark.asyncio
async def test_actual_ha_loader_reads_packaged_integration(tmp_path, monkeypatch):
    import sys
    import custom_components
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import frame
    from homeassistant import loader
    files = builder.publication_files("example-owner/example-energy")
    for name, data in files.items():
        if name.startswith("custom_components/"):
            path = tmp_path / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    hass = HomeAssistant(str(tmp_path))
    frame.async_setup(hass)
    loader.async_setup(hass)
    monkeypatch.setattr(custom_components, "__path__", [str(tmp_path / "custom_components")])
    for module_name in list(sys.modules):
        if module_name == "custom_components.dynamic_energy_dashboard" or module_name.startswith("custom_components.dynamic_energy_dashboard."):
            monkeypatch.delitem(sys.modules, module_name)
    integration = await loader.async_get_integration(hass, "dynamic_energy_dashboard")
    assert integration.version == "0.2.1"
    assert integration.manifest["config_flow"] is True
    assert integration.manifest["documentation"] == "https://github.com/example-owner/example-energy#readme"
    component = await integration.async_get_component()
    assert Path(component.__file__).resolve().parent == tmp_path / "custom_components" / "dynamic_energy_dashboard"
    await hass.async_stop(force=True)

