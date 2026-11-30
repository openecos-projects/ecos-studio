use super::*;
use crate::replay::plan::Clip;
use chipgeom_format::replay::Frame;
use serde_json::json;

fn schedule(phases: &[(&str, Kind, f64)]) -> (Vec<Frame>, Vec<Clip>) {
    phases
        .iter()
        .enumerate()
        .map(|(i, &(phase, kind, seconds))| {
            let frame = serde_json::from_value(json!({
                "sequence": i, "elapsed_ns": i, "phase": phase, "subflow": "run",
                "state_domain": "algorithm_state", "path": "frame.json", "checkpoint": false
            }))
            .unwrap();
            (
                frame,
                Clip {
                    frame: i,
                    start: 0.0,
                    end: seconds,
                    kind,
                },
            )
        })
        .unzip()
}

fn check_budget(clips: &[Clip], budget: f64) {
    assert!((clips.iter().map(|c| c.end).sum::<f64>() - budget).abs() < 1e-9);
}

#[test]
fn twelve_placement_samples_leave_room_for_milestones() {
    let mut phases = vec![("initial_working_state", Kind::Reveal, 2.0)];
    // The initial state and the following eleven optimizer samples are
    // twelve global-placement frames.
    phases.extend(std::iter::repeat_n(
        ("pre_optimizer_step", Kind::Motion, 1.5),
        11,
    ));
    phases.extend([
        ("sizing_committed", Kind::Reveal, 2.0),
        ("after_legalization", Kind::Motion, 1.5),
        ("after_detailed_placement", Kind::Motion, 1.5),
        ("committed_database", Kind::Hold, 0.25),
    ]);
    let (frames, mut clips) = schedule(&phases);
    pace_process("placement", &frames, &mut clips);
    check_budget(&clips, 14.5);
    assert!(clips[1..12].iter().all(|c| (0.75..=1.5).contains(&c.end)));
    for (index, floor) in [(0, 1.1), (12, 1.2), (13, 1.4), (14, 1.4), (15, 0.9)] {
        assert!(clips[index].end >= floor);
    }

    // Another recorded move is preserved even when the floors exhaust 14.5 s.
    phases.insert(12, ("pre_optimizer_step", Kind::Motion, 1.5));
    let (frames, mut clips) = schedule(&phases);
    pace_process("placement", &frames, &mut clips);
    check_budget(&clips, 15.0);
}

#[test]
fn routing_pacing_reserves_the_whole_layer_weave_and_each_convergence_pass() {
    let (frames, mut clips) = schedule(&[
        ("patternRoute", Kind::Reveal, 3.0),
        ("track_assignment_complete", Kind::Reveal, 3.0),
        ("detailed_route_iteration", Kind::Reveal, 3.0),
        ("detailed_route_iteration", Kind::Reveal, 2.0),
        ("detailed_route_iteration", Kind::Reveal, 2.0),
        ("detailed_route_iteration", Kind::Reveal, 2.0),
        ("detailed_route_final", Kind::Hold, 0.25),
        ("routing_check_complete", Kind::Hold, 0.5),
        ("committed_database", Kind::Reveal, 2.0),
    ]);
    pace_process("routing", &frames, &mut clips);
    check_budget(&clips, 13.5);
    for (clip, floor) in clips
        .iter()
        .zip([2.0, 1.8, 2.6, 1.3, 1.3, 1.3, 0.9, 0.02, 1.0])
    {
        assert!(clip.end >= floor);
    }
    assert!(clips[2].end <= 3.0);
}
