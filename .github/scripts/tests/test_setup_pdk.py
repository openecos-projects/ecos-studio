import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest


class SetupPdkTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.pdk = self.root / "pdk/icsprout55-pdk"
        (self.pdk / "sha256").mkdir(parents=True)
        self.marker = self.pdk / "VERSION"
        self.marker.write_text("ics55-v2\n")
        self.manifest = self.pdk / "sha256/release-files.sha256"
        self.manifest.write_text(f"{hashlib.sha256(b'9T').hexdigest()}  view.lib\n")
        self.view = self.pdk / "view.lib"
        self.view.write_bytes(b"9T")
        self.unpacked = self.pdk / "unpacked"
        (self.pdk / "Makefile").write_text(
            "unzip:\n\t@touch unpacked\n\t@printf '9T' > view.lib\n"
        )

    def setup_pdk(self):
        makefile = Path(__file__).resolve().parents[3] / "Makefile"
        return subprocess.run(
            ["make", "-f", str(makefile), "setup-pdk"],
            cwd=self.root,
            capture_output=True,
            text=True,
        )

    def test_reuses_verified_views(self):
        result = self.setup_pdk()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.unpacked.exists())

    def test_restores_missing_or_corrupt_views(self):
        for damage in ("remove", "corrupt"):
            with self.subTest(damage=damage):
                if damage == "remove":
                    self.view.unlink()
                else:
                    self.view.write_bytes(b"corrupt")
                result = self.setup_pdk()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.view.read_bytes(), b"9T")

    def test_invalid_release_metadata_cannot_trigger_download(self):
        self.view.unlink()
        self.marker.write_text("unsupported\n")
        self.assertIn("ics55-v2", self.setup_pdk().stderr)
        self.marker.unlink()
        self.assertNotEqual(self.setup_pdk().returncode, 0)
        self.marker.write_text("ics55-v2\n")
        self.manifest.unlink()
        self.assertIn("checksums", self.setup_pdk().stderr)
        self.assertFalse(self.unpacked.exists())
