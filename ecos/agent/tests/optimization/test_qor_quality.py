import math
from pathlib import Path

import pytest

from ecos_agent.optimization.qor_quality import (
    area_quality,
    congestion_severity,
    interconnect_quality,
    monotone_cost_score,
    power_quality,
    robustness_quality,
    scalar_summary,
    target_interval_score,
    timing_period_ns,
    timing_quality,
)


def test_monotone_cost_has_preferred_plateau_and_fail_cliff() -> None:
    assert monotone_cost_score(1.0, 1.25, 1.75) == 1.0
    assert monotone_cost_score(1.5, 1.25, 1.75) == pytest.approx(0.5)
    assert monotone_cost_score(1.75, 1.25, 1.75) == 0.0
    assert monotone_cost_score(1.1, 1.25, 1.75) == 1.0


def test_target_interval_penalizes_both_directions() -> None:
    assert target_interval_score(0.52, 0.45, 0.70, 0.85) == 1.0
    assert target_interval_score(0.225, 0.45, 0.70, 0.85) == pytest.approx(0.5)
    assert target_interval_score(0.775, 0.45, 0.70, 0.85) == pytest.approx(0.5)
    assert target_interval_score(0.90, 0.45, 0.70, 0.85) == 0.0


def test_interconnect_quality_matches_the_reference_fixture() -> None:
    # Section 12.1: I_total = 1.37283 with Scong = 0 scores 75.4.
    assert interconnect_quality(1.37283, 0.0) == pytest.approx(75.434, abs=0.01)
    assert interconnect_quality(1.37283, 1.0) == 0.0
    assert interconnect_quality(None, 0.0) is None


def test_timing_quality_is_continuous_across_zero_slack() -> None:
    assert timing_quality(0.0, 10.0) == 50.0
    assert timing_quality(-0.5, 10.0) == pytest.approx(37.5)
    assert timing_quality(0.25, 10.0) == pytest.approx(70.0)
    assert timing_quality(0.5, 10.0) == 90.0
    assert timing_quality(0.75, 10.0) == 95.0
    assert timing_quality(1.0, 10.0) == 100.0
    # Section 12.1: WS = +16.622 ns over tau_guardband = 1.0 ns saturates.
    assert timing_quality(16.622, 20.0) == 100.0
    assert timing_quality(1.0, None) is None


def test_timing_period_prefers_declared_cap_and_falls_back_to_sta() -> None:
    assert timing_period_ns(100.0, None, None) == pytest.approx(10.0)
    # frequency_mhz = 1000/(Tclk - WS) inverts exactly.
    assert timing_period_ns(None, 2.358, 410.0) == pytest.approx(1000.0 / 410.0 + 2.358)
    assert timing_period_ns(None, None, None) is None


def test_congestion_severity_takes_the_worst_available_operand() -> None:
    assert congestion_severity(None, 4.0, 80.0) == pytest.approx(0.8)
    assert congestion_severity(0.9, 4.0, 80.0) == pytest.approx(0.9)
    assert congestion_severity(None, None, None) == 0.0


def test_area_quality_penalizes_waste_and_congestion_risk() -> None:
    assert area_quality(0.52) == 100.0
    assert area_quality(0.40) == pytest.approx(100.0 * 0.40 / 0.45)
    assert area_quality(0.85) == pytest.approx(50.0)
    assert area_quality(0.95) == 0.0
    assert area_quality(0.30, pad_limited=True, area_growth=1.50) == 60.0
    assert area_quality(None) is None


def test_power_quality_needs_a_declared_budget() -> None:
    assert power_quality(0.0, 100.0) == 100.0
    assert power_quality(70.0, 100.0) == 100.0
    assert power_quality(85.0, 100.0) == pytest.approx(80.0)
    assert power_quality(100.0, 100.0) == 60.0
    assert power_quality(115.0, 100.0) == pytest.approx(30.0)
    assert power_quality(130.0, 100.0) == 0.0
    assert power_quality(50.0, None) is None
    assert power_quality(None, 100.0) is None


def test_robustness_renormalizes_without_cts_depths() -> None:
    # Section 12.1: imbalance 0.0, dPVT 0.1179 -> 94.1.
    assert robustness_quality(0.0, 0.1179) == pytest.approx(94.105)
    assert robustness_quality(None, 0.1179) == pytest.approx(100.0 - 11.79)
    assert robustness_quality(0.5, None) == 50.0
    assert robustness_quality(None, None) is None


def test_scalar_summary_renormalizes_and_vetoes_physical_failure() -> None:
    scores = {
        "timing": 100.0,
        "interconnect": 75.434,
        "area": 100.0,
        "power": None,
        "robustness": 94.105,
    }
    assert scalar_summary(scores, physical_failure=False) == pytest.approx(
        0.80 * 91.734 + 0.20 * 75.434, abs=0.01
    )
    assert scalar_summary(scores, physical_failure=True) == 0.0
    assert (
        scalar_summary({name: None for name in scores}, physical_failure=False) is None
    )


def test_timing_uses_tns_physical_hold_and_drv() -> None:
    negative_setup = 50 * (0.7 * 0.5 + 0.3 / (1 + math.log1p(2)))
    assert timing_quality(-1, 10, setup_tns_ns=-20, hold_ws_ns=0.1) == pytest.approx(
        negative_setup
    )
    for period in (5, 20):
        assert timing_quality(period, period, hold_ws_ns=-0.1) == 25
        assert timing_quality(period, period, hold_ws_ns=0.025) == 93.75
    assert timing_quality(2, 10, drv_violation_count=2, net_count=200) == pytest.approx(
        100 * (1 - 0.04 * math.log1p(2) - 1 / 200)
    )
    assert timing_quality(2, 10, drv_violation_count=1000) == 70


def test_congestion_grid_normalization_and_peak_knee() -> None:
    assert congestion_severity(None, 2, None) == 0
    assert congestion_severity(None, 200, None) == 0.6
    assert congestion_severity(None, None, 75, gcell_count=5000) == 0.5
    assert congestion_severity(None, None, None, overflow_gcell_frac=0.01) == 0.5


@pytest.mark.parametrize(
    ("la", "dr", "severity"),
    [
        (0, None, 0.15),
        (0, 0, 0.15),
        (1, 0, 0.5),
        (100, 0, 1),
        (None, 0, 0.25),
        (None, None, 1),
        (0, 1, 0.5),
    ],
)
def test_routed_interconnect_uses_evidence_and_renormalizes(
    la: float | None, dr: float | None, severity: float
) -> None:
    score = interconnect_quality(
        1.55, 1, post_route=True, route_la_overflow=la, route_dr_violations=dr
    )
    penalty = 0.2 + 0.15 * math.log1p(1) if dr else 0
    assert score == pytest.approx(
        (0.55 * 50 + 30 * (1 - severity)) / 0.85 * (1 - penalty)
    )


def test_routed_interconnect_includes_via_burden() -> None:
    assert interconnect_quality(
        1.25, 0, post_route=True, route_via_count=50, route_pin_count=10
    ) == pytest.approx(85)


def test_robustness_prefers_measured_skew_and_physical_spreads() -> None:
    assert robustness_quality(
        1,
        1,
        clock_skew_ratio=0.02,
        setup_spread_ratio=0.50,
        hold_spread_ns=0.35,
        ir_drop_pct=0.06,
        em_violations=100,
        coupling_cap_frac=0.75,
    ) == pytest.approx(30 + 15 + 0.25 * 50 * 0.5)


def test_terminal_scores_trace_drv_and_optional_rcx_evidence(tmp_path: Path) -> None:
    from ecos_agent.optimization.metrics.extraction import build_qphys_metrics
    from ecos_agent.workspace.flow_layout import StepDirectoryLayout

    layout = StepDirectoryLayout.at(tmp_path)
    sta = {"sta_max_transition_violation_count": 2.0}
    rcx = {"rcx_worst_coupling_capacitance_ff": 6.0}
    rcx_path = "RCX_ecc/analysis/qor_metrics.json"
    metrics = {"sta_ecc/analysis/qor_metrics.json": sta, rcx_path: rcx}
    slack = {"sta_setup_wns": -1.0, "sta_setup_tns": -20.0, "sta_hold_wns": 0.1}
    records = build_qphys_metrics(layout, metrics, slack, (), (), None, 10, None)
    scores = {record.metric_id: record.value for record in records}
    expected_timing = timing_quality(
        -1, 10, setup_tns_ns=-20, hold_ws_ns=0.1, drv_violation_count=2
    )
    assert scores["qor_timing_quality"] == pytest.approx(expected_timing, abs=0.001)
    assert "qor_robustness_quality" not in scores
    rcx["rcx_worst_total_capacitance_ff"] = 10.0
    records = build_qphys_metrics(layout, metrics, slack, (), (), None, 10, None)
    robustness = next(r for r in records if r.metric_id == "qor_robustness_quality")
    assert robustness.value == pytest.approx(50)
    assert rcx_path in robustness.source_refs
