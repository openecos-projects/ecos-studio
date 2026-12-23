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


class CheckVersionTests(unittest.TestCase):
    def test_legacy_response_does_not_pass_with_same_semver(self):
        check = runpy.run_path(".github/scripts/check-version.py")[
            "validate_ecc_protocol"
        ]
        with self.assertRaisesRegex(SystemExit, "cli_protocol_version"):
            check({"ecc": "0.1.0a12", "cli_contract": 1}, "0" * 40, "0.1.0-alpha.12")

    def test_runtime_identity_and_capabilities(self):
        source = Path("ecos/gui/packages/shared/src/constants/eccBundle.ts").read_text()
        version = source.split("EXPECTED_ECC_BUNDLE_VERSION = '")[1].split("'")[0]
        payload = {
            "version": version,
            "commit": json.loads(Path(".github/ecc-ci-toolchain.json").read_text())[
                "ecc_sha"
            ],
            "cli_protocol_version": 2,
            "schema_version": 2,
            "workspace_schema_version": 3,
            "pdk_schema": "ics55-v2",
            "supported_pdk_profiles": [
                "ics55-9t-" + tier for tier in ("lite", "standard", "full", "ccs")
            ],
        }
        check = runpy.run_path(".github/scripts/check-version.py")[
            "validate_ecc_protocol"
        ]
        for override in [
            {},
            {"commit": "0" * 40},
            {"version": "0.0.1"},
            {"cli_protocol_version": 1},
            {"workspace_schema_version": 1},
            {"pdk_schema": "unsupported-pdk"},
            {"commands": []},
            {"supported_pdk_profiles": ["ics55-9t-standard"]},
        ]:
            with self.subTest(override=override):
                if override:
                    with self.assertRaisesRegex(SystemExit, next(iter(override))):
                        check(payload | override, payload["commit"], version)
                else:
                    check(payload, payload["commit"], version)
