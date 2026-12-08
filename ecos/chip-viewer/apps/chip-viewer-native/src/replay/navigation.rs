//! Timeline controls and exact navigation between recorded flow boundaries.
use super::{layout::ViewMode, ReplayApp};
use egui::{Event, Key};
use std::time::Instant;

const SPEEDS: [f64; 8] = [0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 32.0, 64.0];

#[derive(Clone, Copy)]
pub(super) enum Direction {
    Previous,
    Next,
}

impl ReplayApp {
    pub(super) fn keyboard_shortcuts(&mut self, ctx: &egui::Context) {
        if ctx.wants_keyboard_input() {
            return;
        }
        let shortcuts = ctx.input(|input| {
            input
                .events
                .iter()
                .filter_map(|event| match event {
                    Event::Key {
                        key,
                        pressed: true,
                        repeat,
                        modifiers,
                        ..
                    } if !modifiers.alt
                        && !modifiers.ctrl
                        && !modifiers.command
                        && (!repeat
                            || matches!(
                                key,
                                Key::ArrowLeft
                                    | Key::ArrowRight
                                    | Key::Plus
                                    | Key::Equals
                                    | Key::Minus
                            )) =>
                    {
                        Some((*key, modifiers.shift))
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        });
        for (key, shift) in shortcuts {
            match key {
                Key::ArrowLeft | Key::ArrowRight => {
                    let direction = if key == Key::ArrowLeft {
                        Direction::Previous
                    } else {
                        Direction::Next
                    };
                    if shift {
                        self.navigate_step(direction);
                    } else {
                        self.navigate_subflow(direction);
                    }
                }
                Key::C => self.set_playback_mode(match self.playback_mode {
                    super::PlaybackMode::Cinema => super::PlaybackMode::Inspect,
                    super::PlaybackMode::Inspect => super::PlaybackMode::Cinema,
                }),
                Key::OpenBracket => self.step_frame(-1),
                Key::CloseBracket => self.step_frame(1),
                Key::Space => self.toggle_playback(),
                Key::Home => {
                    self.playing = false;
                    self.select(0, 0.0, false);
                }
                Key::End => {
                    self.playing = false;
                    self.select(self.plans.len() - 1, self.total, true);
                }
                Key::Plus | Key::Equals => {
                    if let Some(speed) = SPEEDS.into_iter().find(|speed| *speed > self.speed) {
                        self.speed = speed;
                    }
                }
                Key::Minus => {
                    if let Some(speed) = SPEEDS.into_iter().rev().find(|speed| *speed < self.speed)
                    {
                        self.speed = speed;
                    }
                }
                Key::F => self.fit_views(),
                Key::Num1 => self.set_view_mode(ViewMode::TwoD),
                Key::Num2 => self.set_view_mode(ViewMode::Split),
                Key::Num3 => self.set_view_mode(ViewMode::ThreeD),
                Key::P if !self.show_harden_signoff() => self.drawer_open = !self.drawer_open,
                Key::L => self.log_expanded = !self.log_expanded,
                Key::R => self.restart_step(),
                Key::Escape => {
                    if self.analysis_open {
                        self.analysis_open = false;
                    } else {
                        self.set_focus(None);
                        self.selected_objects.clear();
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn step_frame(&mut self, direction: isize) {
        let Some(record) = self.recording.as_ref() else {
            return;
        };
        let frames = &record.manifest.frames;
        if frames.is_empty() {
            return;
        }
        let current = self
            .pending
            .map(|p| p.frame)
            .or(record.scene.revision)
            .unwrap_or(0);
        let frame = current
            .saturating_add_signed(direction)
            .min(frames.len() - 1);
        let source = frames[frame].elapsed_ns as f64 / 1e9;
        let position = self.starts[self.step]
            + self.plans[self.step]
                .display_at_frame(frame)
                .unwrap_or_else(|| self.plans[self.step].display_at_source(source));
        self.playing = false;
        self.select_node_frame(self.step, position, Some((source, Some(frame))));
    }

    pub(super) fn toggle_playback(&mut self) {
        let playing = !self.playing || self.position >= self.total;
        if self.position >= self.total {
            self.select(0, 0.0, false);
        }
        self.navigation_node = None;
        self.playing = playing && self.error.is_empty();
        self.tick = Instant::now();
    }

    pub(super) fn restart_step(&mut self) {
        self.select(self.step, self.starts[self.step], false);
        self.playing = self.error.is_empty();
        self.tick = Instant::now();
    }

    pub(super) fn navigate_step(&mut self, direction: Direction) {
        let step = match direction {
            Direction::Previous => self.step.saturating_sub(1),
            Direction::Next => (self.step + 1).min(self.catalog.steps.len() - 1),
        };
        self.jump_to_step(step);
    }

    pub(super) fn navigate_subflow(&mut self, direction: Direction) {
        let starts = &self.starts;
        let plans = &self.plans;
        let nodes: Vec<_> = self
            .catalog
            .steps
            .iter()
            .enumerate()
            .flat_map(|(step, entry)| {
                entry
                    .nodes
                    .iter()
                    .enumerate()
                    .filter(|(_, node)| node.sequence.is_none())
                    .map(move |(index, node)| {
                        let time = starts[step]
                            + plans[step]
                                .subflow_start(&node.label)
                                .unwrap_or_else(|| plans[step].display_at_source(node.seconds));
                        (step, index, time)
                    })
            })
            .collect();
        let current = self
            .navigation_node
            .and_then(|id| nodes.iter().position(|n| (n.0, n.1) == id));
        let target = match (direction, current) {
            (Direction::Previous, Some(i)) => i.checked_sub(1),
            (Direction::Next, Some(i)) => (i + 1 < nodes.len()).then_some(i + 1),
            (Direction::Previous, None) => nodes.iter().rposition(|n| n.2 < self.position - 1e-9),
            (Direction::Next, None) => nodes.iter().position(|n| n.2 > self.position + 1e-9),
        };
        self.playing = false;
        if let Some((step, index, time)) = target.map(|i| nodes[i]) {
            self.select(step, time, false);
            self.navigation_node = Some((step, index));
        }
    }
}
