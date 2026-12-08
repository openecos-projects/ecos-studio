"""Project validated workspace measurements onto the default V4 quality dimensions."""

from ecos_agent.ecc_contracts import ECCStepName
from ecos_agent.optimization.qor_quality import (
    area_quality,
    congestion_severity,
    interconnect_quality,
    robustness_quality,
    timing_quality,
)
from ecos_agent.workspace.flow_layout import StepDirectoryLayout

RCX_QOR = "RCX_ecc/analysis/qor_metrics.json"
_DRV_METRICS = (
    "sta_max_transition_violation_count",
    "sta_max_capacitance_violation_count",
    "sta_max_fanout_violation_count",
)


def _ratio(numerator: float | None, denominator: float | None) -> float | None:
    if numerator is None or denominator is None or denominator <= 0:
        return None
    return numerator / denominator


def rcx_coupling_fraction(
    metrics_by_path: dict[str, dict[str, float]],
    layout: StepDirectoryLayout | None = None,
) -> float | None:
    rcx_ref = layout.qor_ref(ECCStepName.RCX) if layout is not None else RCX_QOR
    rcx = metrics_by_path.get(rcx_ref, {})
    return _ratio(
        rcx.get("rcx_worst_coupling_capacitance_ff"),
        rcx.get("rcx_worst_total_capacitance_ff"),
    )


def _cts_imbalance(
    feature: dict[str, object] | None,
    layout: StepDirectoryLayout | None = None,
) -> float | None:
    if layout is not None:
        cts = layout.step_facts_block(ECCStepName.CTS, feature)
    else:
        cts = feature.get("CTS") if feature else None
    if not isinstance(cts, dict):
        return None
    high, low = cts.get("clock_path_max_buffer"), cts.get("clock_path_min_buffer")
    if not isinstance(high, (int, float)) or not isinstance(low, (int, float)):
        return None
    if high < 1 or not 0 <= low <= high:
        return None
    return max(0, high - low - 1) / max(4, high)


def dimension_scores(
    metrics_by_path: dict[str, dict[str, float]],
    timing_guardrail: dict[str, float],
    corner_setup_ws_ns: tuple[float, ...],
    corner_hold_ws_ns: tuple[float, ...],
    cts_feature: dict[str, object] | None,
    tclk_ns: float | None,
    coupling_cap_frac: float | None,
    layout: StepDirectoryLayout | None = None,
) -> dict[str, float | None]:
    sta_ref = (
        layout.qor_ref(ECCStepName.STA)
        if layout is not None
        else "sta_ecc/analysis/qor_metrics.json"
    )
    place_ref = (
        layout.qor_ref(ECCStepName.PLACEMENT)
        if layout is not None
        else "place_dreamplace/analysis/qor_metrics.json"
    )
    route_ref = (
        layout.qor_ref(ECCStepName.ROUTING)
        if layout is not None
        else "route_ecc/analysis/qor_metrics.json"
    )
    sta = metrics_by_path.get(sta_ref, {})
    place = metrics_by_path.get(place_ref, {})
    route = metrics_by_path.get(route_ref, {})
    measured_drv = [sta[key] for key in _DRV_METRICS if key in sta]
    drv_count = sum(measured_drv) if measured_drv else None
    rwl = route.get("route_wirelength")
    wirelength = rwl if rwl is not None else place.get("place_grwl")
    gcells = place.get("egr_gcell_count")
    severity = congestion_severity(
        max(
            (
                place[k]
                for k in ("place_rudy_utilization_max", "place_lutrudy_utilization_max")
                if k in place
            ),
            default=None,
        ),
        place.get("place_congestion_egr_overflow_max"),
        place.get("place_congestion_egr_overflow_total"),
        overflow_gcell_frac=_ratio(place.get("egr_overflowed_gcell_count"), gcells),
        gcell_count=gcells,
    )
    setup_spread = None
    if len(corner_setup_ws_ns) >= 2 and tclk_ns is not None and tclk_ns > 0:
        worst = min(corner_setup_ws_ns)
        setup_spread = _ratio(max(corner_setup_ws_ns) - worst, tclk_ns - worst)
    hold_spread = (
        max(corner_hold_ws_ns) - min(corner_hold_ws_ns)
        if len(corner_hold_ws_ns) >= 2
        else None
    )
    return {
        "timing": timing_quality(
            timing_guardrail["sta_setup_wns"],
            tclk_ns,
            setup_tns_ns=timing_guardrail.get("sta_setup_tns"),
            hold_ws_ns=timing_guardrail.get("sta_hold_wns"),
            drv_violation_count=drv_count,
            net_count=route.get("net_count"),
        ),
        "interconnect": interconnect_quality(
            _ratio(wirelength, place.get("place_hpwl")),
            severity,
            post_route=rwl is not None,
            route_la_overflow=route.get("route_la_total_overflow"),
            route_dr_violations=route.get("route_dr_total_violation_count"),
            route_via_count=route.get("route_via_count"),
            route_pin_count=route.get("route_pin_count"),
            gcell_count=gcells,
        ),
        "area": area_quality(place.get("core_utilization")),
        "power": None,  # The terminal observation supplies no project power reference.
        "robustness": robustness_quality(
            _cts_imbalance(cts_feature, layout),
            None,
            setup_spread_ratio=setup_spread,
            hold_spread_ns=hold_spread,
            coupling_cap_frac=coupling_cap_frac,
        ),
    }
