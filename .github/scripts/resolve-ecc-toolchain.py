#!/usr/bin/env python3
"""Recover toolchain provenance from a pinned ECC CI run."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time


ECC_REPO = "openecos-projects/ecc"
KEPLER_REPO = "openecos-projects/kepler-formal"
ECC_ARTIFACTS = ("ecc-cli-linux-x86_64", "icsprout55-pdk", "ecc-placeopt")
BUNDLE_PUBLISHER_JOB = "Build PyInstaller Bundle"
REQUIRED_PUBLISHER_JOBS = (
    "Check Version Consistency",
    "List dependency versions",
    BUNDLE_PUBLISHER_JOB,
    "Fetch PDK",
    "Fetch PlaceOpt",
)

# ECC dependency-version log key -> lock/GITHUB_OUTPUT field and format.
TOOLCHAIN_OUTPUTS = {
    "oss_cad_suite_version": ("oss_cad_suite_version", r"\d{4}-\d{2}-\d{2}"),
    "kepler_formal_release": ("kepler_release", r"v[0-9A-Za-z._-]+"),
    "kepler_formal_git_commit": ("kepler_sha", r"[0-9a-f]{40}"),
    "kepler_formal_archive": ("kepler_archive", r"[0-9A-Za-z._-]+\.tar\.gz"),
    "kepler_formal_sha256": ("kepler_sha256", r"[0-9a-f]{64}"),
    "e2e_designs_git_commit": ("designs_sha", r"[0-9a-f]{40}"),
}


def is_packaged_design_job(name):
    return bool(re.fullmatch(r"E2E \(.+\)", name))


def runtime_publisher_job(run, jobs):
    """Only completed pushes to main may establish provenance without E2E."""
    if (run.get("event") != "push" or run.get("head_branch") != "main"
            or run.get("status") != "completed"):
        return None
    publishers = {}
    for job in jobs:
        name = job["name"]
        if is_packaged_design_job(name) and job["conclusion"] != "skipped":
            return None
        if name in REQUIRED_PUBLISHER_JOBS:
            if name in publishers or job["conclusion"] != "success":
                return None
            publishers[name] = job
    if len(publishers) != len(REQUIRED_PUBLISHER_JOBS):
        return None
    return publishers[BUNDLE_PUBLISHER_JOB]


def api(path, *, raw=False):
    cmd = ["gh", "api", "--allow-escape-sequences", path] if raw else ["gh", "api", path]
    result = subprocess.run(
        cmd, check=True, capture_output=True, text=True, timeout=120
    )
    return result.stdout if raw else json.loads(result.stdout)


def fetch_run_jobs(run_id):
    path = f"repos/{ECC_REPO}/actions/runs/{run_id}/jobs?per_page=100"
    page_payload = api(path)
    jobs = list(page_payload["jobs"])
    total_count = page_payload.get("total_count")
    if total_count is None:
        if len(jobs) >= 100:
            raise ValueError("Incomplete ECC jobs pagination")
        return jobs
    if type(total_count) is not int or total_count < len(jobs):
        raise ValueError("Invalid ECC jobs total_count")
    page = 1
    while len(jobs) < total_count:
        page += 1
        next_jobs = api(f"{path}&page={page}")["jobs"]
        if not next_jobs:
            raise ValueError("Incomplete ECC jobs pagination")
        jobs.extend(next_jobs)
    if len(jobs) != total_count:
        raise ValueError("Incomplete ECC jobs pagination")
    return jobs


def unique_match(pattern, logs, label):
    values = set(re.findall(pattern, logs, re.MULTILINE))
    if len(values) != 1:
        raise ValueError(f"Expected one {label} in ECC job logs, found {len(values)}")
    return values.pop()


def validate_value(key, value, pattern):
    if not isinstance(value, str) or ".." in value or not re.fullmatch(pattern, value):
        raise ValueError(f"Invalid {key}")
    return value


def output_value(logs, key):
    _, pattern = TOOLCHAIN_OUTPUTS[key]
    value = unique_match(rf"^(?:\S+Z[ \t]+)?{re.escape(key)}=([^\r\n]*)\r?$", logs, key)
    return validate_value(key, value, pattern)


def parse_toolchain(logs):
    return {
        field: output_value(logs, key)
        for key, (field, _) in TOOLCHAIN_OUTPUTS.items()
    }


def artifact_records(payload, names):
    records = {}
    for name in names:
        matches = [item for item in payload["artifacts"] if item.get("name") == name]
        if len(matches) != 1:
            raise ValueError(f"Expected one artifact named {name}")
        artifact = matches[0]
        if artifact.get("expired") is not False:
            raise ValueError(f"Artifact {name} must have expired=false")
        for key in ("id", "size_in_bytes"):
            if type(artifact.get(key)) is not int or artifact[key] <= 0:
                raise ValueError(f"Invalid ECC artifact {key} for {name}")
        digest = artifact.get("digest")
        if not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise ValueError(f"Invalid ECC artifact digest for {name}")
        records[name] = {
            key: artifact[key] for key in ("id", "name", "digest", "size_in_bytes")
        }
    return records


def release_asset_record(payload, name, expected_sha256):
    matches = [asset for asset in payload.get("assets", []) if asset.get("name") == name]
    if len(matches) != 1:
        raise ValueError(f"Expected one Kepler release asset named {name}")
    asset = matches[0]
    for key in ("id", "size"):
        if type(asset.get(key)) is not int or asset[key] <= 0:
            raise ValueError(f"Invalid Kepler release asset {key} for {name}")
    if asset.get("digest") != f"sha256:{expected_sha256}":
        raise ValueError(f"Kepler release asset digest mismatch for {name}")
    return {key: asset[key] for key in ("id", "name", "digest", "size")}


def verify_kepler_release(release, expected_sha, archive, expected_sha256):
    commit = api(f"repos/{KEPLER_REPO}/commits/{release}")
    if commit["sha"] != expected_sha:
        raise ValueError(f"Kepler release {release} does not match the pinned Kepler commit")
    payload = api(f"repos/{KEPLER_REPO}/releases/tags/{release}")
    return release_asset_record(payload, archive, expected_sha256)


def resolve(run_id, sha, timeout):
    run_path = f"repos/{ECC_REPO}/actions/runs/{run_id}"
    deadline = time.monotonic() + timeout
    while True:
        run = api(run_path)
        if run["head_sha"] != sha:
            raise ValueError("ECC runtime run does not match the pinned ECC commit")
        jobs = fetch_run_jobs(run_id)
        designs = [job for job in jobs if is_packaged_design_job(job["name"])]
        successful = [job for job in designs if job["conclusion"] == "success"]
        if successful:
            job = successful[0]
            break
        if run.get("status") == "completed" and all(
            job["status"] == "completed" for job in designs
        ):
            job = runtime_publisher_job(run, jobs)
            if job is None:
                raise ValueError("ECC run has no successful packaged design job to establish tool provenance")
            break
        if time.monotonic() >= deadline:
            raise ValueError("Timed out waiting for a successful ECC packaged design job")
        print("Waiting for ECC design validation to establish tool provenance", flush=True)
        time.sleep(min(30, max(0, deadline - time.monotonic())))
    version_jobs = [job for job in jobs if job["name"] == "List dependency versions"]
    if len(version_jobs) != 1 or version_jobs[0]["conclusion"] != "success":
        raise ValueError("ECC run has no successful dependency-version job")
    manifest = parse_toolchain(
        api(f"repos/{ECC_REPO}/actions/jobs/{version_jobs[0]['id']}/logs", raw=True)
    )
    manifest.update({"ecc_sha": sha, "ecc_run_id": str(run_id), "ecc_job_id": job["id"]})
    manifest["artifacts"] = artifact_records(
        api(f"repos/{ECC_REPO}/actions/runs/{run_id}/artifacts?per_page=100"),
        ECC_ARTIFACTS,
    )
    manifest["kepler_asset"] = verify_kepler_release(
        manifest["kepler_release"], manifest["kepler_sha"],
        manifest["kepler_archive"], manifest["kepler_sha256"],
    )
    return manifest


def verify_lock(manifest, run_id, sha):
    if manifest["ecc_sha"] != sha or manifest["ecc_run_id"] != str(run_id):
        raise ValueError("Update the ECC toolchain lock for the pinned ECC commit and runtime run")
    for field, pattern in TOOLCHAIN_OUTPUTS.values():
        validate_value(field, manifest.get(field), pattern)
    run = api(f"repos/{ECC_REPO}/actions/runs/{run_id}")
    if run["head_sha"] != sha:
        raise ValueError("ECC runtime run does not match the pinned ECC commit")
    jobs = fetch_run_jobs(run_id)
    if not any(job["id"] == manifest["ecc_job_id"] and job["conclusion"] == "success"
               and is_packaged_design_job(job["name"]) for job in jobs):
        publisher = runtime_publisher_job(run, jobs)
        if publisher is None or publisher["id"] != manifest["ecc_job_id"]:
            raise ValueError("Locked ECC design validation job is no longer successful")
    actual = artifact_records(
        api(f"repos/{ECC_REPO}/actions/runs/{run_id}/artifacts?per_page=100"),
        ECC_ARTIFACTS,
    )
    if actual != manifest["artifacts"]:
        raise ValueError("ECC runtime artifact metadata differs from the validated lock")
    actual_kepler_asset = verify_kepler_release(
        manifest["kepler_release"], manifest["kepler_sha"],
        manifest["kepler_archive"], manifest["kepler_sha256"],
    )
    if actual_kepler_asset != manifest.get("kepler_asset"):
        raise ValueError("Kepler release asset metadata differs from the validated lock")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", type=int)
    parser.add_argument("ecc_sha")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=1800)
    parser.add_argument("--lock", type=Path, default=Path(".github/ecc-ci-toolchain.json"))
    parser.add_argument("--refresh-from-logs", action="store_true",
                        help="Regenerate provenance using a maintainer token with ECC log access")
    args = parser.parse_args()
    if args.refresh_from_logs:
        manifest = resolve(args.run_id, args.ecc_sha, args.timeout)
    else:
        manifest = verify_lock(json.loads(args.lock.read_text()), args.run_id, args.ecc_sha)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(manifest, indent=2) + "\n")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            for field, _ in TOOLCHAIN_OUTPUTS.values():
                output.write(f"{field}={manifest[field]}\n")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
