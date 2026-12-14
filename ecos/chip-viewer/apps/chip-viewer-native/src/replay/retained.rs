//! Keep the last accepted display alive while its replacement is prepared.
use super::{camera_plan::Preset, data::Recording, layer_focus::Transition, ReplayApp};
use chipgeom_format::replay::Scene;
use std::time::{Duration, Instant};

pub(super) struct RetainedFrame {
    pub sampling: super::large_frame::SamplingSummary,
    pub macro_io: std::sync::Arc<super::macro_io::MacroIoCatalog>,
    pub clock_instances: std::sync::Arc<std::collections::HashSet<String>>,

    step: usize,
    recording: Recording,
    pub complete: bool,
    pub focus: Option<[i64; 4]>,
    pub pan_2d: [f64; 2],
    pub zoom: f32,
    pub phase: String,
    pub caption: String,
    pub camera: Preset,
    pub z_scale: f32,
    pub layers: Transition,
    pub spotlight: bool,
    pub reroute_spotlight: bool,
}

impl ReplayApp {
    pub(super) fn retain_display(&mut self) {
        if self.retained.is_some()
            || !self.error.is_empty()
            || !self.recording.as_ref().is_some_and(|r| {
                r.scene.revision.is_some()
                    && (self.logic.is_some() || self.complete || Self::can_display(r, &r.scene))
            })
        {
            return;
        }
        let camera = self
            .view3d
            .stage_pose
            .unwrap_or_else(|| self.camera_preset());
        let layers = self.layer_transition();
        let spotlight = self.spotlight();
        let reroute_spotlight = self.reroute_spotlight();
        self.motion.set_progress(1.0);
        self.reveal.set_progress(1.0);
        let phase = self.current_phase();
        let caption = self.caption_text();
        self.retained = Some(RetainedFrame {
            sampling: self.sampling,
            macro_io: self.macro_io.clone(),
            clock_instances: self.clock_instances.clone(),
            step: self.step,
            recording: self.recording.take().unwrap(),
            complete: self.complete,
            focus: self.focus,
            pan_2d: self.pan_2d,
            zoom: self.zoom,
            phase,
            caption,
            camera,
            z_scale: self.view3d.z_scale,
            layers,
            spotlight,
            reroute_spotlight,
        });
        self.pending_since = Some(Instant::now());
    }

    pub(super) fn can_display(record: &Recording, scene: &Scene) -> bool {
        record.manifest.geometry_detail.as_deref() == Some("report_only")
            || scene.objects.contains_key("die")
    }

    pub(super) fn is_step_transition_pending(&self) -> bool {
        self.retained.is_some() && self.error.is_empty()
    }

    pub(super) fn retained_display(&self) -> Option<&RetainedFrame> {
        self.retained
            .as_ref()
            .filter(|_| self.is_step_transition_pending())
    }

    pub(super) fn show_result_overlays(&self) -> bool {
        self.complete && self.pending.is_none() && self.retained.is_none()
    }

    pub(super) fn displayed_sampling(&self) -> super::large_frame::SamplingSummary {
        self.retained_display()
            .map_or(self.sampling, |frame| frame.sampling)
    }
    pub(super) fn displayed_complete(&self) -> bool {
        self.retained_display()
            .map_or(self.complete, |frame| frame.complete)
    }

    pub(super) fn displayed_recording(&self) -> Option<&Recording> {
        self.retained_display()
            .map(|frame| &frame.recording)
            .or(self.recording.as_ref())
    }

    pub(super) fn displayed_scene(&self) -> Option<&Scene> {
        self.displayed_recording().map(|recording| &recording.scene)
    }

    pub(super) fn is_report_only_display(&self) -> bool {
        self.displayed_recording()
            .is_some_and(|r| r.manifest.geometry_detail.as_deref() == Some("report_only"))
    }

    pub(super) fn check_display_current(&self) -> anyhow::Result<()> {
        self.check_flow()?;
        if let Some(recording) = &self.recording {
            recording.check_current()?;
        }
        if let Some(frame) = &self.retained {
            frame.recording.check_current()?;
        }
        Ok(())
    }

    pub(super) fn displayed_step(&self) -> usize {
        self.retained_display()
            .map_or(self.step, |frame| frame.step)
    }

    pub(super) fn paint_loading_stage(&self, ui: &egui::Ui, viewport: egui::Rect) {
        if !self.is_step_transition_pending()
            || self.pending.is_none()
            || !self
                .pending_since
                .is_some_and(|since| since.elapsed() >= Duration::from_millis(180))
        {
            return;
        }
        use super::console_style::{border, glass, muted};
        let painter = ui.painter_at(viewport);
        let stage = super::flow_stepper::stage_name(&self.catalog.steps[self.step].name);
        let galley = painter.layout_no_wrap(
            format!("Loading {stage}…"),
            egui::FontId::proportional(11.0),
            muted(),
        );
        let rect = egui::Align2::RIGHT_BOTTOM.anchor_size(
            viewport.right_bottom() - egui::vec2(12.0, 12.0),
            galley.size() + egui::vec2(16.0, 8.0),
        );
        painter.rect(
            rect,
            7.0,
            glass().gamma_multiply(0.90),
            egui::Stroke::new(1.0, border()),
            egui::StrokeKind::Inside,
        );
        painter.galley(rect.min + egui::vec2(8.0, 4.0), galley, muted());
    }
}
