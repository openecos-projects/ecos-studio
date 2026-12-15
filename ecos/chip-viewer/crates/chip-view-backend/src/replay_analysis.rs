use chipgeom_format::{
    replay::Scene,
    replay_analysis::{Analysis, Item},
};
use std::collections::HashSet;
use std::path::Path;

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    #[repr(u8)]
    enum ReplayAnalysisObjectKind {
        Instance,
        NetShape,
        Pin,
    }

    struct ReplayAnalysisObject {
        kind: ReplayAnalysisObjectKind,
        name: String,
        bounds: [i64; 4],
    }

    struct ReplayAnalysisPoint {
        valid: bool,
        xy: [i64; 2],
    }

    struct ReplayAnalysisBox {
        bounds: [i64; 4],
    }

    struct ReplayReportFocus {
        valid: bool,
        bounds: [i64; 4],
    }

    struct ReplayReportValues {
        valid: bool,
        minimum: f64,
        maximum: f64,
        peak_index: usize,
    }

    struct ReplayAnalysisMatch {
        boxes: Vec<ReplayAnalysisBox>,
        pins: Vec<ReplayAnalysisPoint>,
        missing: usize,
    }

    struct ReplayClockFocusObject {
        kind: ReplayAnalysisObjectKind,
        id: String,
        name: String,
        bounds: [i64; 4],
    }

    struct ReplayClockFocusMatch {
        ids: Vec<String>,
        bounds: [i64; 4],
    }

    struct ReplayAnalysisReference {
        net: usize,
        instance: usize,
        has_net: bool,
        has_instance: bool,
    }

    unsafe extern "C++" {
        include!("replay_analysis.h");
        type ReplayAnalysisIndex;
        type ReplayClockFocusIndex;
        fn build_replay_clock_focus(
            objects: &[ReplayClockFocusObject],
        ) -> UniquePtr<ReplayClockFocusIndex>;
        fn locate(
            self: &ReplayClockFocusIndex,
            instance: &str,
            port: &str,
            nets: &[String],
        ) -> ReplayClockFocusMatch;
        fn validate_replay_analysis_references(
            schema: &str,
            references: &[ReplayAnalysisReference],
            net_count: usize,
            instance_count: usize,
        ) -> Result<()>;
        fn replay_report_belongs_to_step(step: &str, kind: &str) -> bool;
        fn read_replay_display_records(bytes: &[u8], kind: &str) -> Result<Vec<String>>;
        fn read_replay_power_names(bytes: &[u8], count: usize) -> Result<Vec<String>>;
        fn replay_report_focus(boxes: &[ReplayAnalysisBox]) -> ReplayReportFocus;
        fn summarize_replay_values(values: &[f64]) -> ReplayReportValues;
        fn build_replay_analysis_index(
            objects: &[ReplayAnalysisObject],
        ) -> UniquePtr<ReplayAnalysisIndex>;
        fn resolve(
            self: &ReplayAnalysisIndex,
            instances: &[String],
            nets: &[String],
            pins: &[String],
            append_instance_boxes: bool,
        ) -> ReplayAnalysisMatch;
    }
}

pub use ffi::{
    read_replay_display_records, read_replay_power_names, replay_report_belongs_to_step,
};

pub fn report_focus(boxes: impl IntoIterator<Item = [i64; 4]>) -> Option<[i64; 4]> {
    let boxes: Vec<_> = boxes
        .into_iter()
        .map(|bounds| ffi::ReplayAnalysisBox { bounds })
        .collect();
    let focus = ffi::replay_report_focus(&boxes);
    focus.valid.then_some(focus.bounds)
}

pub fn report_values(items: &[Item]) -> Option<((f64, f64), usize)> {
    let values: Vec<_> = items
        .iter()
        .map(|item| item.value.unwrap_or(f64::NAN))
        .collect();
    let summary = ffi::summarize_replay_values(&values);
    summary
        .valid
        .then_some(((summary.minimum, summary.maximum), summary.peak_index))
}

pub use ffi::{build_replay_clock_focus, ReplayAnalysisObjectKind, ReplayClockFocusObject};
pub type ReplayClockFocusIndex = cxx::UniquePtr<ffi::ReplayClockFocusIndex>;
// The index owns its immutable lookup tables and is moved to the UI on publication.
unsafe impl Send for ffi::ReplayClockFocusIndex {}

pub fn read_analysis(path: &Path) -> Result<Analysis, Box<dyn std::error::Error + Send + Sync>> {
    let bytes =
        super::replay_frames::read_replay_frame_bytes(path.as_os_str().as_encoded_bytes(), false)?;
    Ok(serde_json::from_slice(bytes.as_slice())?)
}

pub fn expand_references(data: &mut Analysis) -> Result<(), cxx::Exception> {
    let references: Vec<_> = data
        .views
        .iter()
        .flat_map(|view| &view.items)
        .filter(|item| item.net_ref.is_some() || item.instance_ref.is_some())
        .map(|item| ffi::ReplayAnalysisReference {
            net: item.net_ref.unwrap_or_default(),
            instance: item.instance_ref.unwrap_or_default(),
            has_net: item.net_ref.is_some(),
            has_instance: item.instance_ref.is_some(),
        })
        .collect();
    ffi::validate_replay_analysis_references(
        &data.schema,
        &references,
        data.nets.len(),
        data.instances.len(),
    )?;
    for item in data.views.iter_mut().flat_map(|view| &mut view.items) {
        if let Some(index) = item.net_ref {
            let name = &data.nets[index];
            item.label.clone_from(name);
            item.nets = vec![name.clone()];
        }
        if let Some(index) = item.instance_ref {
            let name = &data.instances[index];
            item.label.clone_from(name);
            item.instances = vec![name.clone()];
        }
    }
    Ok(())
}

pub struct ReplayAnalysisIndex(cxx::UniquePtr<ffi::ReplayAnalysisIndex>);

impl ReplayAnalysisIndex {
    pub fn build(data: &Analysis, scene: &Scene) -> Option<Self> {
        use ffi::ReplayAnalysisObjectKind as Kind;
        let mut instance_names = HashSet::new();
        let mut net_names = HashSet::new();
        let mut pin_names = HashSet::new();
        for view in &data.views {
            if matches!(view.kind.as_str(), "rcx" | "ir") {
                continue;
            }
            for item in &view.items {
                if item.details["stages"].is_array() {
                    continue;
                }
                instance_names.extend(item.instances.iter().map(String::as_str));
                if needs_net_boxes(item) {
                    net_names.extend(item.nets.iter().map(String::as_str));
                }
                for name in &item.pins {
                    pin_names.insert(name.clone());
                    if let Some((parent, pin)) = name.rsplit_once(':') {
                        pin_names.insert(format!("{parent}/{pin}"));
                    }
                }
            }
        }
        if instance_names.is_empty() && net_names.is_empty() && pin_names.is_empty() {
            return None;
        }

        let mut objects = Vec::new();
        let mut add = |kind, name: &str, bounds| {
            objects.push(ffi::ReplayAnalysisObject {
                kind,
                name: name.to_owned(),
                bounds,
            });
        };
        for (id, object) in scene.objects.iter() {
            if object.attributes.get("placed").and_then(|v| v.as_bool()) == Some(false) {
                continue;
            }
            match object.kind.as_str() {
                "instance" | "macro" => {
                    let name = if object.name.is_empty() {
                        id.strip_prefix("inst:").unwrap_or(id)
                    } else {
                        &object.name
                    };
                    if instance_names.contains(name) {
                        add(Kind::Instance, name, object.bbox);
                    }
                    if !pin_names.is_empty() {
                        if let Some(pins) =
                            object.attributes.get("pins").and_then(|v| v.as_object())
                        {
                            for (pin, value) in pins {
                                let qualified = format!("{name}/{pin}");
                                if !pin_names.contains(&qualified) {
                                    continue;
                                }
                                let xy = &value["position"];
                                if let (Some(x), Some(y)) = (xy[0].as_i64(), xy[1].as_i64()) {
                                    add(Kind::Pin, &qualified, [x, y, x, y]);
                                }
                            }
                        }
                    }
                }
                "pin" if pin_names.contains(object.name.as_str()) => {
                    add(Kind::Pin, &object.name, object.bbox);
                }
                "wire" | "via" | "route_patch" | "pdn"
                    if net_names.contains(object.name.as_str()) =>
                {
                    add(Kind::NetShape, &object.name, object.bbox);
                }
                _ => {}
            }
        }
        Some(Self(ffi::build_replay_analysis_index(&objects)))
    }

    pub fn resolve(&self, item: &Item) -> ffi::ReplayAnalysisMatch {
        let nets = if needs_net_boxes(item) {
            &item.nets[..]
        } else {
            &[]
        };
        self.0
            .resolve(&item.instances, nets, &item.pins, item.bboxes.is_empty())
    }
}

fn needs_net_boxes(item: &Item) -> bool {
    item.bboxes.is_empty() && item.positions.is_empty() && item.segments.is_empty()
}
