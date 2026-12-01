"""Build the Studio candidate runtime with ECC's native packaging configuration."""

# ruff: noqa: F821

import os
from pathlib import Path

runtime_dir = Path(SPECPATH)
ecc_dir = runtime_dir.parents[2] / "ecc"
ecc_spec = ecc_dir / "ecc.spec"
binary_name = "ecos-candidate-runtime"

ecc_analysis = Analysis
ecc_exe = EXE
ecc_collect = COLLECT


def candidate_analysis(_scripts, *, pathex, **kwargs):
    return ecc_analysis(
        [str(runtime_dir / "main.py")], pathex=[*pathex, str(runtime_dir.parent)], **kwargs
    )


def candidate_exe(*args, **kwargs):
    kwargs["name"] = binary_name
    return ecc_exe(*args, **kwargs)


def candidate_collect(*args, **kwargs):
    kwargs["name"] = binary_name
    return ecc_collect(*args, **kwargs)


os.environ["ECOS_PYINSTALLER_MODE"] = "onedir"
namespace = {
    **globals(),
    "SPECPATH": str(ecc_dir),
    "Analysis": candidate_analysis,
    "EXE": candidate_exe,
    "COLLECT": candidate_collect,
}
exec(compile(ecc_spec.read_bytes(), str(ecc_spec), "exec"), namespace)
