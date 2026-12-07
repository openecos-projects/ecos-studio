use super::*;
use serde_json::json;

#[test]
fn details_keep_unknown_scores_and_advisory_checks_distinct_from_failure() {
    let qor = json!({"qor_record":{"interconnect":{"value":0,"state":"FAIL"},"power":{"value":null,"state":"UNKNOWN"}},"evidence":{"coverage":2.0},"diagnoses":[{"diagnosis_id":"diag.place.congestion","state":"WATCH","interventions":[{"hypothesis":"Try a lower density","validation_procedure":"Recheck routing"}]}]});
    let checks = json!({"checklist":[{"step":"emir","state":"warning","blocked":false,"title":"Review report","summary":"Execution success is not a signoff verdict.","source":{"path":"home/flow.json"}}]});
    let result = ReportDetails::load(Some(&qor), Some(&checks));
    assert_eq!(result.quality[1].score, Some(0.0));
    assert_eq!(result.quality[3].score, None);
    assert_eq!(result.evidence[2].value, "N/A");
    assert_eq!(result.checks[0].state, "warning");
    assert!(!result.checks[0].blocked);
    assert_eq!(result.checks[0].evidence, ["home/flow.json"]);
    assert!(result.diagnoses[0].actions[0]
        .note
        .contains("Recheck routing"));
}

#[test]
fn recorded_checks_use_canonical_display_states() {
    for (state, blocked, display, is_blocked, needs_review) in [
        ("failed", false, "warning", false, true),
        (" failed ", true, "failed", true, true),
        ("blocked", true, "failed", true, true),
        (" BLOCKED ", false, "failed", true, true),
        ("error", false, "warning", false, true),
        ("attention", false, "warning", false, true),
        ("success", false, "pass", false, false),
        ("pass", true, "failed", true, true),
        (" Ignored ", false, "skipped", false, false),
        ("unavailable", false, "unavailable", false, true),
        ("unknown", false, "unavailable", false, true),
        ("", false, "unavailable", false, true),
    ] {
        let details = ReportDetails::load(
            None,
            Some(&json!({
                "checklist": [{"state": state, "blocked": blocked}]
            })),
        );
        let check = &details.checks[0];
        assert_eq!(
            (
                check.display_state(),
                check.is_blocked(),
                check.needs_review()
            ),
            (display, is_blocked, needs_review),
            "{state:?}, blocked={blocked}"
        );
    }
}
