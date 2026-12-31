import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from textwrap import dedent
import unittest


FORBIDDEN_PAYLOADS = [
    ("binaries/ecc-placeopt", "file"),
    ("binaries/ecc-placeopt", "directory"),
    ("binaries/ecc-placeopt", "symlink"),
    ("binaries/ecc-placeopt.json", "file"),
    ("binaries/ecc-placeopt.tar.gz", "file"),
    ("binaries/ecc-placeopt-v0.1.0-linux-x86_64-cpu.tar.gz", "file"),
    ("binaries/bin/ecc-placeopt", "file"),
    ("binaries/tools/MyPlaceOpt.zip", "file"),
    ("nested/libOpenSTA.so", "symlink"),
]


def add_payload(resources, entry, kind):
    path = resources / entry
    path.parent.mkdir(parents=True, exist_ok=True)
    if kind == "directory":
        path.mkdir()
    elif kind == "symlink":
        path.symlink_to("missing")
    else:
        path.touch()


class EcosupPackagingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.script = root / ".github/scripts/build-binaries.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copy(Path(__file__).parents[1] / self.script.name, self.script)
        self.binary = root / "engine"
        self.target = root / "ecos/gui/apps/desktop-electron/resources/binaries/ecosup"
        self.engine = b'#!/bin/sh\ntest "$*" = "--version"\n'

    def stage(self, **env):
        return subprocess.run(
            ["bash", str(self.script), "--ecosup-only"],
            env={"PATH": os.environ["PATH"], **env}, capture_output=True, text=True
        )

    def test_stages_executable_and_rejects_unusable_override(self):
        def stage():
            return self.stage(ECOSUP_BIN=str(self.binary))

        self.assertNotEqual(stage().returncode, 0)
        self.binary.write_bytes(self.engine)
        self.assertNotEqual(stage().returncode, 0)
        self.binary.chmod(0o755)
        result = stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.target.read_bytes(), self.engine)
        self.assertTrue(os.access(self.target, os.X_OK))
        self.binary.write_text("#!/bin/sh\nexit 1\n")
        self.assertNotEqual(stage().returncode, 0)
        self.assertEqual(self.target.read_bytes(), self.engine)

    def test_download_requires_exact_sha256(self):
        curl = self.binary.with_name("curl")
        curl.write_text('''#!/bin/sh
test "$1 $2" = "--proto =https" || exit 1
while [ "$1" != "-o" ]; do shift; done
cp "$ENGINE" "$2"
''')
        curl.chmod(0o755)
        self.binary.write_bytes(self.engine)
        digest = hashlib.sha256(self.engine).hexdigest()
        env = dict(PATH=f"{curl.parent}:{os.environ['PATH']}", ENGINE=str(self.binary),
                   ECOSUP_DOWNLOAD_URL="https://example.invalid/ecosup")
        for bad in ["", digest + "0", "0" * 64]:
            self.assertNotEqual(self.stage(ECOSUP_SHA256=bad, **env).returncode, 0)
            self.assertFalse(self.target.exists())
        result = self.stage(ECOSUP_SHA256=digest.upper(), **env)
        self.assertEqual(result.returncode, 0, result.stderr)

    def stage_github(self, release="", runs=(), digest=None):
        gh = self.binary.with_name("gh")
        gh.write_text("""#!/bin/bash
set -eu
echo "$*" >> "$ENGINE.calls"
asset=ecosup-linux-x86_64
repo=owner/installer
case "$*" in
  "api repos/$repo --jq .default_branch") echo trunk; exit;;
  "api repos/$repo/actions/workflows/publish-ecosup.yml/runs?branch=trunk&status=success&per_page=20")
    echo "$RUNS"; exit;;
  "release download ecosup-bootstrap --repo $repo --pattern $asset --pattern $asset.sha256 --dir "*)
    if [[ "$RELEASE" != bootstrap ]]; then
      cp "$ENGINE" "${!#}/$asset"
      exit 0
    fi;;
  "release download --repo $repo --pattern $asset --pattern $asset.sha256 --dir "*)
    [[ "$RELEASE" == latest ]] || exit 1;;
  "run download 123 --repo $repo --name $asset --dir "*) ;;
  *) exit 2;;
esac
test ! -e "${!#}/$asset"
cp "$ENGINE" "${!#}/$asset"
echo "$DIGEST  $asset" > "${!#}/$asset.sha256"
""")
        gh.chmod(0o755)
        self.binary.write_bytes(self.engine)
        log = self.binary.with_suffix(".calls")
        log.write_text("")
        result = self.stage(
            PATH=f"{gh.parent}:{os.environ['PATH']}",
            ENGINE=str(self.binary),
            ECOSUP_RELEASE_REPO="owner/installer",
            ECOS_INSTALLER_ROOT=str(gh.parent),
            RELEASE=release,
            RUNS=json.dumps({"workflow_runs": runs}),
            DIGEST=digest or hashlib.sha256(self.engine).hexdigest(),
        )
        return result, log.read_text().splitlines()

    def test_prefers_bootstrap_and_retries_incomplete_release_without_tag(self):
        for release, count in [("bootstrap", 1), ("latest", 2)]:
            with self.subTest(release=release):
                result, calls = self.stage_github(release)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(len(calls), count)
                self.assertTrue(calls[0].startswith("release download ecosup-bootstrap "))
                if count == 2:
                    self.assertTrue(calls[1].startswith("release download --repo "))
                self.assertEqual(self.target.read_bytes(), self.engine)

    def test_selects_first_trusted_publisher_run_or_fails_closed(self):
        push = dict(event="push", conclusion="success", head_branch="trunk", id=123)
        rejected = [
            dict(push, event="pull_request", id=1),
            dict(push, head_branch="feature", id=2),
            dict(push, conclusion="failure", id=3),
        ]
        result, calls = self.stage_github(runs=rejected)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No trusted ecosup artifact", result.stderr)
        self.assertFalse(any(call.startswith("run download") for call in calls))
        self.assertFalse(self.target.exists())
        for event in ["push", "workflow_dispatch"]:
            with self.subTest(event=event):
                runs = [*rejected, dict(push, event=event), dict(push, id=456)]
                result, calls = self.stage_github(runs=runs)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertTrue(calls[-1].startswith("run download 123 "))
                self.assertEqual(self.target.read_bytes(), self.engine)

    def test_checksum_failure_never_falls_through_to_another_source(self):
        run = dict(event="push", conclusion="success", head_branch="trunk", id=123)
        for release in ["bootstrap", "latest", ""]:
            with self.subTest(release=release):
                result, _ = self.stage_github(release, [run], digest="0" * 64)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("SHA-256 mismatch", result.stderr)
                self.assertFalse(self.target.exists())

    def test_source_build_requires_explicit_trust_root_in_ci_and_warns_locally(self):
        root = self.binary.parent
        (root / "ecosup").mkdir()
        (root / "ecosup/Cargo.toml").touch()
        cargo = root / "cargo"
        cargo.write_text("""#!/bin/sh
set -eu
while [ "$1" != "--target-dir" ]; do shift; done
mkdir -p "$2/release"
cp "$ENGINE" "$2/release/ecosup"
""")
        cargo.chmod(0o755)
        self.binary.write_bytes(self.engine)
        env = dict(PATH=f"{root}:{os.environ['PATH']}", ENGINE=str(self.binary),
                   ECOS_INSTALLER_ROOT=str(root))
        for ci in ["true", "1"]:
            result = self.stage(CI=ci, **env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("ECOSUP_TRUST_ROOT_JSON", result.stderr)
            self.assertFalse(self.target.exists())
        local = self.stage(**env)
        self.assertEqual(local.returncode, 0, local.stderr)
        self.assertIn("development bootstrap-root.json", local.stderr)
        trusted = self.stage(CI="1", ECOSUP_TRUST_ROOT_JSON='{"keys":{}}', **env)
        self.assertEqual(trusted.returncode, 0, trusted.stderr)
        self.assertNotIn("bootstrap-root.json", trusted.stderr)

    def test_placeopt_only_is_rejected(self):
        result = subprocess.run(
            ["bash", self.script, "--placeopt-only"], capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage:", result.stderr)


class LinuxReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        workflow = Path(__file__).parents[2] / "workflows/release.yml"
        step = workflow.read_text().split("- name: Verify Linux packages", 1)[1]
        self.script = dedent(step.split("run: |", 1)[1].split("\n      - name:", 1)[0])
        build = self.root / "build"
        (self.root / "release").mkdir()
        build.symlink_to("release")
        nested = build / "subdir"
        nested.mkdir()
        self.app = nested / "ECOS-Studio_0.2.0-alpha.2.AppImage"
        self.app.write_text("""#!/bin/sh
set -eu
[ "$1" != --appimage-version ] || exit 0
[ "$*" = "--appimage-extract" ]
pwd > "$TMPDIR/extracted"
cp -a "$0.resources" squashfs-root
""")
        self.app.chmod(0o755)
        self.deb = nested / "ECOS-Studio_0.2.0-alpha.2.deb"
        self.deb_root = self.root / "deb"
        control = self.deb_root / "DEBIAN/control"
        control.parent.mkdir(parents=True)
        control.parent.chmod(0o755)
        control.write_text("""Package: ecos-studio
Version: 0.2.0
Architecture: all
Maintainer: Test <test@example.invalid>
Description: Studio packaging fixture
""")
        self.app_resources = Path(str(self.app) + ".resources") / "resources"
        self.deb_resources = self.deb_root / "opt/ECOS Studio/resources"
        for resources in (self.app_resources, self.deb_resources):
            for name in ("ecosup", "chip-viewer-native", "ecos-agent/ecos-agent.pyz",
                         "ecos-agent/manifest.json"):
                add_payload(resources, "binaries/" + name, "file")
            (resources / "binaries/ecosup").chmod(0o755)
        self.build_deb()

    def build_deb(self):
        subprocess.run(["dpkg-deb", "--build", self.deb_root, self.deb],
                       check=True, capture_output=True)

    def verify(self, valid=False):
        result = subprocess.run(
            ["bash", "-c", self.script], cwd=self.root, capture_output=True, text=True,
            env=dict(os.environ, TMPDIR=str(self.root)),
        )
        self.assertEqual(result.returncode == 0, valid, result.stderr)
        extracted = self.root / "extracted"
        if extracted.exists():
            self.assertFalse(Path(extracted.read_text().strip()).exists())
        return result.stderr

    def test_both_nested_packages_and_executable_ecosup_required(self):
        self.verify(valid=True)
        for rel in (
            "verified-linux-packages/subdir/ECOS-Studio_0.2.0-alpha.2.AppImage",
            "verified-linux-packages/subdir/ECOS-Studio_0.2.0-alpha.2.deb",
        ):
            self.assertTrue((self.root / rel).is_file())
            self.assertFalse((self.root / rel).is_symlink())
        for package in (self.app, self.deb):
            hidden = package.rename(package.with_suffix(".hidden"))
            self.assertIn("Expected both Linux packages", self.verify())
            hidden.rename(package)
        engine = self.app_resources / "binaries/ecosup"
        engine.chmod(0o644)
        self.verify()
        engine.unlink()
        self.verify()
        engine.touch(mode=0o755)
        deb_engine = self.deb_resources / "binaries/ecosup"
        deb_engine.chmod(0o644)
        self.build_deb()
        self.verify()
        deb_engine.unlink()
        self.build_deb()
        self.verify()

    def test_rejects_forbidden_appimage_files_outside_resources(self):
        root = self.app_resources.parent
        for entry in ("ecc-placeopt", "usr/lib/libOpenSTA.so"):
            with self.subTest(entry=entry):
                add_payload(root, entry, "file")
                self.assertIn(f"ADR-05 (GPLv3): forbidden squashfs-root/{entry}", self.verify())
                (root / entry).unlink()

    def test_rejects_forbidden_payload_in_every_nested_package(self):
        # Valid top-level packages must not mask a second, contaminated package
        # or a symlinked contaminated package.
        shutil.copy(self.deb, self.root / "build/ECOS-Studio_clean.deb")
        clean = self.root / "build/ECOS-Studio_clean.AppImage"
        shutil.copy(self.app, clean)
        shutil.copytree(self.app_resources.parent, str(clean) + ".resources")
        for resources in (self.deb_resources, self.app_resources):
            for entry, kind in FORBIDDEN_PAYLOADS:
                with self.subTest(resources=resources, entry=entry, kind=kind):
                    add_payload(resources, entry, kind)
                    if resources == self.deb_resources:
                        self.build_deb()
                    self.assertIn("ADR-05", self.verify())
                    path = resources / entry
                    if kind == "directory":
                        path.rmdir()
                    else:
                        path.unlink()
            self.build_deb()
        # Verify a symlinked contaminated .deb cannot bypass discovery.
        bad_deb = self.root / "external-bad.deb"
        add_payload(self.deb_resources, "binaries/ecc-placeopt", "file")
        subprocess.run(["dpkg-deb", "--build", self.deb_root, bad_deb],
                       check=True, capture_output=True)
        (self.deb_resources / "binaries/ecc-placeopt").unlink()
        self.build_deb()
        symlink_deb = self.root / "build/subdir/ECOS-Studio_linked.deb"
        symlink_deb.symlink_to(bad_deb)
        self.assertIn("ADR-05", self.verify())
        symlink_deb.unlink()
        self.verify(valid=True)


class ChipViewerPackagingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.script = self.root / ".github/scripts/build-binaries.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copy(Path(__file__).parents[1] / "build-binaries.sh", self.script)
        self.env = dict(
            os.environ,
            LC_ALL="C",
            PATH=f"{self.root}:{os.environ['PATH']}",
        )
        self.viewer = self.root / "prebuilt viewer"
        self.target = self.root / "ecos/gui/apps/desktop-electron/resources/binaries/chip-viewer-native"
        (self.root / "ecos/chip-viewer").mkdir(parents=True)
        (self.root / "ecos/scripts").mkdir()
        (self.root / "ecos/scripts/stage-ecos-agent.sh").write_text("exit 0\n")
        ecosup = self.root / "ecosup"
        ecosup.write_text('#!/bin/sh\ntest "$*" = "--version"\n')
        ecosup.chmod(0o755)
        cargo = self.root / "cargo"
        cargo.write_text("""#!/bin/sh
set -eu
echo "$*" > cargo.log
mkdir -p target/release
echo compiled > target/release/chip-viewer-native
chmod +x target/release/chip-viewer-native
""")
        cargo.chmod(0o755)
        self.cargo_log = self.root / "ecos/chip-viewer/cargo.log"
        self.env.pop("PREBUILT_CHIP_VIEWER_BIN", None)
        self.env["ECOSUP_BIN"] = str(ecosup)

    def stage(self, **overrides):
        return subprocess.run(
            ["bash", self.script], cwd=self.root, env={**self.env, **overrides},
            capture_output=True, text=True, timeout=10,
        )

    def test_packaged_binaries_reject_forbidden_payloads(self):
        # Simulate accidental inclusion by the final staging step.
        agent = self.root / "ecos/scripts/stage-ecos-agent.sh"
        agent.write_text('cp -a "$PAYLOAD/." ecos/gui/apps/desktop-electron/resources/\n')
        for entry, kind in FORBIDDEN_PAYLOADS:
            with self.subTest(entry=entry, kind=kind), tempfile.TemporaryDirectory() as tmp:
                add_payload(Path(tmp), entry, kind)
                result = self.stage(PAYLOAD=tmp)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ADR-05", result.stderr)
                self.assertIn(entry, result.stderr)

    def test_prebuilt_viewer_skips_cargo_and_installs_executable(self):
        self.viewer.write_text("prebuilt")
        self.viewer.chmod(0o700)
        result = self.stage(PREBUILT_CHIP_VIEWER_BIN=self.viewer.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.cargo_log.exists())
        self.assertEqual(self.target.read_bytes(), self.viewer.read_bytes())
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o755)

    def test_reuses_prebuilt_viewer_from_resources_before_cleanup(self):
        payload = b"#!/bin/sh\necho existing-viewer\n"
        self.target.parent.mkdir(parents=True)
        self.target.write_bytes(payload)
        self.target.chmod(0o700)
        tmp = self.root / "tmp"
        tmp.mkdir()
        result = self.stage(PREBUILT_CHIP_VIEWER_BIN=str(self.target), TMPDIR=str(tmp))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.cargo_log.exists())
        self.assertEqual(self.target.read_bytes(), payload)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o755)
        self.assertEqual(list(tmp.iterdir()), [])

    def test_invalid_prebuilt_viewer_never_falls_back_to_cargo(self):
        self.viewer.write_text("not executable")
        for path in ("", "missing", self.root, self.viewer):
            with self.subTest(path=path):
                result = self.stage(PREBUILT_CHIP_VIEWER_BIN=str(path))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("PREBUILT_CHIP_VIEWER_BIN", result.stderr)
                self.assertFalse(self.cargo_log.exists())
                self.assertFalse(self.target.exists())

    def test_unset_override_builds_from_source(self):
        result = self.stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.cargo_log.read_text().strip(), "build --release -p chip-viewer-native")
        self.assertEqual(self.target.read_text(), "compiled\n")
