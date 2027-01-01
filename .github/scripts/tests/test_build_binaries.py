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

    def test_appimage_check_requires_executable_ecosup_and_viewer_libraries(self):
        workflow = Path(__file__).parents[2] / "workflows/release.yml"
        step = workflow.read_text().split("- name: Verify Linux packages", 1)[1]
        script = dedent(step.split("run: |", 1)[1].split("\n      - name:", 1)[0])
        root = self.binary.parent
        smoke = root / "ecos/scripts/chip-viewer-appimage-smoke.sh"
        smoke.parent.mkdir(parents=True)
        shutil.copy(Path(__file__).parents[3] / smoke.relative_to(root), smoke)
        unsquashfs = root / "unsquashfs"
        unsquashfs.write_text("""#!/bin/sh
set -eu
[ "$1 $2 $3" = "-ll -o 123" ]
for file in chip-viewer-native sizer/bin/Sizer sizer/libexec/Sizer \
    sizer/lib/ld-linux-x86-64.so.2 sizer/src/sizer_os.tcl \
    eccdb/libeccdb_core.so.1 eccdb/libxxhash.so.0 eccdb/libzstd.so.1; do
  if [ "$file" = "$MISSING" ]; then file="$file.bak"; fi
  echo "-rwxr-xr-x root/root 42 2026-01-01 01:00 squashfs-root/resources/binaries/$file"
done
""")
        unsquashfs.chmod(0o755)
        build = root / "build"
        build.mkdir()
        app = build / "ECOS-Studio_test.AppImage"
        app.write_text("""#!/bin/sh
set -eu
[ "$1" != --appimage-version ] || exit 0
if [ "$1" = --appimage-offset ]; then echo 123; exit 0; fi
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
        for mode, missing in [
            ("644", ""), ("755", ""), ("755", "eccdb/libeccdb_core.so.1"),
            ("755", "eccdb/libxxhash.so.0"), ("755", "eccdb/libzstd.so.1"),
        ]:
            with self.subTest(mode=mode, missing=missing):
                extracted = root / "extracted"
                extracted.unlink(missing_ok=True)
                result = subprocess.run(
                    ["bash", "-c", script], cwd=root, capture_output=True, text=True,
                    env=dict(
                        PATH=f"{root}:{os.environ['PATH']}", TMPDIR=str(root), MODE=mode,
                        MISSING=missing, CHIP_VIEWER_APPIMAGE_SMOKE_OUT=str(root / "reports"),
                    ),
                )
                self.assertEqual(result.returncode == 0, mode == "755" and not missing, result.stderr)
                if missing:
                    self.assertIn(f"resources/binaries/{missing}", result.stderr)
                self.assertFalse(Path(extracted.read_text().strip()).exists())


class SizerPackagingTests(unittest.TestCase):
    def test_checks_both_portable_startup_interfaces(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = root / ".github/scripts/build-binaries.sh"
            script.parent.mkdir(parents=True)
            shutil.copy(Path(__file__).parents[1] / script.name, script)
            # The probe runs before the separate Node-based tree digest step.
            node = root / "node"
            node.write_text("#!/bin/sh\nexit 0\n")
            node.chmod(0o755)
            runtime = root / "runtime"
            for path in ("bin/Sizer", "libexec/Sizer", "lib/ld-linux-x86-64.so.2", "src/sizer_os.tcl"):
                file = runtime / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch(mode=0o755)
            (runtime / "bin/Sizer").write_text('#!/bin/sh\ntest "$*" = "$EXPECTED"\n')
            for probe in ("-env /dev/null --help", "-env /dev/null -f /dev/null", "broken"):
                with self.subTest(probe=probe):
                    result = subprocess.run(
                        ["bash", str(script), "--sizer-only"],
                        env={
                            "PATH": f"{root}:{os.environ['PATH']}",
                            "CHIPCOMPILER_ECC_SIZER_ROOT": str(runtime),
                            "EXPECTED": probe,
                        },
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(result.returncode == 0, probe != "broken", result.stderr)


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
            CHIPCOMPILER_ECC_SIZER_ROOT="",
            LC_ALL="C",
            PATH=f"{self.root}:{os.environ['PATH']}",
        )
        self.env.pop("ECC_REVISION_TOML", None)
        node = self.root / "node"
        node.write_text("#!/bin/sh\nexit 0\n")
        node.chmod(0o755)

    def make_runtime(self):
        source = self.root / "source"
        for name in ("bin/Sizer", "libexec/Sizer", "lib/ld-linux-x86-64.so.2", "src/sizer_os.tcl"):
            path = source / name
            path.parent.mkdir(parents=True)
            path.write_text('#!/bin/bash\n[[ "$*" == "-env /dev/null --help" ]]\n')
            path.chmod(0o755)
        return source


class SizerRevisionTests(PackagingFixture):
    def setUp(self):
        super().setUp()
        self.revision = self.root / "ecc/.github/revision.toml"
        self.revision.parent.mkdir(parents=True)
        self.gh = self.root / "gh"
        self.gh.write_text(
            '#!/bin/bash\nset -eu\necho "$*" >> gh.log\n'
            "[[ \"$*\" == 'run download 123 --repo example/tools --name portable --dir '* ]]\n"
            'mkdir -p "$9"\ncp -P runtime.tar.gz "$9/"\n'
        )
        self.gh.chmod(0o755)

    def run_sizer(self):
        return subprocess.run(
            ["bash", self.script, "--sizer-only"],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )

    def write_pin(self, **overrides):
        fields = dict(
            repo="example/tools",
            run_id=123,
            artifact="portable",
            archive="runtime.tar.gz",
            sha256="a" * 64,
        )
        fields.update(overrides)
        self.revision.write_text(
            "[sizer]\n" + "".join(f"{key} = {json.dumps(value)}\n" for key, value in fields.items())
        )

    def test_download_uses_revision_and_stages_verified_runtime(self):
        archive = self.root / "runtime.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(self.make_runtime(), arcname="sizer")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.write_pin(sha256=digest)
        result = self.run_sizer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("runtime.tar.gz: OK", result.stdout)
        target = self.root / "ecos/gui/apps/desktop-electron/resources/binaries/sizer"
        self.assertTrue((target / "bin/Sizer").is_file())

    def test_override_rejects_bad_checksum_before_extraction(self):
        self.revision = self.root / "custom revision.toml"
        self.env["ECC_REVISION_TOML"] = str(self.revision)
        self.write_pin()
        with tarfile.open(self.root / "runtime.tar.gz", "w:gz") as tar:
            tar.addfile(tarfile.TarInfo("must-not-extract"))
        result = self.run_sizer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("runtime.tar.gz: FAILED", result.stdout)
        self.assertFalse(list(self.root.rglob("must-not-extract")))

    def assert_pin_error(self, message):
        result = self.run_sizer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertIn("CHIPCOMPILER_ECC_SIZER_ROOT", result.stderr)
        self.assertFalse((self.root / "gh.log").exists())

    def test_missing_revision_or_sizer_table(self):
        self.assert_pin_error(str(self.revision))
        self.revision.write_text("[other]\n")
        self.assert_pin_error("[sizer]")

    def test_invalid_pin_fields(self):
        for key, values in {
            "run_id": (0, -1, "123", True, 1.5),
            "sha256": ("a" * 63, "A" * 64, "g" * 64),
            "repo": ("", "example/foo..bar"),
            "artifact": ("", "a..b"),
            "archive": ("", "../runtime.tar.gz", "*.tar.gz"),
        }.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    self.write_pin(**{key: value})
                    self.assert_pin_error(key)

    def test_download_failure_and_symlink_do_not_fall_back(self):
        self.write_pin()
        self.assertNotEqual(self.run_sizer().returncode, 0)
        (self.root / "runtime.tar.gz").symlink_to(self.revision)
        result = self.run_sizer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not contain runtime.tar.gz", result.stderr)
        self.assertEqual(len((self.root / "gh.log").read_text().splitlines()), 2)

    def test_portable_runtime_needs_no_revision_or_download(self):
        self.env["CHIPCOMPILER_ECC_SIZER_ROOT"] = str(self.make_runtime())
        result = self.run_sizer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / "gh.log").exists())

    def test_no_latest_main_lookup(self):
        script = (Path(__file__).parents[1] / "build-binaries.sh").read_text()
        sizer_section = script.split("prepare_sizer_runtime()", 1)[1].split("stage_sizer_runtime()", 1)[0]
        self.assertNotIn("branch=main", sizer_section)
        self.assertNotIn("/actions/workflows/", sizer_section)


class ChipViewerPackagingTests(PackagingFixture):
    libraries = ("libeccdb_core.so.1", "libxxhash.so.0", "libzstd.so.1")

    def setUp(self):
        super().setUp()
        self.viewer = self.root / "prebuilt viewer"
        self.target = self.root / "ecos/gui/apps/desktop-electron/resources/binaries/chip-viewer-native"
        (self.root / "ecos/chip-viewer").mkdir(parents=True)
        scripts = self.root / "ecos/scripts"
        scripts.mkdir()
        (scripts / "stage-ecos-agent.sh").write_text("exit 0\n")
        (scripts / "chip-viewer-eccdb.sh").write_text("""viewer_root="$PWD/ecos/chip-viewer"
export ECCDB_BUILD_DIR="$PWD/core build"
build_viewer_eccdb() { test -d "$ECCDB_BUILD_DIR"; }
""")
        wrapper = "chip-viewer-native-wrapper.sh"
        shutil.copy(Path(__file__).parents[3] / "ecos/scripts" / wrapper, scripts / wrapper)
        (scripts / "stage-chip-viewer-linux.sh").write_text("""set -eu
test "$2" = "$PWD/core build"
install -m755 "$1" "$3/chip-viewer-native"
for lib in libeccdb_core.so.1 libxxhash.so.0 libzstd.so.1; do
  if [ "$lib" != "${MISSING:-}" ]; then
    install -Dm755 "$2/$lib" "$3/eccdb/$lib"
  fi
done
""")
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
        self.env.pop("CARGO_TARGET_DIR", None)
        self.env.pop("ECCDB_RUST_CARGO_CONFIG", None)
        self.env.pop("PREBUILT_CHIP_VIEWER_BIN", None)
        self.env.update(ECOSUP_BIN=str(ecosup), CHIPCOMPILER_ECC_SIZER_ROOT=str(self.make_runtime()))

    def stage(self, **overrides):
        return subprocess.run(
            ["bash", self.script], cwd=self.root, env={**self.env, **overrides},
            capture_output=True, text=True, timeout=10,
        )

    def make_libraries(self, directory):
        directory.mkdir(parents=True)
        for name in self.libraries:
            library = directory / name
            library.write_text(name)
            # Downloaded artifacts lose executable permissions.
            library.chmod(0o644)

    def assert_libraries_installed(self):
        for name in self.libraries:
            library = self.target.parent / "eccdb" / name
            self.assertEqual(library.read_text(), name)
            self.assertEqual(library.stat().st_mode & 0o777, 0o755)

    def test_prebuilt_viewer_skips_cargo_and_installs_executable(self):
        self.viewer.write_text("prebuilt")
        self.viewer.chmod(0o700)
        self.make_libraries(self.viewer.parent / "eccdb")
        (self.root / "examples").mkdir()
        (self.root / "examples/stage_route").touch()
        result = self.stage(PREBUILT_CHIP_VIEWER_BIN=self.viewer.name)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.cargo_log.exists())
        self.assertEqual(self.target.read_bytes(), self.viewer.read_bytes())
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o755)
        self.assert_libraries_installed()
        self.assertFalse((self.target.parent / "examples").exists())

    def test_reuses_prebuilt_viewer_from_resources_before_cleanup(self):
        payload = b"#!/bin/sh\necho existing-viewer\n"
        self.target.parent.mkdir(parents=True)
        self.target.write_bytes(payload)
        self.target.chmod(0o700)
        self.make_libraries(self.target.parent / "eccdb")
        tmp = self.root / "tmp"
        tmp.mkdir()
        result = self.stage(PREBUILT_CHIP_VIEWER_BIN=str(self.target), TMPDIR=str(tmp))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.cargo_log.exists())
        self.assertEqual(self.target.read_bytes(), payload)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o755)
        self.assert_libraries_installed()
        self.assertEqual(list(tmp.iterdir()), [])

    def test_incomplete_prebuilt_runtime_preserves_existing_resources(self):
        self.viewer.write_text("prebuilt")
        self.viewer.chmod(0o755)
        self.make_libraries(self.viewer.parent / "eccdb")
        self.target.parent.mkdir(parents=True)
        self.target.write_text("existing")
        for name in self.libraries:
            with self.subTest(library=name):
                library = self.viewer.parent / "eccdb" / name
                library.unlink()
                result = self.stage(PREBUILT_CHIP_VIEWER_BIN=str(self.viewer))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(name, result.stderr)
                self.assertFalse(self.cargo_log.exists())
                self.assertEqual(self.target.read_text(), "existing")
                library.write_text(name)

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
        self.make_libraries(self.root / "core build")
        result = self.stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.cargo_log.read_text().strip(),
                         "build --release --locked --package chip-viewer-native --bin chip-viewer-native")
        self.assertEqual(self.target.read_text(), "compiled\n")
        self.assert_libraries_installed()

    def test_incomplete_source_staging_fails_validation(self):
        self.make_libraries(self.root / "core build")
        for name in self.libraries:
            with self.subTest(library=name):
                result = self.stage(MISSING=name)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"resources/binaries/eccdb/{name}", result.stderr)
