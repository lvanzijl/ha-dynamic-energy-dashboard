"""Build an allowlisted publication candidate without publishing or touching HA."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
DOMAIN = "dynamic_energy_dashboard"


def publication_files(repository, root=ROOT):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository) or ".." in repository:
        raise ValueError("Use a GitHub owner/repository identifier")
    root = Path(root).resolve()
    paths = [
        *sorted((root / "custom_components" / DOMAIN).glob("*.py")),
        root / "custom_components" / DOMAIN / "manifest.json",
        root / "custom_components" / DOMAIN / "strings.json",
        *sorted((root / "custom_components" / DOMAIN / "translations").glob("*.json")),
        root / "custom_components" / DOMAIN / "brand" / "icon.png",
        *sorted((root / "frontend" / "src" / "data").glob("*.ts")),
        *sorted((root / "frontend" / "src").glob("*.ts")),
        root / "frontend" / "build.mjs", root / "frontend" / "dist" / "dynamic-energy-dashboard.js",
        root / "frontend" / "package.json", root / "frontend" / "pnpm-lock.yaml", root / "frontend" / "tsconfig.json",
        root / "hacs.json", root / "requirements-test.txt", root / "pyproject.toml", root / ".gitignore",
        root / "tests" / "model" / "energy.test.mjs", root / "tests" / "model" / "pipeline.test.mjs",
        root / "tests" / "model" / "dashboard.test.mjs", root / "tests" / "model" / "view.test.mjs",
        root / "tests" / "model" / "series.test.mjs",
        root / "tests" / "model" / "vehicles.test.mjs",
        root / "tests" / "model" / "bundle.test.mjs",
        root / "tests" / "companion" / "test_metadata.py", root / "tests" / "ha" / "test_integration.py",
        root / "tests" / "ha" / "test_vehicles.py",
        root / "tests" / "release" / "test_package.py",
        root / "scripts" / "build_release.py", root / ".github" / "workflows" / "validate.yml",
    ]
    files = {}
    for path in paths:
        if not path.resolve().is_relative_to(root):
            raise ValueError("Publication input escapes project directory")
        files[path.relative_to(root).as_posix()] = path.read_bytes()
    documentation = root / "docs" / "energy-dashboard" / "README.md"
    license_file = root / "docs" / "energy-dashboard" / "LICENSE.proposed"
    files["README.md"] = (documentation if documentation.exists() else root / "README.md").read_bytes()
    files["LICENSE"] = (license_file if license_file.exists() else root / "LICENSE").read_bytes()
    manifest_key = f"custom_components/{DOMAIN}/manifest.json"
    manifest = json.loads(files[manifest_key])
    manifest.update(documentation=f"https://github.com/{repository}#readme",
                    issue_tracker=f"https://github.com/{repository}/issues",
                    codeowners=["@" + repository.split("/")[0]])
    files[manifest_key] = (json.dumps(manifest, indent=2) + "\n").encode()
    return files


def build(repository, output, root=ROOT):
    files = publication_files(repository, root)
    output = Path(output)
    output.mkdir(parents=True, exist_ok=False)
    source_dir = output / "repository"
    source_dir.mkdir()
    for name, content in files.items():
        destination = source_dir / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(content)
    archives = {"publication-candidate.zip": files,
                "integration-candidate.zip": {k: v for k, v in files.items() if k.startswith("custom_components/")}}
    for filename, contents in archives.items():
        with ZipFile(output / filename, "w", ZIP_DEFLATED) as archive:
            for name, content in sorted(contents.items()):
                archive.writestr(name, content)
    manifest = {"repository_proposal": repository, "published": False, "installed": False,
                "files": {name: hashlib.sha256(content).hexdigest() for name, content in sorted(files.items())},
                "archives": {name: hashlib.sha256((output / name).read_bytes()).hexdigest() for name in archives}}
    (output / "package-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True, help="Proposed destination; does not create or publish it")
    parser.add_argument("--output", required=True, type=Path, help="New output directory; existing files are never replaced")
    arguments = parser.parse_args()
    result = build(arguments.repository, arguments.output)
    print(json.dumps({"files": len(result["files"]), "published": False, "output": str(arguments.output)}))

