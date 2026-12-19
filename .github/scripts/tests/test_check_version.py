import json
from pathlib import Path
import runpy
import tempfile
import unittest


check_versions = runpy.run_path(str(Path(__file__).parents[1] / "check-version.py"))[
    "check_mirrored_package_versions"
]


class MirroredVersionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.sync = self.root / ".error-kit-sync.json"
        self.packages = {
            self.root / name / "package.json" for name in ("error-core", "error-ui")
        }
        for package in self.packages:
            package.parent.mkdir()
            package.write_text('{"version":"1.0.0"}')
        self.sync.write_text(
            json.dumps(
                {
                    "errorCoreVersion": "1.0.0",
                    "files": [
                        {"path": "error-core/package.json"},
                        {"path": "error-core/src/index.ts"},
                        {"path": "error-ui/package.json"},
                    ],
                }
            )
        )

    def test_only_mirrored_packages_are_excluded_from_studio_version(self):
        self.assertEqual(check_versions(self.sync, "errorCoreVersion"), self.packages)

    def test_drift_in_either_package_fails_the_gate(self):
        for package in self.packages:
            with self.subTest(package=package):
                package.write_text('{"version":"0.1.0-alpha.9"}')
                with self.assertRaisesRegex(SystemExit, "version mismatch"):
                    check_versions(self.sync, "errorCoreVersion")
                package.write_text('{"version":"1.0.0"}')

    def test_missing_manifest_or_wrong_version_key_fails_the_gate(self):
        with self.assertRaisesRegex(SystemExit, "aiKitVersion"):
            check_versions(self.sync, "aiKitVersion")
        (self.root / "error-ui/package.json").unlink()
        with self.assertRaisesRegex(SystemExit, "missing mirrored package"):
            check_versions(self.sync, "errorCoreVersion")

    def test_ai_kit_uses_its_own_version(self):
        manifest = self.root / "ai-core" / "package.json"
        manifest.parent.mkdir()
        manifest.write_text('{"version":"0.5.0"}')
        sync = self.root / ".ai-kit-sync.json"
        sync.write_text(
            '{"aiKitVersion":"0.5.0","files":[{"path":"ai-core/package.json"}]}'
        )
        self.assertEqual(check_versions(sync, "aiKitVersion"), {manifest})
        manifest.write_text('{"version":"1.0.0"}')
        with self.assertRaisesRegex(SystemExit, "version mismatch"):
            check_versions(sync, "aiKitVersion")

    def test_invalid_paths_cannot_exclude_a_workspace_manifest(self):
        for path in ("../apps/renderer", "/absolute", "file.txt"):
            with self.subTest(path=path):
                self.sync.write_text(
                    json.dumps({"errorCoreVersion": "1.0.0", "files": [{"path": path}]})
                )
                with self.assertRaisesRegex(SystemExit, "invalid package path"):
                    check_versions(self.sync, "errorCoreVersion")
