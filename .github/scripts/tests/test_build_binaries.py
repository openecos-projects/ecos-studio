import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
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

    def test_release_or_trusted_ci_artifact_must_match_its_checksum(self):
        gh = self.binary.with_name("gh")
        gh.write_text("""#!/bin/sh
case "$*" in
  "api repos/owner/installer/actions/artifacts"*) echo 123; exit;;
  "api repos/owner/installer/actions/runs/123"*) echo "$RUN"; exit;;
  "api repos/owner/installer "*) echo main; exit;;
  "release download --repo owner/installer "*) [ -z "$RUN" ] || exit 1;;
  "run download 123 --repo owner/installer "*) ;;
  *) exit 2;;
esac
while [ "$1" != "--dir" ]; do shift; done
cp "$ENGINE" "$2/ecosup-linux-x86_64"
echo "$DIGEST  ecosup-linux-x86_64" > "$2/ecosup-linux-x86_64.sha256"
""")
        gh.chmod(0o755)
        self.binary.write_bytes(self.engine)
        env = dict(
            PATH=f"{gh.parent}:{os.environ['PATH']}",
            ENGINE=str(self.binary),
            ECOSUP_RELEASE_REPO="owner/installer",
            ECOS_INSTALLER_ROOT=str(gh.parent),
        )
        digest = hashlib.sha256(self.engine).hexdigest()
        self.assertNotEqual(self.stage(DIGEST="0" * 64, **env).returncode, 0)
        untrusted = self.stage(RUN="pull_request success main", DIGEST=digest, **env)
        self.assertNotEqual(untrusted.returncode, 0)
        for run in ["", "push success main"]:
            result = self.stage(RUN=run, DIGEST=digest, **env)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.target.read_bytes(), self.engine)
