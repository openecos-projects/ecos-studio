"""Private entry point for Studio's ECC candidate process."""

import argparse
import json
import multiprocessing
import os
import sys
from pathlib import Path


def main() -> int:
    arguments = sys.argv[1:]
    if arguments == ["--ecc-worker", "agent.step_worker"]:
        from agent.step_worker import main as run_worker

        return run_worker()
    if arguments == ["--ecc-worker", "chipcompiler.engine.step.process"]:
        from chipcompiler.engine.step.process import main as run_worker

        return run_worker()

    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        choices=(
            "version",
            "capabilities",
            "status",
            "operation",
            "rerun",
            "resume",
            "retain",
            "cleanup",
        ),
    )
    parser.add_argument("--project", type=Path)
    parser.add_argument("workspace", nargs="?")
    parser.add_argument("--candidate")
    parser.add_argument("--id")
    parser.add_argument("--cancel", action="store_true")
    parser.add_argument("--prefix")
    parser.add_argument("--manifest-sha256")
    parser.add_argument("--target")
    args = parser.parse_intermixed_args(arguments)

    import chipcompiler

    if args.action == "version":
        print(json.dumps({"eccVersion": chipcompiler.__version__}))
        return 0
    if args.project is None or not args.project.is_absolute() or not args.workspace:
        parser.error("A Workspace ID and absolute Project path are required.")

    from candidate_runtime import operations

    source = (args.project, args.workspace)
    try:
        if args.action == "capabilities":
            operations.run_capabilities(*source)
        elif args.action == "status":
            operations.run_status(*source, args.candidate or "")
        elif args.action == "operation":
            operations.run_operation(*source, args.id or "", cancel=args.cancel)
        elif args.action == "rerun":
            operations.run_rerun(*source, read_request())
        elif args.action == "resume":
            operations.run_resume(*source, read_request())
        elif args.action == "retain":
            operations.run_retain(
                *source,
                candidate_id=args.candidate or "",
                digest=args.manifest_sha256 or "",
                target_id=args.target or "",
            )
        elif args.action == "cleanup":
            operations.run_cleanup(*source, args.prefix or "")
    except (OSError, ValueError, RuntimeError) as exc:
        operations.emit_record(
            "candidate_error",
            code=getattr(exc, "code", "candidate_error"),
            message=str(exc),
        )
        return 1
    return 0


def read_request() -> dict:
    raw = sys.stdin.buffer.read(65_537)
    if len(raw) > 65_536:
        raise ValueError("Candidate request exceeds 64 KiB")
    request = json.loads(raw)
    if not isinstance(request, dict) or "workspace_id" in request:
        raise ValueError("Invalid candidate request")
    return request


if __name__ == "__main__":
    multiprocessing.freeze_support()
    bundle_root = getattr(sys, "_MEIPASS", None)
    if bundle_root:
        os.environ["ECC_PYINSTALLER_ROOT"] = bundle_root
    # The script is also launched directly with the ECC development interpreter.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    raise SystemExit(main())
