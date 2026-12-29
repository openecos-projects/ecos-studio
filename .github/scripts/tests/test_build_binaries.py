import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "build-binaries.sh"


class SizerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.script = self.root / ".github/scripts/build-binaries.sh"
        self.script.parent.mkdir(parents=True)
        shutil.copy(SCRIPT, self.script)
        self.revision = self.root / "ecc/.github/revision.toml"
        self.revision.parent.mkdir(parents=True)
        self.env = dict(os.environ, CHIPCOMPILER_ECC_SIZER_ROOT="", LC_ALL="C",
                        PATH=f"{self.root}:{os.environ['PATH']}")
        self.env.pop("ECC_REVISION_TOML", None)
        self.gh = self.root / "gh"
        self.gh.write_text("""#!/bin/bash
set -eu
echo "$*" >> gh.log
[[ "$*" == 'run download 123 --repo example/tools --name portable --dir '* ]]
mkdir -p "$9"
cp -P runtime.tar.gz "$9/"
""")
        self.gh.chmod(0o755)

    def run_sizer(self):
        return subprocess.run(["bash", self.script, "--sizer-only"], cwd=self.root,
                              env=self.env, capture_output=True, text=True, timeout=10)

    def write_pin(self, **overrides):
        fields = dict(repo="example/tools", run_id=123, artifact="portable",
                      archive="runtime.tar.gz", sha256="a" * 64)
        fields.update(overrides)
        self.revision.write_text("[sizer]\n" + "".join(
            f"{key} = {json.dumps(value)}\n" for key, value in fields.items()
        ))

    def make_runtime(self):
        source = self.root / "source"
        for name in ("bin/Sizer", "libexec/Sizer", "lib/ld-linux-x86-64.so.2", "src/sizer_os.tcl"):
            path = source / name
            path.parent.mkdir(parents=True)
            path.write_text('#!/bin/bash\n[[ "$*" == "-env /dev/null -f /dev/null" ]]\n')
            path.chmod(0o755)
        return source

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
        script = SCRIPT.read_text()
        self.assertNotIn("branch=main", script)
        self.assertNotIn("/actions/workflows/", script)
