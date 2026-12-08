"""Pure physical quality scoring for the ECC QoR V4 default preset."""

from __future__ import annotations

import math

TIMING_GUARDBAND_RATIO = 0.05
TIMING_FULL_RATIO = 0.10
TIMING_FAIL_RATIO = 0.20
HOLD_GUARDBAND_NS = 0.05
HOLD_FAIL_NS = 0.20
DRV_PENALTY_CAP = 0.30

INFLATION_PREFERRED = 1.25
INFLATION_PLACE_FAIL = 1.75
INFLATION_ROUTE_FAIL = 1.85
CONG_FRAC_FAIL = 0.02
CONG_VOL_PER_GCELL = 0.03
CONG_VOL_FLOOR = 50.0
EGR_PEAK_KNEE = 2.0
EGR_PEAK_SPAN = 20.0
LA_OVERFLOW_PER_GCELL = 0.02
LA_OVERFLOW_FLOOR = 50.0
VIA_PER_PIN_PREFERRED = 2.5
VIA_PER_PIN_FAIL = 5.0
HIST_EGR_CAP_CLEAN_ROUTE = 0.15
HIST_EGR_SCALE_CLEAN_ROUTE = 0.35
DR_PENALTY_CAP = 0.80

CORE_UTIL_PREFERRED_MIN = 0.45
CORE_UTIL_PAD_LIMITED_MIN = 0.30
CORE_UTIL_PREFERRED_MAX = 0.75
CORE_UTIL_FAIL_MAX = 0.95
AREA_GROWTH_PREFERRED = 1.10
AREA_GROWTH_FAIL = 1.50

POWER_PREFERRED_RATIO = 0.70
POWER_BUDGET_SCORE = 60.0
POWER_FAIL_RATIO = 1.30

SKEW_PREFERRED_RATIO = 0.02
SKEW_FAIL_RATIO = 0.10
PVT_SETUP_SPREAD_PREFERRED = 0.50
PVT_SETUP_SPREAD_FAIL = 0.85
PVT_HOLD_SPREAD_PREFERRED_NS = 0.10
PVT_HOLD_SPREAD_FAIL_NS = 0.35
IR_DROP_PREFERRED = 0.02
IR_DROP_FAIL = 0.10
SI_COUPLING_PREFERRED = 0.45
SI_COUPLING_FAIL = 0.75

BALANCED_PROFILE = {
    "timing": 0.30,
    "interconnect": 0.25,
    "area": 0.15,
    "power": 0.15,
    "robustness": 0.15,
}


def monotone_cost_score(value: float, preferred: float, fail: float) -> float:
    """One-sided monotone lower-is-better calibration (equation 10)."""
    if value <= preferred:
        return 1.0
    if value >= fail:
        return 0.0
    return (fail - value) / (fail - preferred)


def target_interval_score(
    value: float, preferred_min: float, preferred_max: float, fail_max: float
) -> float:
    """Two-sided target-interval calibration (equation 11)."""
    if value < preferred_min:
        return value / preferred_min
    if value <= preferred_max:
        return 1.0
    return max(0.0, (fail_max - value) / (fail_max - preferred_max))


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


def congestion_severity(
    rudy_max: float | None,
    egr_max: float | None,
    egr_total: float | None,
    *,
    overflow_gcell_frac: float | None = None,
    gcell_count: float | None = None,
) -> float:
    terms = []
    if rudy_max is not None:
        terms.append(_clamp01(rudy_max))
    if egr_max is not None:
        terms.append(0.6 * _clamp01((egr_max - EGR_PEAK_KNEE) / EGR_PEAK_SPAN))
    if egr_total is not None:
        scale = (
            max(CONG_VOL_FLOOR, CONG_VOL_PER_GCELL * gcell_count)
            if gcell_count
            else 100.0
        )
        terms.append(_clamp01(egr_total / scale))
    if overflow_gcell_frac is not None:
        terms.append(_clamp01(overflow_gcell_frac / CONG_FRAC_FAIL))
    return max(terms, default=0.0)


def timing_period_ns(
    frequency_max_mhz: float | None,
    corner_setup_ws_ns: float | None,
    corner_frequency_mhz: float | None,
) -> float | None:
    """Tclk from the declared cap, else inverted from one corner's evidence."""
    if frequency_max_mhz is not None and frequency_max_mhz > 0:
        return 1000.0 / frequency_max_mhz
    if (
        corner_setup_ws_ns is None
        or corner_frequency_mhz is None
        or corner_frequency_mhz <= 0
    ):
        return None
    period = 1000.0 / corner_frequency_mhz + corner_setup_ws_ns
    return period if math.isfinite(period) and period > 0 else None


def timing_quality(
    setup_ws_ns: float | None,
    clock_period_ns: float | None,
    *,
    setup_tns_ns: float | None = None,
    hold_ws_ns: float | None = None,
    drv_violation_count: float | None = None,
    net_count: float | None = None,
) -> float | None:
    if setup_ws_ns is None or clock_period_ns is None or clock_period_ns <= 0:
        return None
    ratio = setup_ws_ns / clock_period_ns
    if ratio < 0:
        wns = max(0.0, 1.0 + ratio / TIMING_FAIL_RATIO)
        if setup_tns_ns is None:
            base = 50.0 * wns
        else:
            tns = 1.0 / (1.0 + math.log1p(abs(setup_tns_ns) / clock_period_ns))
            base = 50.0 * (0.7 * wns + 0.3 * tns)
    elif ratio <= TIMING_GUARDBAND_RATIO:
        base = 50.0 + 40.0 * ratio / TIMING_GUARDBAND_RATIO
    else:
        span = TIMING_FULL_RATIO - TIMING_GUARDBAND_RATIO
        base = 90.0 + 10.0 * min(1.0, (ratio - TIMING_GUARDBAND_RATIO) / span)
    if hold_ws_ns is not None:
        if hold_ws_ns < 0:
            hold = 50.0 * max(0.0, 1.0 + hold_ws_ns / HOLD_FAIL_NS)
        else:
            hold = 50.0 + 50.0 * min(1.0, hold_ws_ns / HOLD_GUARDBAND_NS)
        if setup_ws_ns < 0 or hold_ws_ns < 0:
            base = min(base, hold)
        else:
            base = 0.75 * base + 0.25 * hold
    if drv_violation_count is not None and drv_violation_count > 0:
        penalty = 0.04 * math.log1p(drv_violation_count)
        penalty += 0.5 * drv_violation_count / max(100.0, net_count or 100.0)
        base *= 1.0 - min(DRV_PENALTY_CAP, penalty)
    return base


def interconnect_quality(
    inflation_total: float | None,
    severity: float,
    *,
    post_route: bool = False,
    route_la_overflow: float | None = None,
    route_dr_violations: float | None = None,
    route_via_count: float | None = None,
    route_pin_count: float | None = None,
    gcell_count: float | None = None,
) -> float | None:
    if inflation_total is None:
        return None
    limit = INFLATION_ROUTE_FAIL if post_route else INFLATION_PLACE_FAIL
    wl = 100.0 * monotone_cost_score(inflation_total, INFLATION_PREFERRED, limit)
    if not post_route:
        return wl * (1.0 - min(1.0, severity))

    if route_la_overflow is None:
        effective = min(0.25, 0.5 * severity) if route_dr_violations == 0 else severity
    else:
        scale = (
            max(LA_OVERFLOW_FLOOR, LA_OVERFLOW_PER_GCELL * gcell_count)
            if gcell_count
            else 100.0
        )
        historical = 0.5 * severity
        if route_la_overflow == 0 and route_dr_violations in (None, 0):
            historical = min(
                HIST_EGR_CAP_CLEAN_ROUTE, HIST_EGR_SCALE_CLEAN_ROUTE * severity
            )
        effective = max(_clamp01(route_la_overflow / scale), historical)
    weighted = 0.55 * wl + 0.30 * 100.0 * (1.0 - min(1.0, effective))
    weight = 0.55 + 0.30
    if (
        route_via_count is not None
        and route_pin_count is not None
        and route_pin_count > 0
    ):
        via = monotone_cost_score(
            route_via_count / route_pin_count, VIA_PER_PIN_PREFERRED, VIA_PER_PIN_FAIL
        )
        weighted += 0.15 * 100.0 * via
        weight += 0.15
    penalty = 0.0
    if route_dr_violations is not None and route_dr_violations > 0:
        penalty = min(DR_PENALTY_CAP, 0.20 + 0.15 * math.log1p(route_dr_violations))
    return weighted / weight * (1.0 - penalty)


def area_quality(
    core_utilization: float | None,
    *,
    area_growth: float | None = None,
    pad_limited: bool = False,
) -> float | None:
    if core_utilization is None:
        return None
    lower = CORE_UTIL_PAD_LIMITED_MIN if pad_limited else CORE_UTIL_PREFERRED_MIN
    util = 100.0 * target_interval_score(
        core_utilization, lower, CORE_UTIL_PREFERRED_MAX, CORE_UTIL_FAIL_MAX
    )
    if area_growth is None:
        return util
    growth = monotone_cost_score(area_growth, AREA_GROWTH_PREFERRED, AREA_GROWTH_FAIL)
    return 0.60 * util + 0.40 * 100.0 * growth


def power_quality(
    total_power_uw: float | None, budget_uw: float | None
) -> float | None:
    if budget_uw is None or budget_uw <= 0 or total_power_uw is None:
        return None
    ratio = total_power_uw / budget_uw
    if ratio <= 1:
        return POWER_BUDGET_SCORE + (100.0 - POWER_BUDGET_SCORE) * monotone_cost_score(
            ratio, POWER_PREFERRED_RATIO, 1.0
        )
    return POWER_BUDGET_SCORE * monotone_cost_score(ratio, 1.0, POWER_FAIL_RATIO)


def robustness_quality(
    cts_imbalance: float | None,
    pvt_dispersion_ratio: float | None,
    *,
    clock_skew_ratio: float | None = None,
    setup_spread_ratio: float | None = None,
    hold_spread_ns: float | None = None,
    ir_drop_pct: float | None = None,
    em_violations: float | None = None,
    coupling_cap_frac: float | None = None,
) -> float | None:
    terms: list[tuple[float, float]] = []
    if clock_skew_ratio is not None:
        terms.append(
            (
                0.30,
                monotone_cost_score(
                    clock_skew_ratio, SKEW_PREFERRED_RATIO, SKEW_FAIL_RATIO
                ),
            )
        )
    elif cts_imbalance is not None:
        terms.append((0.30, 1.0 - _clamp01(cts_imbalance)))
    spreads = [
        monotone_cost_score(value, preferred, fail)
        for value, preferred, fail in (
            (setup_spread_ratio, PVT_SETUP_SPREAD_PREFERRED, PVT_SETUP_SPREAD_FAIL),
            (hold_spread_ns, PVT_HOLD_SPREAD_PREFERRED_NS, PVT_HOLD_SPREAD_FAIL_NS),
        )
        if value is not None
    ]
    if spreads:
        terms.append((0.30, sum(spreads) / len(spreads)))
    elif pvt_dispersion_ratio is not None:
        terms.append((0.30, 1.0 - min(1.0, pvt_dispersion_ratio)))
    if ir_drop_pct is not None:
        ir = monotone_cost_score(ir_drop_pct, IR_DROP_PREFERRED, IR_DROP_FAIL)
        if em_violations is not None and em_violations > 0:
            ir *= 1.0 - min(0.50, 0.15 * math.log1p(em_violations))
        terms.append((0.25, ir))
    if coupling_cap_frac is not None:
        terms.append(
            (
                0.15,
                monotone_cost_score(
                    coupling_cap_frac, SI_COUPLING_PREFERRED, SI_COUPLING_FAIL
                ),
            )
        )
    if not terms:
        return None
    return 100.0 * sum(w * score for w, score in terms) / sum(w for w, _ in terms)


def scalar_summary(
    dimension_scores: dict[str, float | None], physical_failure: bool
) -> float | None:
    """Blend the balanced projection with the weakest evaluated dimension."""
    if physical_failure:
        return 0.0
    evaluated = {
        dimension: score
        for dimension, score in dimension_scores.items()
        if score is not None
    }
    weight = sum(BALANCED_PROFILE[dimension] for dimension in evaluated)
    if not evaluated or weight <= 0:
        return None
    weighted = sum(BALANCED_PROFILE[d] * s for d, s in evaluated.items()) / weight
    return 0.80 * weighted + 0.20 * min(evaluated.values())
