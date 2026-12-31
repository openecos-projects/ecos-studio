import importlib.util
from pathlib import Path
import unittest
from unittest.mock import call, patch, sentinel


SPEC = importlib.util.spec_from_file_location(
    "ecc_toolchain", Path(__file__).parents[1] / "resolve-ecc-toolchain.py"
)
toolchain = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(toolchain)
SHA = "a" * 40
DESIGNS_SHA = "b" * 40
RELEASE = "v0.5.0-nightly.20260929"
KEPLER_SHA = "c" * 40
ARCHIVE = "kepler-formal-0.5.0-nightly.20260929-linux-x86_64.tar.gz"
SHA256 = "d" * 64
ASSET = {"id": 42, "name": ARCHIVE, "digest": f"sha256:{SHA256}", "size": 123}
KEPLER_CALLS = [
    call(f"repos/openecos-projects/kepler-formal/commits/{RELEASE}"),
    call(f"repos/openecos-projects/kepler-formal/releases/tags/{RELEASE}"),
]
LOGS = f"""2026-11-09T09:28:16.2032090Z e2e_designs_git_commit={DESIGNS_SHA}
2026-11-09T09:28:16.2037712Z kepler_formal_release={RELEASE}
2026-11-09T09:28:16.2037713Z kepler_formal_git_commit={KEPLER_SHA}
2026-11-09T09:28:16.2037714Z kepler_formal_archive={ARCHIVE}
2026-11-09T09:28:16.2037715Z kepler_formal_sha256={SHA256}
2026-11-09T09:28:16.2041014Z oss_cad_suite_version=2026-10-14
"""
VERSIONS_JOB = {"name": "List dependency versions", "id": 7,
                "status": "completed", "conclusion": "success"}
PUBLISHER_RUN = {"head_sha": SHA, "event": "push", "head_branch": "main",
                 "status": "completed"}
BUNDLE_JOB = dict(VERSIONS_JOB, name="Build PyInstaller Bundle", id=12)
PUBLISHERS = [
    dict(VERSIONS_JOB, name="Check Version Consistency", id=11),
    VERSIONS_JOB,
    BUNDLE_JOB,
    dict(VERSIONS_JOB, name="Fetch PDK", id=13),
    dict(VERSIONS_JOB, name="Fetch PlaceOpt", id=14),
]
SKIPPED_MATRIX = {"name": "E2E (${{ matrix.design }})", "id": 9,
                  "status": "completed", "conclusion": "skipped"}


def artifacts(*names):
    return {"artifacts": [
        {"id": index + 1, "name": name, "expired": False, "size_in_bytes": 10,
         "digest": f"sha256:{index + 1:064x}"}
        for index, name in enumerate(names)
    ]}


def metadata_responses():
    return [
        artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
        {"sha": KEPLER_SHA}, {"assets": [ASSET]},
    ]


def lock_responses():
    return [
        {"head_sha": SHA},
        {"jobs": [{"id": 9, "name": "E2E (gcd)", "conclusion": "success"}]},
        *metadata_responses(),
    ]


class ToolchainTests(unittest.TestCase):
    def test_packaged_design_job_name(self):
        self.assertTrue(toolchain.is_packaged_design_job("E2E (gcd)"))
        for name in ("E2E Packaged Flow (gcd)", "E2E", "E2E helper (gcd)", "Build E2E (gcd)"):
            with self.subTest(name=name):
                self.assertFalse(toolchain.is_packaged_design_job(name))

    def test_version_manifest(self):
        self.assertEqual(toolchain.parse_toolchain(LOGS), {
            "oss_cad_suite_version": "2026-10-14",
            "kepler_release": RELEASE,
            "kepler_sha": KEPLER_SHA,
            "kepler_archive": ARCHIVE,
            "kepler_sha256": SHA256,
            "designs_sha": DESIGNS_SHA,
        })

    def test_missing_or_ambiguous_provenance(self):
        for logs in (LOGS.replace("e2e_designs_git_commit=", "missing="),
                     LOGS.replace(DESIGNS_SHA, "missing"),
                     LOGS.replace("kepler_formal_sha256=", "missing="),
                     LOGS.replace("oss_cad_suite_version=2026-10-14", "oss_cad_suite_version=latest"),
                     LOGS + "kepler_formal_release=v1.0.0\n",
                     LOGS + "kepler_formal_archive=other.tar.gz\n",
                     LOGS + "kepler_formal_sha256=\n"):
            with self.subTest(logs=logs), self.assertRaises(ValueError):
                toolchain.parse_toolchain(logs)

    @patch.object(toolchain, "api")
    def test_invalid_kepler_values_in_logs_and_lock(self, api):
        invalid = {
            "kepler_release": ("latest", "v1/other", "v1..2", "v1?ref", "v1 2"),
            "kepler_sha": ("a" * 39, "A" * 40, "g" * 40),
            "kepler_archive": ("../tool.tar.gz", "dir/tool.tar.gz", "tool..v1.tar.gz",
                               "tool.zip", "*.tar.gz"),
            "kepler_sha256": ("a" * 63, "A" * 64, "g" * 64),
        }
        for field, values in invalid.items():
            for value in values:
                manifest = self.locked_manifest()
                with self.subTest(field=field, value=value):
                    with self.assertRaises(ValueError):
                        toolchain.parse_toolchain(LOGS.replace(manifest[field], value))
                    manifest[field] = value
                    with self.assertRaises(ValueError):
                        toolchain.verify_lock(manifest, 1, SHA)
        api.assert_not_called()

    def test_release_asset_validation(self):
        payload = {"assets": [dict(ASSET, name="other.tar.gz"), dict(ASSET, downloads=7)]}
        self.assertEqual(toolchain.release_asset_record(payload, ARCHIVE, SHA256), ASSET)
        for assets in ([], [ASSET, ASSET], [dict(ASSET, name="other.tar.gz")],
                       [dict(ASSET, size=0)], [dict(ASSET, id=None)],
                       [{k: v for k, v in ASSET.items() if k != "digest"}],
                       [dict(ASSET, digest="")], [dict(ASSET, digest="sha256:" + "e" * 64)]):
            with self.subTest(assets=assets), self.assertRaises(ValueError):
                toolchain.release_asset_record({"assets": assets}, ARCHIVE, SHA256)

    def test_artifact_validation(self):
        payload = artifacts("pdk")
        self.assertEqual(toolchain.artifact_records(payload, ("pdk",))["pdk"]["id"], 1)
        for invalid in ({"artifacts": []}, {"artifacts": payload["artifacts"] * 2}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                toolchain.artifact_records(invalid, ("pdk",))

    @patch.object(toolchain, "api")
    def test_invalid_artifact_fields_rejected_by_resolver_and_verifier(self, api):
        invalid = {
            "digest": (None, "", 1, SHA256, "sha256:" + "a" * 63, "sha256:" + "A" * 64,
                       "sha256:" + "g" * 64, "sha256:" + SHA256 + "0"),
            "id": (None, True, "1", 1.0, 0, -1),
            "size_in_bytes": (None, True, "10", 10.0, 0, -1),
            "expired": (None, True, 0, "false"),
        }
        manifest = dict(self.locked_manifest(), ecc_job_id=BUNDLE_JOB["id"])
        run_jobs = [PUBLISHER_RUN, {"jobs": PUBLISHERS}]
        for field, values in invalid.items():
            for value in (*values, sentinel.missing):
                with self.subTest(field=field, value=value):
                    payload = artifacts(*toolchain.ECC_ARTIFACTS)
                    artifact = payload["artifacts"][0]
                    if value is sentinel.missing:
                        del artifact[field]
                    else:
                        artifact[field] = value
                    with self.assertRaisesRegex(ValueError, field):
                        toolchain.artifact_records(payload, toolchain.ECC_ARTIFACTS)
                    api.side_effect = [*run_jobs, LOGS, payload]
                    with self.assertRaisesRegex(ValueError, field):
                        toolchain.resolve(1, SHA, 0)
                    api.side_effect = [*run_jobs, payload]
                    with self.assertRaisesRegex(ValueError, field):
                        toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain, "api")
    def test_wrong_ecc_pin(self, api):
        api.return_value = {"head_sha": "wrong"}
        with self.assertRaisesRegex(ValueError, "pinned ECC"):
            toolchain.resolve(1, SHA, 0)
        self.assertEqual(api.call_count, 1)

    @patch.object(toolchain, "api")
    def test_no_successful_design(self, api):
        api.side_effect = [{"head_sha": SHA, "status": "completed"}, {"jobs": [
            {"name": "E2E (gcd)", "status": "completed", "conclusion": "failure"}
        ]}]
        with self.assertRaisesRegex(ValueError, "no successful"):
            toolchain.resolve(1, SHA, 0)

    @patch.object(toolchain, "api")
    def test_pending_design_timeout(self, api):
        api.side_effect = [{"head_sha": SHA}, {"jobs": [
            {"name": "E2E (gcd)", "status": "in_progress", "conclusion": None}
        ]}]
        with self.assertRaisesRegex(ValueError, "Timed out"):
            toolchain.resolve(1, SHA, 0)

    @patch.object(toolchain.time, "sleep")
    @patch.object(toolchain, "api")
    def test_waits_for_design_matrix_to_start(self, api, sleep):
        api.side_effect = [
            {"head_sha": SHA, "status": "in_progress"}, {"jobs": []},
            {"head_sha": SHA, "status": "in_progress"},
            {"jobs": [{"name": "E2E (gcd)", "id": 9,
                       "status": "completed", "conclusion": "success"}, VERSIONS_JOB]},
            LOGS, artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
            {"sha": KEPLER_SHA}, {"assets": [ASSET]},
        ]
        self.assertEqual(toolchain.resolve(1, SHA, 60)["ecc_job_id"], 9)
        sleep.assert_called_once()

    @patch.object(toolchain, "api")
    def test_completed_run_without_design_jobs_is_rejected(self, api):
        api.side_effect = [
            {"head_sha": SHA, "status": "completed"}, {"jobs": []},
        ]
        with self.assertRaisesRegex(ValueError, "no successful"):
            toolchain.resolve(1, SHA, 60)

    @patch.object(toolchain, "api")
    def test_exact_run_artifacts_and_kepler_are_recorded(self, api):
        api.side_effect = [
            {"head_sha": SHA},
            {"jobs": [{"name": "E2E (gcd)", "id": 9,
                       "status": "completed", "conclusion": "success"}, VERSIONS_JOB]},
            LOGS,
            artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
            {"sha": KEPLER_SHA}, {"assets": [ASSET]},
        ]
        self.assertEqual(toolchain.resolve(1, SHA, 0), self.locked_manifest())
        self.assertEqual(api.call_args_list[-2:], KEPLER_CALLS)

    @patch.object(toolchain.time, "sleep")
    @patch.object(toolchain, "api")
    def test_waits_for_success_without_requiring_all_designs_to_pass(self, api, sleep):
        pending = {"name": "E2E (gcd)", "id": 9,
                   "status": "in_progress", "conclusion": None}
        api.side_effect = [
            {"head_sha": SHA, "status": "in_progress"}, {"jobs": [pending]},
            {"head_sha": SHA, "status": "in_progress"},
            {"jobs": [dict(pending, status="completed", conclusion="success"),
                      dict(pending, name="E2E (other)", conclusion="failure"),
                      VERSIONS_JOB]},
            LOGS, artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
            {"sha": KEPLER_SHA}, {"assets": [ASSET]},
        ]
        self.assertEqual(toolchain.resolve(1, SHA, 60)["ecc_job_id"], 9)
        sleep.assert_called_once()

    @patch.object(toolchain, "api")
    def test_mismatched_kepler_release_commit_is_rejected(self, api):
        api.side_effect = [
            {"head_sha": SHA},
            {"jobs": [{"name": "E2E (gcd)", "id": 9,
                       "status": "completed", "conclusion": "success"}, VERSIONS_JOB]},
            LOGS, artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
            {"sha": "e" * 40},
        ]
        with self.assertRaisesRegex(ValueError, "Kepler commit"):
            toolchain.resolve(1, SHA, 0)

    def locked_manifest(self):
        return {
            "ecc_sha": SHA, "ecc_run_id": "1", "ecc_job_id": 9,
            "oss_cad_suite_version": "2026-10-14", "designs_sha": DESIGNS_SHA,
            "kepler_release": RELEASE, "kepler_sha": KEPLER_SHA,
            "kepler_archive": ARCHIVE, "kepler_sha256": SHA256,
            "artifacts": toolchain.artifact_records(
                artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
                ("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt")),
            "kepler_asset": ASSET.copy(),
        }

    @patch.object(toolchain, "api")
    def test_ci_verifies_lock_without_downloading_logs(self, api):
        manifest = self.locked_manifest()
        api.side_effect = lock_responses()
        self.assertEqual(toolchain.verify_lock(manifest, 1, SHA), manifest)
        self.assertEqual(api.call_args_list[-2:], KEPLER_CALLS)
        self.assertTrue(all(not call.args[0].endswith("/logs") for call in api.call_args_list))

    @patch.object(toolchain, "api")
    def test_main_push_provenance_prefers_successful_design(self, api):
        design = dict(SKIPPED_MATRIX, name="E2E (gcd)", conclusion="success")
        for designs, expected in (([SKIPPED_MATRIX], BUNDLE_JOB), ([], BUNDLE_JOB),
                                  ([design], design)):
            with self.subTest(designs=designs):
                run_jobs = [PUBLISHER_RUN, {"jobs": PUBLISHERS + designs}]
                api.side_effect = [*run_jobs, LOGS, *metadata_responses()]
                manifest = toolchain.resolve(1, SHA, 0)
                self.assertEqual(manifest, dict(self.locked_manifest(), ecc_job_id=expected["id"]))
                api.side_effect = run_jobs + metadata_responses()
                self.assertEqual(toolchain.verify_lock(manifest, 1, SHA), manifest)
                self.assertEqual(api.call_args_list[-2:], KEPLER_CALLS)

    @patch.object(toolchain, "api")
    def test_successful_design_on_second_page(self, api):
        design = dict(SKIPPED_MATRIX, name="E2E (gcd)", conclusion="success")
        responses = [PUBLISHER_RUN, {"jobs": PUBLISHERS, "total_count": len(PUBLISHERS) + 1},
                     {"jobs": [design]}]
        path = "repos/openecos-projects/ecc/actions/runs/1/jobs?per_page=100"
        api.side_effect = [*responses, LOGS, *metadata_responses()]
        manifest = toolchain.resolve(1, SHA, 0)
        self.assertEqual(manifest, self.locked_manifest())
        self.assertEqual(api.call_args_list[1:3], [call(path), call(path + "&page=2")])
        api.reset_mock()
        api.side_effect = responses + metadata_responses()
        self.assertEqual(toolchain.verify_lock(manifest, 1, SHA), manifest)
        self.assertEqual(api.call_args_list[1:3], [call(path), call(path + "&page=2")])

    @patch.object(toolchain, "api")
    def test_invalid_job_counts_and_incomplete_pages(self, api):
        for count in (True, "1", 1.0, 0, -1):
            with self.subTest(count=count):
                api.return_value = {"jobs": [BUNDLE_JOB], "total_count": count}
                with self.assertRaisesRegex(ValueError, "Invalid ECC jobs total_count"):
                    toolchain.fetch_run_jobs(1)
        for pages in ([{"jobs": [BUNDLE_JOB] * 100}],
                      [{"jobs": [BUNDLE_JOB], "total_count": 2}, {"jobs": []}],
                      [{"jobs": [BUNDLE_JOB], "total_count": 2}, {"jobs": PUBLISHERS}]):
            with self.subTest(pages=pages):
                api.side_effect = pages
                with self.assertRaisesRegex(ValueError, "Incomplete ECC jobs pagination"):
                    toolchain.fetch_run_jobs(1)

    def test_second_page_can_disqualify_publishers(self):
        for job in (dict(SKIPPED_MATRIX, name="E2E (gcd)", conclusion="failure"),
                    dict(BUNDLE_JOB, id=99)):
            with self.subTest(job=job):
                self.assert_publisher_rejected(PUBLISHER_RUN, PUBLISHERS, [job])

    def assert_publisher_rejected(self, run, jobs, second_page=None):
        responses = [run, {"jobs": jobs}]
        if second_page is not None:
            responses[1]["total_count"] = len(jobs) + len(second_page)
            responses.append({"jobs": second_page})
        with patch.object(toolchain, "api", side_effect=responses):
            with self.assertRaisesRegex(ValueError, "no successful packaged design job"):
                toolchain.resolve(1, SHA, 0)
        manifest = dict(self.locked_manifest(), ecc_job_id=BUNDLE_JOB["id"])
        with patch.object(toolchain, "api", side_effect=responses):
            with self.assertRaisesRegex(ValueError, "Locked ECC design validation job"):
                toolchain.verify_lock(manifest, 1, SHA)

    def test_publisher_requires_main_push(self):
        for run in (dict(PUBLISHER_RUN, event="schedule"),
                    dict(PUBLISHER_RUN, event="workflow_dispatch"),
                    dict(PUBLISHER_RUN, head_branch="release/v0.2.0")):
            with self.subTest(run=run):
                self.assert_publisher_rejected(run, PUBLISHERS + [SKIPPED_MATRIX])

    def test_publisher_cannot_override_unsuccessful_design(self):
        for conclusion in ("failure", "cancelled", "timed_out"):
            with self.subTest(conclusion=conclusion):
                design = dict(SKIPPED_MATRIX, name="E2E (gcd)", id=10, conclusion=conclusion)
                self.assert_publisher_rejected(PUBLISHER_RUN, PUBLISHERS + [SKIPPED_MATRIX, design])

    def test_publisher_requires_all_jobs_and_unique_bundle(self):
        for job in PUBLISHERS:
            others = [other for other in PUBLISHERS if other != job] + [SKIPPED_MATRIX]
            for replacement in ([], [dict(job, conclusion="failure")]):
                with self.subTest(job=job["name"], replacement=replacement):
                    self.assert_publisher_rejected(PUBLISHER_RUN, others + replacement)
        self.assert_publisher_rejected(PUBLISHER_RUN, PUBLISHERS + [dict(BUNDLE_JOB, id=99)])

    @patch.object(toolchain, "api")
    def test_publisher_lock_must_identify_bundle_job(self, api):
        api.side_effect = [PUBLISHER_RUN, {"jobs": PUBLISHERS + [SKIPPED_MATRIX]}]
        manifest = dict(self.locked_manifest(), ecc_job_id=VERSIONS_JOB["id"])
        with self.assertRaisesRegex(ValueError, "Locked ECC design validation job"):
            toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain.time, "sleep")
    @patch.object(toolchain, "api")
    def test_publisher_waits_for_run_completion(self, api, sleep):
        pending = dict(PUBLISHER_RUN, status="in_progress")
        jobs = {"jobs": PUBLISHERS + [SKIPPED_MATRIX]}
        api.side_effect = [pending, jobs, PUBLISHER_RUN, jobs, LOGS, *metadata_responses()]
        manifest = toolchain.resolve(1, SHA, 60)
        sleep.assert_called_once()
        self.assertEqual(manifest["ecc_job_id"], BUNDLE_JOB["id"])
        api.side_effect = [pending, jobs]
        with self.assertRaisesRegex(ValueError, "Locked ECC design validation job"):
            toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain, "api")
    def test_pending_design_blocks_publisher(self, api):
        pending = dict(SKIPPED_MATRIX, name="E2E (gcd)", status="in_progress", conclusion=None)
        responses = [PUBLISHER_RUN, {"jobs": PUBLISHERS + [pending]}]
        api.side_effect = responses
        with self.assertRaisesRegex(ValueError, "Timed out"):
            toolchain.resolve(1, SHA, 0)
        api.side_effect = responses
        manifest = dict(self.locked_manifest(), ecc_job_id=BUNDLE_JOB["id"])
        with self.assertRaisesRegex(ValueError, "Locked ECC design validation job"):
            toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain, "api")
    def test_publisher_lock_still_checks_artifacts_and_kepler(self, api):
        for field, error in (("artifacts", "artifact metadata"), ("kepler_asset", "asset metadata")):
            with self.subTest(field=field):
                manifest = dict(self.locked_manifest(), ecc_job_id=BUNDLE_JOB["id"])
                manifest[field] = {}
                api.side_effect = [PUBLISHER_RUN, {"jobs": PUBLISHERS}, *metadata_responses()]
                with self.assertRaisesRegex(ValueError, error):
                    toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain, "api")
    def test_outdated_lock_is_rejected_before_network_access(self, api):
        for run_id, sha in ((2, SHA), (1, "d" * 40)):
            with self.subTest(run_id=run_id, sha=sha), self.assertRaisesRegex(ValueError, "Update"):
                toolchain.verify_lock(self.locked_manifest(), run_id, sha)
        old_lock = self.locked_manifest()
        del old_lock["kepler_release"]
        with self.assertRaisesRegex(ValueError, "kepler_release"):
            toolchain.verify_lock(old_lock, 1, SHA)
        api.assert_not_called()

    @patch.object(toolchain, "api")
    def test_changed_kepler_lock_is_rejected(self, api):
        for field, value, error in (("kepler_sha", "e" * 40, "Kepler commit"),
                                    ("kepler_sha256", "e" * 64, "digest")):
            manifest = self.locked_manifest()
            manifest[field] = value
            api.side_effect = lock_responses()
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, error):
                toolchain.verify_lock(manifest, 1, SHA)
        for field, value in (("id", 999), ("name", "other.tar.gz"),
                             ("digest", "sha256:replaced"), ("size", 456)):
            manifest = self.locked_manifest()
            manifest["kepler_asset"][field] = value
            api.side_effect = lock_responses()
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "asset metadata"):
                toolchain.verify_lock(manifest, 1, SHA)

    @patch.object(toolchain, "api")
    def test_replaced_artifacts_are_rejected(self, api):
        for key, value in (("id", 999), ("digest", "sha256:replaced")):
            manifest = self.locked_manifest()
            manifest["artifacts"]["icsprout55-pdk"][key] = value
            api.side_effect = [
                {"head_sha": SHA},
                {"jobs": [{"id": 9, "name": "E2E (gcd)", "conclusion": "success"}]},
                artifacts("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt"),
            ]
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "artifact metadata"):
                toolchain.verify_lock(manifest, 1, SHA)


if __name__ == "__main__":
    unittest.main()
