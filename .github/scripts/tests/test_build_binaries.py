import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from textwrap import dedent
import unittest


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

    def test_appimage_check_requires_executable_ecosup_and_cleans_up(self):
        workflow = Path(__file__).parents[2] / "workflows/release.yml"
        step = workflow.read_text().split("- name: Verify Linux packages", 1)[1]
        script = dedent(step.split("run: |", 1)[1].split("\n      - name:", 1)[0])
        root = self.binary.parent
        build = root / "build"
        build.mkdir()
        app = build / "ECOS-Studio_test.AppImage"
        app.write_text("""#!/bin/sh
set -eu
[ "$1" != --appimage-version ] || exit 0
[ "$*" = "--appimage-extract resources/binaries/ecosup" ]
pwd > "$TMPDIR/extracted"
mkdir -p squashfs-root/resources/binaries
touch "squashfs-root/$2"
chmod "$MODE" "squashfs-root/$2"
""")
        app.chmod(0o755)
        (build / "ECOS-Studio_test.deb").write_bytes(b"deb")
        dpkg = root / "dpkg-deb"
        dpkg.write_text("#!/bin/sh\necho ./resources/binaries/ecosup\n")
        dpkg.chmod(0o755)
        for mode in ["644", "755"]:
            with self.subTest(mode=mode):
                result = subprocess.run(
                    ["bash", "-c", script], cwd=root, capture_output=True, text=True,
                    env=dict(PATH=f"{root}:{os.environ['PATH']}", TMPDIR=str(root), MODE=mode),
                )
                self.assertEqual(result.returncode == 0, mode == "755", result.stderr)
                self.assertFalse(Path((root / "extracted").read_text().strip()).exists())


class PlaceOptPackagingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.script = self.root / ".github/scripts/build-binaries.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copy(Path(__file__).parents[1] / self.script.name, self.script)
        self.runtime = self.root / "portable runtime"
        self.binary = self.runtime / "bin/ecc-placeopt"
        self.binary.parent.mkdir(parents=True)
        self.binary.write_text("""#!/bin/bash
set -eu
[[ ! -v LD_LIBRARY_PATH && ! -v LD_PRELOAD ]]
echo "$0 $*" >> "$PROBES"
[[ "$*" == "$EXPECTED" ]] || { echo "probe failed: $*" >&2; exit 1; }
""")
        self.binary.chmod(0o755)
        self.manifest = Path("share/ecc-placeopt/build-manifest.json")
        (self.runtime / self.manifest).parent.mkdir(parents=True)
        (self.runtime / self.manifest).write_text("{}")
        self.target = self.root / "ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt"
        self.probes = self.root / "probes"
        # Electron's buildBinaries.test.ts exercises the real TypeScript digest.
        node = self.root / "node"
        node.write_text("#!/bin/sh\nexit 0\n")
        node.chmod(0o755)
        gh = self.root / "gh"
        gh.write_text("""#!/bin/bash
set -eu
case "$*" in
  "api repos/openecos-projects/ecc-placeopt/actions/workflows/ci.yml/runs?branch=main&status=success"*)
    echo 123 ;;
  "run download 123 --repo openecos-projects/ecc-placeopt --name ecc-placeopt "*)
    cp "$ARCHIVE" "$ARCHIVE.sha256" "${!#}/" ;;
  *) exit 2 ;;
esac
""")
        gh.chmod(0o755)

    def stage(self, expected="--version", **env):
        return subprocess.run(
            ["bash", str(self.script), "--placeopt-only"],
            env={
                "PATH": f"{self.root}:{os.environ['PATH']}",
                "CHIPCOMPILER_ECC_PLACEOPT_ROOT": str(self.runtime),
                "LD_LIBRARY_PATH": "/unrelated", "LD_PRELOAD": "",
                "EXPECTED": expected, "PROBES": str(self.probes), **env,
            },
            capture_output=True, text=True,
        )

    def test_checks_both_portable_startup_interfaces(self):
        for probe in ("--version", "--help"):
            with self.subTest(probe=probe):
                self.probes.write_text("")
                result = self.stage(probe)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = ["--version"] if probe == "--version" else ["--version", "--help"]
                self.assertEqual(self.probes.read_text().splitlines(), [
                    f"{root}/bin/ecc-placeopt {arg}"
                    for root in (self.runtime, self.target) for arg in args
                ])
                self.assertEqual((self.target / self.manifest).read_text(), "{}")
                self.assertTrue(os.access(self.target / "bin/ecc-placeopt", os.X_OK))
                self.assertTrue((self.root / "ecc/dist/ecos-placeopt-runtime" / self.manifest).is_file())

    def test_failed_startup_preserves_previous_seed(self):
        self.target.mkdir(parents=True)
        previous = self.target / "previous-runtime"
        previous.touch()
        result = self.stage("broken")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("probe failed: --help", result.stderr)
        self.assertTrue(previous.exists())

    def test_download_checks_checksum_and_finds_versioned_root(self):
        archive = self.root / "ecc-placeopt-v1-linux-x86_64-cpu.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(self.runtime, arcname="ecc-placeopt-v1-linux-x86_64-cpu")
        (self.runtime / self.manifest).unlink()
        for digest in ("0" * 64, hashlib.sha256(archive.read_bytes()).hexdigest()):
            Path(str(archive) + ".sha256").write_text(f"{digest}  {archive.name}\n")
            result = self.stage(ARCHIVE=str(archive))
            if digest == "0" * 64:
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.probes.exists())
            else:
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertTrue((self.target / self.manifest).is_file())

    def test_download_rejects_escaping_entries_before_startup(self):
        archive = self.root / "ecc-placeopt.tar.gz"
        for name, target in (("../escape", None), ("link", "../escape")):
            with self.subTest(name=name):
                with tarfile.open(archive, "w:gz") as tar:
                    tar.add(self.runtime, arcname=".")
                    entry = tarfile.TarInfo(name)
                    if target:
                        entry.type = tarfile.SYMTYPE
                        entry.linkname = target
                    tar.addfile(entry)
                digest = hashlib.sha256(archive.read_bytes()).hexdigest()
                Path(str(archive) + ".sha256").write_text(f"{digest}  {archive.name}\n")
                result = self.stage(CHIPCOMPILER_ECC_PLACEOPT_ROOT="", ARCHIVE=str(archive))
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(self.probes.exists())


class PackagingFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.script = self.root / ".github/scripts/build-binaries.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copy(Path(__file__).parents[1] / "build-binaries.sh", self.script)
        self.env = dict(
            os.environ,
            CHIPCOMPILER_ECC_PLACEOPT_ROOT="",
            LC_ALL="C",
            PATH=f"{self.root}:{os.environ['PATH']}",
        )
        node = self.root / "node"
        node.write_text("#!/bin/sh\nexit 0\n")
        node.chmod(0o755)

    def make_runtime(self):
        source = self.root / "source"
        binary = source / "bin/ecc-placeopt"
        binary.parent.mkdir(parents=True)
        binary.write_text('#!/bin/bash\n[[ "$*" == "--version" ]]\n')
        binary.chmod(0o755)
        manifest = source / "share/ecc-placeopt/build-manifest.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text("{}")
        return source


class ChipViewerPackagingTests(PackagingFixture):
    def setUp(self):
        super().setUp()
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
        self.env.update(ECOSUP_BIN=str(ecosup), CHIPCOMPILER_ECC_PLACEOPT_ROOT=str(self.make_runtime()))

    def stage(self, **overrides):
        return subprocess.run(
            ["bash", self.script], cwd=self.root, env={**self.env, **overrides},
            capture_output=True, text=True, timeout=10,
        )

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
