import math
import re
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr, field_validator


class ECCStepName(StrEnum):
    """Canonical ECC flow step catalog.

    The order matches the flow ECC actually writes to ``home/flow.json``:
    the floorplan phase runs as the three sub-steps ``preFloorplan,
    macroPlacement, postFloorplan`` sharing the ``Floorplan`` configuration,
    followed by ``preplace, place, diff_sizing`` in the placement phase,
    and after ``route`` the tail runs ``filler, lvs, drc, antennaCheck,
    postRouteLec, RCX, sta, powerAnalysis, emir``. Isolated floorplan-geometry candidates still target
    the RPC-level ``Floorplan`` step name.

    The Electron counterpart is `ECC_FLOW_STEPS`
    (ecos/gui/packages/shared/src/contracts/eccFlowSteps.ts) — keep entries and
    order identical; the joint contract lives in `ecos/agent/docs/ecc-agent-rpc.md`.
    """

    SYNTHESIS = "Synthesis"
    LEC = "lec"
    PRE_FLOORPLAN = "preFloorplan"
    MACRO_PLACEMENT = "macroPlacement"
    POST_FLOORPLAN = "postFloorplan"
    PREPLACE = "preplace"
    PLACEMENT = "place"
    DIFF_SIZING = "diff_sizing"
    CTS = "CTS"
    LEGALIZATION = "legalization"
    TIMING_OPT = "Timing optimization"
    ROUTING = "route"
    FILLER = "filler"
    LVS = "lvs"
    DRC = "drc"
    ANTENNA_CHECK = "antennaCheck"
    POST_ROUTE_LEC = "postRouteLec"
    RCX = "RCX"
    STA = "sta"
    POWER_ANALYSIS = "powerAnalysis"
    EMIR = "emir"
    HARDEN = "Harden"


#: The names ECC persists for these stage ids (`ecc/chipcompiler/data/types.py`),
#: pinned by `ecos/agent/docs/ecc-agent-rpc.md`. ECC renamed its persisted step
#: names in `feat(runtime)!: add step workers` (#380); the stage ids above are
#: the spellings ECOS speaks internally, so every call that names a step to
#: ECC and every read of `home/flow.json` goes through the helpers below
#: instead of comparing one spelling.
ECC_PERSISTED_STEP_NAMES: dict[str, str] = {
    ECCStepName.SYNTHESIS.value: "synthesis",
    ECCStepName.LEC.value: "lec",
    ECCStepName.PRE_FLOORPLAN.value: "pre_floorplan",
    ECCStepName.MACRO_PLACEMENT.value: "macro_placement",
    ECCStepName.POST_FLOORPLAN.value: "post_floorplan",
    ECCStepName.PREPLACE.value: "preplace",
    ECCStepName.PLACEMENT.value: "placement",
    ECCStepName.DIFF_SIZING.value: "diff_sizing",
    ECCStepName.CTS.value: "cts",
    ECCStepName.LEGALIZATION.value: "legalization",
    ECCStepName.TIMING_OPT.value: "timing_optimization",
    ECCStepName.ROUTING.value: "routing",
    ECCStepName.FILLER.value: "filler",
    ECCStepName.LVS.value: "lvs",
    ECCStepName.DRC.value: "drc",
    ECCStepName.ANTENNA_CHECK.value: "antenna_check",
    ECCStepName.POST_ROUTE_LEC.value: "post_route_lec",
    ECCStepName.RCX.value: "rcx",
    ECCStepName.STA.value: "sta",
    ECCStepName.POWER_ANALYSIS.value: "power_analysis",
    ECCStepName.EMIR.value: "emir",
    ECCStepName.HARDEN.value: "harden",
    # The shared floorplan configuration key: an RPC candidate target that is
    # not a flow step.
    "Floorplan": "floorplan",
}


def persisted_step_name(stage: str) -> str:
    """The step name ECC persists for an RPC-level stage id.

    Unpinned names (``lec@synthesis``) pass through unchanged: they are
    already ECC names.
    """
    return ECC_PERSISTED_STEP_NAMES.get(stage, stage)


def matches_flow_step_name(name: object, stage: str) -> bool:
    """Whether a ``home/flow.json`` step name is *stage* under either spelling."""
    return isinstance(name, str) and name in (stage, persisted_step_name(stage))


_KNOB_ID = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$")
_UNSAFE_VALUE = re.compile(r"[\x00-\x1f`]|(?:\.\.)|[;&|]|\$\(")
ParameterPatchScalar = StrictBool | StrictInt | StrictFloat | StrictStr
ParameterPatchValue = ParameterPatchScalar | list[ParameterPatchScalar]


class ECCParameterPatchItem(BaseModel):
    """A logical ECC parameter change, never a command or config path."""

    model_config = ConfigDict(extra="forbid")

    knob_id: str
    value: ParameterPatchValue

    @field_validator("knob_id")
    @classmethod
    def validate_knob_id(cls, value: str) -> str:
        if not _KNOB_ID.fullmatch(value):
            raise ValueError("parameter patch knob_id is invalid")
        return value

    @field_validator("value")
    @classmethod
    def validate_value(cls, value: ParameterPatchValue) -> ParameterPatchValue:
        values = value if isinstance(value, list) else [value]
        if len(values) > 64:
            raise ValueError("parameter patch value list is too large")
        for item in values:
            if isinstance(item, float) and not math.isfinite(item):
                raise ValueError("parameter patch float must be finite")
            if isinstance(item, str) and (len(item) > 256 or _UNSAFE_VALUE.search(item)):
                raise ValueError("parameter patch string value is unsafe")
        return value


class ECCParameterPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[ECCParameterPatchItem] = Field(min_length=1, max_length=16)

    @field_validator("items")
    @classmethod
    def require_unique_knobs(cls, value: list[ECCParameterPatchItem]) -> list[ECCParameterPatchItem]:
        if len({item.knob_id for item in value}) != len(value):
            raise ValueError("parameter patch knob_ids must be unique")
        return value
