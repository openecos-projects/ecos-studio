mod docks;
pub(super) mod ipc_bridge;
mod layers;
mod objects;
mod session_actions;
mod step_switcher;
use docks::dock_heading;
pub(crate) use docks::split_panes;
pub(super) use objects::ObjectSolo;
pub(super) use step_switcher::StepCatalog;
mod command_bar;
pub(super) mod edit_transport;
mod gpu_highlights;
pub(super) mod macro_browser;
mod macro_edits;
mod macro_guides;
pub(super) mod macro_history;
pub(super) mod macro_review;
mod match_browser;
mod minimap;
pub(super) use minimap::Minimap;
mod navigation;
mod net_selection;
mod preferences;
mod rulers;
mod screenshot;
mod slice_picking;
mod violation_browser;
mod violation_rules;

pub(super) use layers::{LayerPanel, Solo};
pub(super) use match_browser::{MatchBrowser, Step};
pub(super) use navigation::{Navigation, SidePanels};
pub(super) use net_selection::NetSelection;
pub(super) use rulers::RulerTool;
pub(super) use screenshot::Screenshot;
pub(super) use violation_browser::ViolationBrowsers;

mod direction_cube;
mod picking;
#[cfg(test)]
mod render_tests;
mod wire_edit;

pub(super) use wire_edit::WireTools;

use super::*;

mod instance_geometry;

impl LoadedViewer {
    #[expect(
        clippy::too_many_arguments,
        reason = "Keep the existing viewer construction API shared by startup and reload"
    )]
    pub(super) fn new(
        color_theme: chip_display::ColorTheme,
        db: impl Into<PreparedViewer>,
        edit_enabled: bool,
        initial_session_dirty: bool,
        edit_command_dir: Option<PathBuf>,
        edit_result_dir: Option<PathBuf>,
        macro_staging_path: Option<PathBuf>,
        mut analysis_paths: analysis_loader::AnalysisPaths,
        target_format: wgpu::TextureFormat,
        render_mode: crate::RenderMode,
    ) -> Self {
        let PreparedViewer {
            special_paths,
            step_catalog,
            step_view,
            db,
            stats,
            grid_bounds,
            snapshot_signature,
            layer_catalog,
        } = db.into();
        let coordinate_unit = effective_coordinate_unit(
            CoordinateUnit::Micron,
            db.snapshot().manifest().dbu_per_micron,
        );
        let gpu_tile_worker = GpuTileWorker::new(Arc::clone(&db), Arc::clone(&special_paths));
        let all_visible = env_flag_requested(std::env::var(PERF_ALL_VISIBLE_ENV).ok().as_deref());
        let initial_zoom = std::env::var(PERF_INITIAL_ZOOM_ENV)
            .ok()
            .and_then(|value| value.parse::<f32>().ok())
            .filter(|zoom| zoom.is_finite() && *zoom > 0.0)
            .unwrap_or(1.0)
            .clamp(0.05, 50_000.0);
        let mut layers =
            layer_ui_states_from_summaries(layer_catalog, &BTreeMap::new(), color_theme);
        let mut object_visibility = ObjectVisibility::default();
        let mut clock_tree = crate::clock_tree::ClockTreePanel::new(std::sync::Arc::clone(&db));
        let cts = clock_tree.is_some()
            && (step_view.as_ref().is_some_and(|s| s.show_clock_tree)
                || analysis_paths
                    .step
                    .as_deref()
                    .is_some_and(step_view::is_cts));
        if let Some(tree) = clock_tree.as_mut().filter(|_| cts) {
            tree.open_graph();
        }
        if let Some(step_view) = step_view {
            object_visibility = step_view.objects;
            for layer in &mut layers {
                layer.visible = step_view.physical_layers.contains(&layer.layer_id);
            }
        } else if !edit_enabled || all_visible {
            set_layer_visibility(&mut layers, true);
            object_visibility.set_all_visible(true);
        } else {
            for category in [
                DrawingCategory::NetSignal,
                DrawingCategory::NetClock,
                DrawingCategory::NetOther,
                DrawingCategory::PdnPower,
                DrawingCategory::PdnGround,
            ] {
                object_visibility.set_category_visible(category, false);
            }
        }
        let (analysis_loader, analysis_load_error) = analysis_paths.start_for(&db);
        let analysis_tab = if clock_tree.is_some() {
            AnalysisTab::ClockTree
        } else {
            AnalysisTab::Map
        };
        let macro_staging = macro_staging_path.as_deref().and_then(|path| {
            MacroStagingState::load(path, &db).or_else(|| {
                log::warn!(
                    "macro staging manifest could not be loaded: {}",
                    path.display()
                );
                None
            })
        });
        let manifest_macro_mode = macro_staging.is_some();
        let launch_macro_staging =
            macro_staging_path.map(|staging| (db.snapshot().manifest().path.clone(), staging));
        let macro_staging = macro_staging.or_else(|| {
            if edit_enabled {
                MacroStagingState::snapshot_inventory(&db)
            } else {
                None
            }
        });
        let gpu_canvas = match render_mode {
            crate::RenderMode::Gpu => Some(crate::canvas_gpu::GpuCanvasState::new_with_wgpu(
                true,
                target_format,
            )),
            crate::RenderMode::Software | crate::RenderMode::EguiOnly => {
                log::info!(
                    "CPU/egui safe mode active, completely bypassing GPU canvas state creation"
                );
                None
            }
        };
        let drawing_category_counts = Arc::new(OnceLock::new());
        let unrouted_net_guides = Arc::new(OnceLock::new());
        let index_db = Arc::clone(&db);
        thread::spawn(move || index_db.prewarm_render_indexes());
        start_drawing_category_data(
            Arc::clone(&db),
            Arc::clone(&special_paths),
            Arc::clone(&drawing_category_counts),
            Arc::clone(&unrouted_net_guides),
        );
        let config = preferences::directory();
        let navigation = Navigation::load(config.as_deref(), &db);
        Self {
            step_catalog,
            keep_camera_on_step_switch: true,
            switching_analysis: false,
            special_paths,
            clock_drivers: db_clock_drivers(&db),
            snapshot_epoch: 1,
            explicit_timing_feature: None,
            color_theme,
            start_time: Instant::now(),
            db,
            stats,
            grid_bounds,
            drawing_category_counts,
            unrouted_net_guides,
            layers,
            hide_empty_layers: false,
            edit_enabled,
            edit_domain: if edit_enabled {
                crate::EditDomain::Macro
            } else {
                crate::EditDomain::None
            },
            readonly_while_running: false,
            wires: Default::default(),
            wire_tools: Default::default(),
            wire_diagnostics: Vec::new(),
            edit_command_dir,
            edit_result_dir,
            manifest_macro_mode,
            launch_macro_staging,
            macro_staging,
            macro_history: Default::default(),
            macro_review: Default::default(),
            pending_macro_history: None,
            macro_toolbox_preferences:
                crate::macro_toolbar::MacroToolboxPreferences::load_persisted(),
            query_input_mode: QueryInputMode::Search,
            focus_query_input: false,
            search_text: String::new(),
            search_mode: SearchMode::All,
            search_highlighted: BTreeSet::new(),
            search_worker: search_worker::SearchWorker::new(),
            search_truncated: false,
            focus_search_results: false,
            shape_id_text: String::new(),
            last_query_status: None,
            highlighted: BTreeSet::new(),
            clock_tree_overlay: clock_tree::ClockTreeOverlay::default(),
            selected: None,
            pick_pixel: None,
            pending_focus: None,
            macro_interaction: None,
            draft: None,
            macro_browser: Default::default(),
            edit_transport: Default::default(),
            pending_edit: None,
            pending_session_action: None,
            pending_reload: None,
            session_action_progress: None,
            last_edit_result: None,
            session_dirty: initial_session_dirty,
            close_confirmation_visible: false,
            close_after_session_action: false,
            resume_flow_after_session_action: false,
            pending_resume_flow: false,
            close_after_resume_flow: false,
            close_without_session_action: false,
            snapshot_signature,
            next_snapshot_refresh_check: Instant::now() + SNAPSHOT_REFRESH_CHECK_INTERVAL,
            render_cache: RenderPlanCache::default(),
            cpu_scene_cache: cpu_scene::CpuSceneCache::default(),
            pattern_textures: OnceLock::new(),
            glow_rendering: false,
            glow_renderer: None,
            previous_native_cpu_ms: 0.0,
            previous_ui_update_ms: 0.0,
            view_tile_cache: ViewTilePlaneCache::default(),
            view_tiles_latch: gpu_overview::ViewTileOverviewLatch::default(),
            next_command_counter: 1,
            step_report: None,
            map_grid: true,
            map_filter: String::new(),
            drc_overlay: None,
            selected_drc: None,
            antenna_overlay: None,
            selected_antenna: None,
            lvs_analysis: None,
            selected_lvs_group: None,
            show_all_lvs: false,
            timing: None,
            timing_loading: None,
            clock_tree,
            map_catalog: None,
            map_catalog_error: None,
            analysis_tab,
            expanded_map_categories: BTreeSet::new(),
            selected_map_item: None,
            previous_map_item: None,
            active_heatmap: None,
            heatmap_composition: Default::default(),
            analysis_loader,
            analysis_paths,
            map_loading: None,
            map_requests: None,
            analysis_load_error,
            analysis_tab_user_selected: cts,
            map_item_error: None,
            selected_map_bbox: None,
            focus_animation: None,
            zoom: initial_zoom,
            pan: egui::Vec2::ZERO,
            pan_drag: PanDragState::default(),
            wheel_camera: wheel_camera::WheelCamera::default(),
            ruler_tool: RulerTool::default(),
            navigation,
            minimap: Minimap::default(),
            screenshot: Screenshot::default(),
            layer_panel: LayerPanel::load(config.as_deref()),
            match_browser: MatchBrowser::default(),
            violations: ViolationBrowsers::default(),
            net_selection: NetSelection::default(),
            object_visibility,
            object_solo: None,
            visibility_2d: None,
            coordinate_unit,
            show_debug_hud: false,
            view_mode: ViewMode::TwoD,
            camera_ctrl_3d: crate::nav3d::CameraController3d::default().with_underneath_orbit(),
            show_3d_grid: true,
            shading_style_3d: crate::canvas_gpu3d::ShadingStyle::Normal,
            lighting_preset_3d: chip_display::LightingPreset::Studio,
            slice_3d: Default::default(),
            layer_stack: LayerStack::default(),
            view3d_fitted: false,
            view3d_bootstrapped: false,
            left_dock_tab: cts.then_some(LeftDockTab::Clock),
            reveal_left_dock: cts,
            requested_dock_width: None,
            open_diagnostics: false,
            layers_collapsed: false,
            objects_collapsed: false,
            cursor_readout: String::new(),
            wire_scene_revision: 0,
            geometry_epoch: 1,
            visibility_rules_cache: VisibilityRulesCache::default(),
            gpu_canvas,
            gpu_tile_instances: std::collections::HashMap::new(),
            gpu_tile_worker,
            gpu_3d_worker: gpu3d_worker::Gpu3dWorker::new(),
            perf_3d: Perf3dState::default(),
            gpu_frame_counter: 0,
            label_collector: ShapeLabelCollector::default(),
            gpu_labels: None,
            status_line_buffer: String::with_capacity(128),
            shortcuts_overlay_visible: false,
        }
    }

    pub(super) fn sidebar(&mut self, ui: &mut egui::Ui) {
        self.right_dock(ui);
    }

    pub(super) fn has_analysis_panel(&self) -> bool {
        self.step_report.is_some()
            || self.drc_overlay.is_some()
            || self.antenna_overlay.is_some()
            || self.lvs_analysis.is_some()
            || self.map_catalog.is_some()
            || self.map_catalog_error.is_some()
            || self
                .analysis_loader
                .as_ref()
                .is_some_and(|l| !l.report_only)
            || self.analysis_load_error.is_some()
    }

    pub(super) fn analysis_sidebar(&mut self, ui: &mut egui::Ui) {
        ui.spacing_mut().interact_size.y = 20.0;
        ui.spacing_mut().item_spacing = egui::vec2(4.0, 3.0);
        if let Some(error) = &self.analysis_load_error {
            ui.colored_label(ecos_warning(), error);
            ui.separator();
        }
        if self.analysis_loader.is_some() {
            ui.horizontal(|ui| {
                ui.spinner();
                ui.label("Loading analysis data");
            });
            ui.separator();
        }
        let has_drc = self.drc_overlay.is_some();
        let has_antenna = self.antenna_overlay.is_some();
        let has_lvs = self.lvs_analysis.is_some();
        let has_maps = self.map_catalog.is_some() || self.map_catalog_error.is_some();
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing = egui::vec2(3.0, 3.0);
            for (tab, name, available, count) in [
                (
                    AnalysisTab::Drc,
                    "DRC",
                    has_drc,
                    self.drc_overlay.as_ref().map(DrcOverlay::total_count),
                ),
                (
                    AnalysisTab::Antenna,
                    "ANTENNA",
                    has_antenna,
                    self.antenna_overlay
                        .as_ref()
                        .map(AntennaOverlay::total_count),
                ),
                (
                    AnalysisTab::Lvs,
                    "LVS",
                    has_lvs,
                    self.lvs_analysis
                        .as_ref()
                        .map(lvs::LvsAnalysis::anomaly_count),
                ),
                (
                    AnalysisTab::Map,
                    "MAP",
                    has_maps,
                    self.map_catalog.as_ref().map(MapCatalog::item_count),
                ),
                (
                    AnalysisTab::Report,
                    "REPORT",
                    self.step_report.is_some(),
                    None,
                ),
            ] {
                if !available {
                    continue;
                }
                let label = count.map_or_else(
                    || name.to_string(),
                    |n| format!("{name} ({})", layers::compact_count(n)),
                );
                if analysis_tab_button(ui, &label, self.analysis_tab == tab) {
                    self.analysis_tab = tab;
                    self.analysis_tab_user_selected = true;
                }
            }
        });
        ui.add_space(4.0);
        ui.separator();

        let show_drc = self.analysis_tab == AnalysisTab::Drc && has_drc;
        let show_antenna = self.analysis_tab == AnalysisTab::Antenna && has_antenna;
        let show_lvs = self.analysis_tab == AnalysisTab::Lvs && has_lvs;
        let show_map = self.analysis_tab == AnalysisTab::Map && has_maps;
        if self.analysis_tab == AnalysisTab::Report {
            if let Some(report) = &mut self.step_report {
                report.show(ui);
            }
        } else if show_drc {
            self.violation_browser_ui(ui, AnalysisTab::Drc);
        } else if show_antenna {
            self.violation_browser_ui(ui, AnalysisTab::Antenna);
        } else if show_lvs {
            self.lvs_sidebar(ui);
        } else if show_map {
            self.map_sidebar(ui);
        } else if has_drc {
            self.violation_browser_ui(ui, AnalysisTab::Drc);
        } else if has_antenna {
            self.violation_browser_ui(ui, AnalysisTab::Antenna);
        } else if has_lvs {
            self.lvs_sidebar(ui);
        } else if has_maps {
            self.map_sidebar(ui);
        }
    }

    fn map_sidebar(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            section_heading(ui, "MAP DATA");
            if let Some(catalog) = &self.map_catalog {
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(
                        egui::RichText::new(format!(
                            "{} maps / {} groups",
                            catalog.item_count(),
                            catalog.categories.len()
                        ))
                        .small()
                        .color(ecos_text_secondary()),
                    );
                });
            }
        });

        if self.map_loading.is_some() {
            ui.spinner();
            ui.label("Loading map…");
        }
        if let Some(err) = &self.map_catalog_error {
            ui.add_space(6.0);
            ui.colored_label(ecos_warning(), err);
            return;
        }
        if let Some(err) = &self.map_item_error {
            ui.add_space(6.0);
            ui.colored_label(ecos_warning(), err);
        }

        let Some(catalog) = self.map_catalog.as_ref() else {
            ui.add_space(6.0);
            ui.label(
                egui::RichText::new("No map data")
                    .size(13.0)
                    .color(ecos_text_secondary()),
            );
            return;
        };
        let categories = catalog.categories.clone();
        let warnings = catalog.warnings.clone();
        for warning in warnings {
            ui.colored_label(ecos_warning(), warning);
        }

        let mut clear = false;
        if let Some(heatmap) = &mut self.active_heatmap {
            ui.group(|ui| {
                ui.horizontal(|ui| {
                    section_heading(ui, "HEATMAP OVERLAY");
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        clear = ui
                            .small_button("×")
                            .on_hover_text("Clear heatmap")
                            .clicked();
                        ui.toggle_value(&mut self.map_grid, "Grid")
                            .on_hover_text("Show floating preview");
                    });
                });
                ui.horizontal_wrapped(|ui| {
                    ui.small("Colormap");
                    let mut mode = heatmap.colormap_mode;
                    egui::ComboBox::from_id_salt("map-color")
                        .width(65.0)
                        .selected_text(mode.label())
                        .show_ui(ui, |ui| {
                            for value in [
                                ColormapMode::Turbo,
                                ColormapMode::Viridis,
                                ColormapMode::Plasma,
                                ColormapMode::Inferno,
                            ] {
                                ui.selectable_value(&mut mode, value, value.label());
                            }
                        });
                    heatmap.set_colormap_mode(mode);
                    ui.small("Opacity");
                    ui.spacing_mut().slider_width = 52.0;
                    ui.add(egui::Slider::new(&mut heatmap.opacity, 0.05..=1.0).show_value(false));
                });
                ui.small(format!(
                    "{:.4e} – {:.4e}",
                    heatmap.data.min(),
                    heatmap.data.max()
                ));
                if heatmap.data.is_ir_drop() {
                    ui.small("Static IR · maximum sample per cell · mV")
                        .on_hover_text("Empty cells have no samples");
                }
            });
        }
        if clear {
            self.active_heatmap = None;
            self.selected_map_item = None;
            self.selected_map_bbox = None;
        }
        if catalog.item_count() > 6 {
            filter_input(ui, &mut self.map_filter, "Filter maps...");
        }
        let filter = self.map_filter.trim().to_lowercase();
        ui.add_space(4.0);
        egui::ScrollArea::vertical()
            .id_salt("chip_viewer_map_catalog_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for mut category in categories {
                    if !filter.is_empty() && !category.label.to_lowercase().contains(&filter) {
                        category
                            .items
                            .retain(|i| i.label.to_lowercase().contains(&filter));
                    }
                    if category.items.is_empty() {
                        continue;
                    }
                    let default_open = self.expanded_map_categories.contains(&category.id);
                    egui::CollapsingHeader::new(format!(
                        "{}  {}",
                        category.label,
                        category.items.len()
                    ))
                    .id_salt(("chip_viewer_map_category", &category.id))
                    .open((!filter.is_empty()).then_some(true))
                    .default_open(default_open)
                    .show(ui, |ui| {
                        for item in &category.items {
                            let available = category.layout_path.is_some()
                                || !matches!(item.source, crate::map_source::MapSource::Csv(_));
                            let selected =
                                self.selected_map_item.as_ref() == Some(&item.source.key());
                            ui.allocate_ui_with_layout(
                                egui::vec2(ui.available_width(), 25.0),
                                egui::Layout::left_to_right(egui::Align::Center)
                                    .with_main_align(egui::Align::Min),
                                |ui| {
                                    let button_width = ui.available_width().max(80.0);
                                    let response = ui.add_enabled(
                                        available,
                                        egui::Button::new(
                                            egui::RichText::new(&item.label)
                                                .size(12.5)
                                                .color(ecos_text_primary()),
                                        )
                                        .selected(selected)
                                        .truncate()
                                        .min_size(egui::vec2(button_width, 25.0)),
                                    );
                                    let response = if available {
                                        response.on_hover_text(format!(
                                            "{}\n{}",
                                            item.label,
                                            item.source.path().display()
                                        ))
                                    } else {
                                        response.on_disabled_hover_text("layout.csv is missing")
                                    };
                                    if response.clicked() {
                                        self.activate_map_item(
                                            item,
                                            category.layout_path.as_deref(),
                                        );
                                    }
                                },
                            );
                        }
                    });
                    ui.add_space(4.0);
                }
            });
    }

    pub(super) fn activate_map_item(&mut self, item: &MapItem, layout_path: Option<&Path>) {
        if let Some(current_key) = &self.selected_map_item {
            if current_key != &item.source.key() {
                if let Some(catalog) = &self.map_catalog {
                    if let Some((curr_item, curr_layout)) = catalog.find_item(current_key) {
                        self.previous_map_item =
                            Some((curr_item.clone(), curr_layout.map(|p| p.to_path_buf())));
                    }
                }
            }
        }
        self.selected_map_item = Some(item.source.key());
        self.active_heatmap = None;
        self.map_item_error = None;
        self.selected_map_bbox = None;

        let requests = self
            .map_requests
            .get_or_insert_with(display_data::map_worker);
        let (sender, receiver) = mpsc::channel();
        if requests
            .send((item.clone(), layout_path.map(Path::to_path_buf), sender))
            .is_ok()
        {
            self.map_loading = Some(receiver);
        } else {
            self.map_loading = None;
            self.map_item_error = Some("Map loader stopped".into());
        }
    }

    fn toggle_previous_map_item(&mut self) {
        let Some((prev_item, prev_layout)) = self.previous_map_item.take() else {
            return;
        };
        self.activate_map_item(&prev_item, prev_layout.as_deref());
    }

    fn apply_palette(&mut self, theme: chip_display::ColorTheme) {
        self.color_theme = theme;
        let visibility = self
            .layers
            .iter()
            .map(|l| (l.layer_id, l.visible))
            .collect();
        self.layers = layer_ui_states(&self.db, &visibility, self.color_theme);
        self.view_tile_cache.clear();
        self.geometry_epoch = self.geometry_epoch.wrapping_add(1);
    }
    fn sidebar_physical_layers_section(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            if dock_heading(ui, "PHYSICAL LAYERS", self.layers_collapsed).clicked() {
                self.layers_collapsed = !self.layers_collapsed;
            }
            ui.separator();
            let dbu_per_micron = self.db.design_metadata().dbu_per_micron;
            for unit in [CoordinateUnit::Dbu, CoordinateUnit::Micron] {
                ui.add_enabled_ui(unit.is_available(dbu_per_micron), |ui| {
                    ui.selectable_value(&mut self.coordinate_unit, unit, unit.label());
                });
            }
            ui.separator();
            if ui
                .add_sized(
                    egui::vec2(28.0, 26.0),
                    egui::Button::new(
                        egui::RichText::new("?")
                            .strong()
                            .size(13.0)
                            .color(ecos_accent()),
                    )
                    .selected(self.shortcuts_overlay_visible),
                )
                .on_hover_text("Keyboard Shortcuts (?)")
                .clicked()
            {
                self.shortcuts_overlay_visible = !self.shortcuts_overlay_visible;
            }
        });

        if self.view_mode == ViewMode::ThreeD {
            ui.add_space(3.0);
            ui.horizontal(|ui| {
                if ui
                    .small_button("Iso")
                    .on_hover_text("Isometric camera (Key: 2 / I)")
                    .clicked()
                {
                    self.camera_ctrl_3d.set_iso();
                }
                if ui
                    .small_button("Top")
                    .on_hover_text("Look down from +Z (Key: 1 / T)")
                    .clicked()
                {
                    self.camera_ctrl_3d.set_top();
                }
                if ui
                    .small_button("Front")
                    .on_hover_text("Look across the stack (Key: 3)")
                    .clicked()
                {
                    self.camera_ctrl_3d.set_front();
                }
                ui.separator();
                if ui
                    .selectable_label(self.show_3d_grid, "Grid")
                    .on_hover_text("Toggle floor grid (Key: G)")
                    .clicked()
                {
                    self.show_3d_grid = !self.show_3d_grid;
                }
            });

            ui.add_space(2.0);
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new("Shading:")
                        .small()
                        .color(ecos_text_secondary()),
                );
                let mut shading = self.shading_style_3d;
                egui::ComboBox::from_id_salt("shading_style_combo")
                    .selected_text(shading.label())
                    .show_ui(ui, |ui| {
                        for s in crate::canvas_gpu3d::ShadingStyle::ALL {
                            ui.selectable_value(&mut shading, *s, s.label());
                        }
                    });
                if shading != self.shading_style_3d {
                    self.shading_style_3d = shading;
                    ui.ctx().request_repaint();
                }
            });

            ui.add_space(2.0);
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new("Lighting:")
                        .small()
                        .color(ecos_text_secondary()),
                );
                let mut lighting = self.lighting_preset_3d;
                egui::ComboBox::from_id_salt("lighting_preset_combo")
                    .selected_text(lighting.label())
                    .show_ui(ui, |ui| {
                        for l in chip_display::LightingPreset::ALL {
                            ui.selectable_value(&mut lighting, *l, l.label());
                        }
                    });
                if lighting != self.lighting_preset_3d {
                    self.lighting_preset_3d = lighting;
                    ui.ctx().request_repaint();
                }
            });
        });
        if self.layers_collapsed {
            return;
        }
        ui.horizontal(|ui| {
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let mut theme = self.color_theme;
                egui::ComboBox::from_id_salt("single_app_color_theme")
                    .width(80.0)
                    .selected_text(theme.label())
                    .show_ui(ui, |ui| {
                        for t in chip_display::ColorTheme::ALL {
                            ui.selectable_value(&mut theme, *t, t.label());
                        }
                    })
                    .response
                    .on_hover_text("Layer color palette");
                self.layer_panel.filter_ui(ui);
                if theme != self.color_theme {
                    self.apply_palette(theme);
                }
            })
        });

        ui.add_space(2.0);
        if self.layers.is_empty() {
            ui.label(
                egui::RichText::new("IDB layer metadata is unavailable for this snapshot.")
                    .small()
                    .color(ecos_text_secondary()),
            );
            return;
        }
        self.physical_layer_rows(ui);
    }

    fn query_panel(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            self.query_mode_picker(ui);
            if self.query_send_button(ui).clicked() {
                self.submit_query();
            }
        });
        match self.query_input_mode {
            QueryInputMode::Search => self.search_input_ui(ui, 24.0),
            QueryInputMode::ShapeId => {
                self.shape_id_input_ui(ui, 24.0);
                return;
            }
        }
        if self.last_query_status.is_some()
            || self.search_worker.is_pending()
            || !self.search_text.is_empty()
        {
            ui.horizontal_wrapped(|ui| {
                if let Some(status) = &self.last_query_status {
                    ui.small(status);
                } else if self.search_worker.is_pending() {
                    ui.small("Searching…");
                } else if !self.search_text.is_empty() {
                    ui.small(format!(
                        "{}{} matches",
                        self.search_highlighted.len(),
                        if self.search_truncated { "+" } else { "" }
                    ));
                }
                if !self.search_text.is_empty() {
                    if ui.small_button("Locate").clicked() {
                        self.focus_search_highlights();
                    }
                    if ui.small_button("Clear").clicked() {
                        self.search_text.clear();
                        self.schedule_search();
                    }
                }
            });
        }
        self.query_matches_ui(ui);
    }
    fn query_mode_picker(&mut self, ui: &mut egui::Ui) {
        egui::ComboBox::from_id_salt("chip_viewer_query_input_mode")
            .selected_text(match self.query_input_mode {
                QueryInputMode::Search => format!("Search: {}", self.search_mode.label()),
                QueryInputMode::ShapeId => "# Shape ID".to_string(),
            })
            .width(98.0)
            .show_ui(ui, |ui| {
                if ui
                    .selectable_value(
                        &mut self.query_input_mode,
                        QueryInputMode::ShapeId,
                        "# Shape ID",
                    )
                    .changed()
                {
                    self.cancel_search();
                }
                ui.separator();
                ui.label(
                    egui::RichText::new("Search")
                        .small()
                        .color(ecos_text_secondary()),
                );
                for mode in SearchMode::ALL {
                    let changed = ui
                        .selectable_label(
                            self.query_input_mode == QueryInputMode::Search
                                && self.search_mode == mode,
                            mode.label(),
                        )
                        .clicked();
                    if changed {
                        self.query_input_mode = QueryInputMode::Search;
                        self.search_mode = mode;
                        self.schedule_search();
                    }
                }
            });
    }

    fn query_send_button(&self, ui: &mut egui::Ui) -> egui::Response {
        let label = match self.query_input_mode {
            QueryInputMode::Search => "Search",
            QueryInputMode::ShapeId => "Select",
        };
        ui.add(egui::Button::new(egui::RichText::new(label).strong()))
            .on_hover_text(match self.query_input_mode {
                QueryInputMode::Search => "Search and locate",
                QueryInputMode::ShapeId => "Select shape id",
            })
    }

    fn submit_query(&mut self) {
        match self.query_input_mode {
            QueryInputMode::Search => self.run_search_now(true),
            QueryInputMode::ShapeId => self.select_shape_id_from_input(),
        }
    }

    fn search_input_ui(&mut self, ui: &mut egui::Ui, input_height: f32) {
        let response = ui.add_sized(
            egui::vec2(ui.available_width(), input_height),
            egui::TextEdit::singleline(&mut self.search_text)
                .hint_text("Name, net, instance, pin, bus, or group"),
        );
        if std::mem::take(&mut self.focus_query_input) {
            response.request_focus();
            response.scroll_to_me(None);
        }
        if response.changed() {
            self.search_text = single_line_query_text(&self.search_text);
            self.schedule_search();
        }
        let submit = response.lost_focus() && ui.input(|input| input.key_pressed(egui::Key::Enter));
        if submit {
            self.submit_query();
        }
    }

    fn shape_id_input_ui(&mut self, ui: &mut egui::Ui, input_height: f32) {
        let response = ui.add_sized(
            egui::vec2(ui.available_width(), input_height),
            egui::TextEdit::singleline(&mut self.shape_id_text).hint_text("Input shape id"),
        );
        if response.changed() {
            self.shape_id_text = single_line_query_text(&self.shape_id_text);
        }
        let submit = response.lost_focus() && ui.input(|input| input.key_pressed(egui::Key::Enter));
        if submit {
            self.submit_query();
        }
        if let Some(status) = &self.last_query_status {
            ui.label(
                egui::RichText::new(status)
                    .small()
                    .color(ecos_text_secondary()),
            );
        }
    }

    fn selection_panel(&mut self, ui: &mut egui::Ui) {
        section_heading(ui, "SELECTION");
        self.active_trace(ui);
        let Some(shape_id) = self.selected else {
            info_panel_label(ui, "No shape selected");
            return;
        };
        let Some(shape) = self.db.find_shape(shape_id) else {
            info_panel_label(ui, "Selected shape is no longer available");
            return;
        };
        let owner = self.db.owner_for_shape(shape);
        let owner_name = owner.and_then(|owner| self.db.owner_name(owner));
        let owner_local_name = owner.and_then(|owner| self.db.owner_local_name(owner));
        self.selection_coordinates(ui, shape);
        if owner.is_some_and(|owner| {
            matches!(
                OwnerType::from_raw(owner.owner_type),
                Some(OwnerType::SpecialWireSegment | OwnerType::NetWireSegment | OwnerType::Via)
            )
        }) {
            let status = chipgeom_format::RouteStatus::from_flags(shape.flags);
            if status == chipgeom_format::RouteStatus::Fixed {
                ui.strong("Route status  FIXED");
            } else {
                info_panel_label(ui, format!("Route status  {status:?}"));
            }
            let kind = chipgeom_format::SpecialShapeKind::from_flags(shape.flags);
            info_panel_label(ui, format!("Special shape  {kind:?}"));
            if chipgeom_format::is_manual_edit(shape.flags) {
                ui.colored_label(ecos_accent(), "Manual edit");
            }
        }
        if let Some(owner) = owner.filter(|owner| owner.owner_type == OwnerType::InstanceBBox as u8)
        {
            let kind =
                crate::cell_style::classify_db_instance(&self.db, owner, Some(&self.clock_drivers));
            ui.horizontal(|ui| {
                crate::instance_visibility::color_swatch(ui, kind.swatch_color());
                info_panel_label(ui, format!("Cell Type: {}", kind.label()));
            });
        }
        for line in selection_detail_lines(shape, owner, owner_name, owner_local_name) {
            info_panel_label(ui, line);
        }
        for line in edit_capability_lines(shape, owner, self.edit_enabled) {
            info_panel_label(ui, line);
        }
        if let Some(net) = owner_name.filter(|_| {
            owner.is_some_and(|o| {
                matches!(
                    OwnerType::from_raw(o.owner_type),
                    Some(
                        OwnerType::NetWireSegment | OwnerType::SpecialWireSegment | OwnerType::Via
                    )
                )
            })
        }) {
            let nets = BTreeSet::from([net.to_owned()]);
            self.selection_net_controls(ui, nets);
            return;
        }
        let endpoints = selection_connectivity_endpoints(&self.db, owner, owner_name);
        for line in selection_connectivity_lines(&endpoints) {
            info_panel_label(ui, line);
        }
        let nets = endpoints
            .iter()
            .map(|endpoint| &endpoint.net_name)
            .filter(|name| !name.is_empty())
            .cloned()
            .collect();
        self.selection_net_controls(ui, nets);
    }

    fn diagnostics_panel(&mut self, ui: &mut egui::Ui) {
        ui.checkbox(&mut self.show_debug_hud, "Show canvas debug HUD");
        section_heading(ui, "DIAGNOSTICS");
        for line in design_metadata_lines(self.db.design_metadata()) {
            info_panel_label(ui, line);
        }
        for line in semantic_metadata_lines(
            self.db.site_metadata().len(),
            self.db.master_metadata().len(),
            self.db.via_metadata().len(),
            self.db.grid_metadata().len(),
            self.db.connectivity_metadata().len(),
            self.db.net_metadata().len(),
            self.db.bus_metadata().len(),
            self.db.group_metadata().len(),
        ) {
            info_panel_label(ui, line);
        }
        for line in diagnostics_lines(
            &self.db.memory_stats(),
            &self.db.delta_stats(),
            self.db.view_tile_count(),
            self.render_cache.stats(),
            self.view_tile_cache.stats(),
        ) {
            info_panel_label(ui, line);
        }
    }

    fn ruler_edge_snap(
        &self,
        pointer: Point32,
        world: Rect32,
        canvas: egui::Rect,
        layer_ids: &[LayerId],
        use_view_tiles: bool,
    ) -> Option<Point32> {
        if !self.ruler_tool.enabled {
            return None;
        }
        let radius = ruler_edge_snap_radius_dbu(world, canvas, self.zoom);
        let mut rects = Vec::new();
        if !use_view_tiles {
            for shape_id in self.db.query_layers_near_point(layer_ids, pointer, radius) {
                let Some(shape) = self.db.find_shape(shape_id) else {
                    continue;
                };
                if !is_renderable_shape(shape)
                    || self.special_paths.suppressed(&self.db, shape)
                    || !self.shape_is_visible(shape)
                    || !self.shape_is_drawn_at_current_zoom(shape)
                {
                    continue;
                }
                if let ShapeGeometry::Rect(rect) = self.db.shape_geometry(shape) {
                    rects.push(rect);
                }
            }
        }
        if let Some(rect) = self.selected_map_bbox {
            rects.push(rect);
        }
        if let Some(staging) = &self.macro_staging {
            rects.extend(staging.placed_edits.values().filter_map(|edit| {
                self.db
                    .find_shape(edit.shape_id)
                    .filter(|shape| self.shape_is_visible(shape))
                    .map(|_| edit.rect)
            }));
        }
        nearest_ruler_edge_snap(
            self.ruler_tool
                .anchor()
                .filter(|_| self.ruler_tool.mode == rulers::RulerMode::Orthogonal),
            pointer,
            &rects,
            radius,
        )
    }

    fn paint_heatmap_overlay(&self, painter: &egui::Painter, canvas: egui::Rect, world: Rect32) {
        let Some(heatmap) = self.active_world_heatmap() else {
            return;
        };
        if !self.is_gpu_active() {
            heatmap.paint_world_grid(painter, world, canvas, self.zoom, self.pan);
            return;
        }

        let instances = heatmap.instances();
        if instances.is_empty() {
            return;
        }
        let uniform = crate::canvas_gpu::CanvasUniform {
            min_shape_screen_size: 0.0,
            global_alpha: heatmap.opacity,
            ..self.gpu_canvas_uniform(
                world,
                canvas,
                painter.ctx().pixels_per_point(),
                false,
                [0; 4],
            )
        }
        .with_dim_factor(1.0);

        let target_format = self
            .gpu_canvas
            .as_ref()
            .map(|g| g.target_format)
            .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb);

        let callback = crate::canvas_gpu::HeatmapGpuCallback {
            uniform,
            instances: std::sync::Arc::clone(instances),
            target_format,
        };

        painter.add(egui_wgpu::Callback::new_paint_callback(canvas, callback));
    }

    pub(super) fn canvas(&mut self, ui: &mut egui::Ui) {
        self.cursor_readout.clear();
        let canvas_start = Instant::now();
        let mut query_duration = Duration::ZERO;
        let mut filter_duration = Duration::ZERO;
        let mut paint_duration = Duration::ZERO;
        let mut estimated_primitives = 0usize;
        let mut visible_drc_count = 0usize;
        let mut visible_antenna_count = 0usize;
        let mut cpu_scene = None;
        let mut cpu_scene_pending = false;
        let mut cpu_scene_visible = false;
        let mut composition = None;
        let mut gpu_scene_pending = false;
        let available = ui.available_size();
        let (response, frame_painter) =
            ui.allocate_painter(available, egui::Sense::click_and_drag());
        let frame = response.rect;
        let bg_color = self.canvas_background(ui.ctx());
        if !self.glow_rendering
            || !self
                .cpu_scene_cache
                .paint_background(&frame_painter, frame, bg_color)
        {
            frame_painter.rect_filled(frame, 0.0, bg_color);
        }
        let canvas = layout_canvas_rect(frame);
        let ruler_painter = frame_painter.clone();
        let painter = frame_painter.with_clip_rect(canvas);
        let Some(world) = self.stats.bbox else {
            painter.text(
                canvas.center(),
                egui::Align2::CENTER_CENTER,
                "empty geometry",
                egui::FontId::proportional(14.0),
                ecos_text_secondary(),
            );
            return;
        };
        // The macro staging row lives left of the die origin; widen the
        // world rect so pan/zoom/fit can reach it.
        let world = self
            .macro_staging
            .as_ref()
            .map(|staging| staging.expanded_world(world))
            .unwrap_or(world);

        let heatmap_popup_rect = self.map_heatmap_popup_rect(canvas);
        let minimap_rect = self.minimap_rect(canvas, heatmap_popup_rect, world);
        let minimap_blocked = self.minimap.capture(ui, minimap_rect);
        let pointer = ui.input(|i| i.pointer.hover_pos());
        let pointer_over_heatmap =
            heatmap_popup_rect.is_some_and(|rect| pointer.is_some_and(|p| rect.contains(p)));
        let pointer_blocked = minimap_blocked || pointer_over_heatmap;
        let pointer_over_layout = !pointer_blocked && pointer.is_some_and(|p| canvas.contains(p));
        let drag_started_in_canvas = !minimap_blocked
            && ui
                .input(|i| i.pointer.press_origin())
                .is_some_and(|p| canvas.contains(p));
        if canvas.is_positive() {
            self.navigation_frame(ui, world, canvas);
        }
        let camera_before_keys = (self.zoom, self.pan);
        self.wire_shortcuts(ui);
        self.handle_canvas_keyboard_shortcuts(ui, world, canvas);
        if self.view_mode == ViewMode::TwoD
            && canvas.is_positive()
            && camera_before_keys != (self.zoom, self.pan)
        {
            self.record_camera(world, canvas);
        }

        if self.view_mode == ViewMode::ThreeD {
            self.sync_wire_suppression();
            self.canvas_3d(
                ui,
                &response,
                canvas,
                &painter,
                pointer_over_layout,
                pointer_over_heatmap,
                drag_started_in_canvas,
                world,
            );
            return;
        }

        if response.hovered() && !pointer_blocked {
            let raw_scroll_delta_y = ui.ctx().input(|input| input.raw_scroll_delta.y);
            let zoom_delta = ui.ctx().input(|input| input.zoom_delta());
            let zoom_factor = if raw_scroll_delta_y.abs() > 0.0 {
                scroll_zoom_factor(raw_scroll_delta_y)
            } else {
                zoom_delta
            };
            if (zoom_factor - 1.0).abs() > f32::EPSILON {
                self.focus_animation = None;
                let cursor = ui
                    .ctx()
                    .input(|input| input.pointer.hover_pos())
                    .unwrap_or(canvas.center());
                let logarithm = if raw_scroll_delta_y.abs() > 0.0 {
                    wheel_camera::scroll_logarithm(raw_scroll_delta_y)
                } else {
                    f64::from(zoom_factor).ln()
                };
                (self.zoom, self.pan) = self
                    .wheel_camera
                    .update(canvas, self.zoom, self.pan, cursor, logarithm);
                self.pan_drag.reset();
                self.record_wheel(ui, world, canvas);
                ui.ctx().request_repaint();
            }
        }

        self.focus_pending_shape(ui.ctx(), world, canvas);

        self.gpu_frame_counter = self.gpu_frame_counter.wrapping_add(1);

        let collect_stats = env_flag_requested(std::env::var(RENDER_STATS_ENV).ok().as_deref())
            || std::env::var_os(RENDER_STATS_LOG_ENV).is_some();

        let visible_layers: BTreeMap<LayerId, LayerStyle> = self
            .layers
            .iter()
            .filter(|layer| layer.visible)
            .map(|layer| (layer.layer_id, layer.style))
            .collect();
        let query_layer_ids = render_query_layer_ids(&self.layers, self.object_visibility);
        let box_dragging = self.box_zoom(ui, &response, world, canvas, pointer_blocked);
        let wire_primary_tool = self.edit_domain.is_wire()
            && self.wire_can_mutate()
            && self.wire_tools.tool != wire_edit::WireTool::Select
            && response.drag_started_by(egui::PointerButton::Primary);
        if response.drag_started() && drag_started_in_canvas && !pointer_blocked && !box_dragging {
            self.focus_animation = None;
            self.pan_drag.reset();
            let mode = if response.drag_started_by(egui::PointerButton::Middle)
                || (!self.ruler_tool.enabled
                    && response.drag_started_by(egui::PointerButton::Secondary))
            {
                Some(CanvasDragMode::Pan)
            } else if response.drag_started_by(egui::PointerButton::Primary) {
                if self.ruler_tool.enabled || wire_primary_tool {
                    None
                } else {
                    let edit_start_pos = ui
                        .ctx()
                        .input(|input| input.pointer.press_origin())
                        .or_else(|| response.interact_pointer_pos());
                    let modifiers = ui.ctx().input(|input| input.modifiers);
                    let macro_mode = edit_start_pos.and_then(|pos| {
                        let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
                        self.begin_macro_canvas_interaction(
                            point,
                            modifiers.shift,
                            modifiers.command || modifiers.ctrl,
                            edit_pick_tolerance_dbu(world, canvas, self.zoom),
                        )
                    });
                    macro_mode.or_else(|| {
                        let edit_started = self.edit_enabled
                            && !self.readonly_while_running
                            && self.pending_reload.is_none()
                            && edit_start_pos.is_some_and(|pos| {
                                self.begin_edit_drag_at_pointer(pos, world, canvas)
                            });
                        Some(if edit_started {
                            CanvasDragMode::Edit
                        } else {
                            CanvasDragMode::Pan
                        })
                    })
                }
            } else {
                None
            };
            if let Some(mode) = mode {
                if mode == CanvasDragMode::Pan {
                    self.begin_pan_history(world, canvas);
                }
                self.pan_drag.start(mode);
            }
        }
        if response.dragged()
            && !minimap_blocked
            && (!pointer_blocked
                || matches!(
                    self.pan_drag.mode(),
                    Some(CanvasDragMode::MacroMove | CanvasDragMode::Edit)
                ))
            && self.pan_drag.mode().is_some()
        {
            let frame_delta = response.drag_delta();
            match self.pan_drag.mode() {
                Some(CanvasDragMode::Edit) if self.draft.is_some() => {
                    let total_delta = self.pan_drag.accumulate(frame_delta);
                    self.update_edit_drag(total_delta, world, canvas);
                    ui.ctx().request_repaint();
                }
                Some(CanvasDragMode::Pan) => {
                    self.pan = self.pan_drag.apply_pan_frame(self.pan, frame_delta);
                    ui.ctx().request_repaint();
                }
                Some(CanvasDragMode::MacroMove) => {
                    let total_delta = self.pan_drag.accumulate(frame_delta);
                    let (dx, dy) = screen_to_world_delta(total_delta, world, canvas, self.zoom);
                    let alt = ui.input(|i| i.modifiers.alt);
                    let tolerance = 8.0
                        / f64::from(
                            world_to_screen_scale(world, canvas, self.zoom)
                                * ui.ctx().pixels_per_point(),
                        );
                    self.update_macro_group_drag(dx, dy, alt, tolerance);
                    ui.ctx().request_repaint();
                }
                Some(CanvasDragMode::MacroMarquee) => {
                    if let Some(pos) = response.interact_pointer_pos() {
                        let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
                        self.update_macro_marquee(point);
                    }
                    ui.ctx().request_repaint();
                }
                _ => {}
            }
        }
        if response.drag_stopped() {
            self.commit_pan_history(world, canvas);
            match self.pan_drag.mode() {
                Some(CanvasDragMode::Edit) if self.draft.is_some() => self.commit_draft(),
                Some(CanvasDragMode::MacroMove) => self.commit_macro_group_drag(),
                Some(CanvasDragMode::MacroMarquee) => self.commit_macro_marquee(),
                _ => {}
            }
            self.pan_drag.reset();
        }

        let is_interacting = (response.dragged()
            || response.drag_started()
            || (ui.ctx().input(|i| i.zoom_delta()) - 1.0).abs() > 1e-5
            || (response.hovered()
                && ui
                    .ctx()
                    .input(|i| i.raw_scroll_delta.y.abs() > f32::EPSILON))
            || self.focus_animation.is_some())
            && !pointer_blocked;
        let is_pan_interacting = self.pan_drag.mode() == Some(CanvasDragMode::Pan)
            && (response.dragged() || response.drag_started())
            && !pointer_blocked;
        let camera_activity = if is_interacting {
            gpu_overview::CameraActivity::Interacting
        } else {
            gpu_overview::CameraActivity::Settled
        };
        let viewport = screen_to_world_rect(canvas, world, canvas, self.zoom, self.pan);
        let pixels_per_point = ui.ctx().pixels_per_point();
        if !box_dragging && !minimap_blocked {
            self.wire_pointer(
                ui,
                &response,
                world,
                canvas,
                &query_layer_ids,
                pointer_over_layout,
            );
        }
        self.sync_wire_suppression();
        let use_view_tiles =
            self.should_use_view_tiles(viewport, world, canvas, pixels_per_point, camera_activity);
        // This also participates in SceneKey compatibility, so it must not
        // change when the camera switches between overview and exact paths.
        let cache_cpu_overlays = !self.is_gpu_active()
            && self.net_selection.flyline_overrides().is_empty()
            && self.active_world_heatmap().is_none();
        let hover_world_point = ui
            .ctx()
            .input(|input| input.pointer.hover_pos())
            .filter(|_| pointer_over_layout)
            .map(|pos| screen_to_world_point(pos, world, canvas, self.zoom, self.pan));
        let interaction_point = response
            .interact_pointer_pos()
            .filter(|pos| canvas.contains(*pos) && !pointer_blocked)
            .map(|pos| screen_to_world_point(pos, world, canvas, self.zoom, self.pan));
        let ruler_pointer = interaction_point.or(hover_world_point);
        let ruler_snap = ruler_pointer.and_then(|pointer| {
            self.ruler_edge_snap(pointer, world, canvas, &query_layer_ids, use_view_tiles)
        });
        if self.ruler_tool.enabled
            && pointer_over_layout
            && response.clicked_by(egui::PointerButton::Secondary)
        {
            self.ruler_tool.finish();
        }
        let analysis_double_clicked = !self.ruler_tool.enabled
            && matches!(self.analysis_tab, AnalysisTab::Antenna | AnalysisTab::Drc)
            && !self.edit_domain.is_wire()
            && response.double_clicked_by(egui::PointerButton::Primary);
        let cycle = pointer_over_layout
            && !ui.ctx().wants_keyboard_input()
            && !self.ruler_tool.enabled
            && self.macro_staging.is_none()
            && !self.edit_domain.is_wire()
            && ui.input(|i| i.key_pressed(egui::Key::Tab));
        if analysis_double_clicked && pointer_over_layout {
            if self.analysis_tab == AnalysisTab::Antenna {
                self.selected_antenna = response
                    .interact_pointer_pos()
                    .and_then(|pos| self.pick_antenna_violation_at(pos, world, canvas, viewport));
                self.selected_drc = None;
            } else if self.analysis_tab == AnalysisTab::Drc {
                self.selected_drc = response
                    .interact_pointer_pos()
                    .and_then(|pos| self.pick_drc_violation_at(pos, world, canvas, viewport));
                self.selected_antenna = None;
            }
        }
        if (response.clicked_by(egui::PointerButton::Primary) || cycle)
            && (!self.edit_domain.is_wire() || self.ruler_tool.enabled)
            && !analysis_double_clicked
            && pointer_over_layout
        {
            if self.ruler_tool.enabled {
                if let Some(point) = ruler_snap.or(interaction_point) {
                    self.ruler_tool.commit(point);
                }
            } else if self.macro_staging.is_some() {
                let modifiers = ui.ctx().input(|input| input.modifiers);
                let mode =
                    SelectionMode::for_click(modifiers.shift, modifiers.command || modifiers.ctrl);
                let handled = interaction_point.is_some_and(|point| {
                    self.select_macro_at(
                        point,
                        mode,
                        edit_pick_tolerance_dbu(world, canvas, self.zoom),
                    )
                });
                if !handled {
                    self.selected = response.interact_pointer_pos().and_then(|pos| {
                        self.pick_shape_at(pos, world, canvas, &query_layer_ids, pixels_per_point)
                    });
                }
            } else {
                self.selected = response
                    .interact_pointer_pos()
                    .or_else(|| response.hover_pos())
                    .and_then(|pos| {
                        self.pick_shape_at(pos, world, canvas, &query_layer_ids, pixels_per_point)
                    });
            }
        }
        if self.pan_drag.mode() == Some(CanvasDragMode::MacroMarquee) {
            ui.ctx().set_cursor_icon(egui::CursorIcon::Crosshair);
        } else if self.pan_drag.mode() == Some(CanvasDragMode::MacroMove) {
            ui.ctx().set_cursor_icon(egui::CursorIcon::Grabbing);
        } else if self.ruler_tool.enabled && pointer_over_layout {
            ui.ctx().set_cursor_icon(egui::CursorIcon::Crosshair);
        } else if self.edit_domain.is_wire()
            && pointer_over_layout
            && self.pan_drag.mode() != Some(CanvasDragMode::Pan)
        {
            ui.ctx().set_cursor_icon(wire_tool_cursor_icon(
                self.wire_tools.tool,
                self.wire_tools.is_dragging(),
                self.wire_can_mutate(),
            ));
        } else if let Some(cursor_icon) = canvas_cursor_icon(
            pointer_over_layout,
            self.pan_drag.mode() == Some(CanvasDragMode::Pan)
                && (response.drag_started() || response.dragged()),
        ) {
            ui.ctx().set_cursor_icon(cursor_icon);
        }
        let mut drawn = 0usize;
        let view_lod = self.view_lod_level(world, canvas, pixels_per_point);
        let hover_nearest = if use_view_tiles || !self.show_debug_hud {
            None
        } else {
            hover_world_point.and_then(|point| {
                let radius = hover_nearest_radius_dbu(world, canvas, self.zoom);
                self.db
                    .nearest_shape(&query_layer_ids, point, Some(radius))
                    .filter(|nearest| {
                        self.db.find_shape(nearest.shape_id).is_some_and(|shape| {
                            self.shape_is_visible(shape)
                                && self.shape_is_drawn_at_current_zoom(shape)
                        })
                    })
            })
        };
        let overlay_shape_ids = if self.is_gpu_active() {
            self.selected.into_iter().collect()
        } else {
            overlay_shape_ids(self.selected, &self.highlighted)
        };
        self.label_collector.clear();

        let mut overview_visible = use_view_tiles;

        let visibility_hash = layers_visibility_hash(&self.layers);
        let gpu_label_key =
            (self.is_gpu_active() && !is_interacting && !use_view_tiles).then_some(GpuLabelKey {
                epoch: self.geometry_epoch,
                world,
                viewport,
                canvas,
                zoom: self.zoom,
                pan: self.pan,
                dpi: pixels_per_point,
                layers: visibility_hash,
                visibility: self.object_visibility,
                selected: self.selected,
            });
        let mut cached_gpu_labels = None;
        if self.visibility_rules_cache.epoch != self.geometry_epoch
            || self.visibility_rules_cache.layer_visibility_hash != visibility_hash
        {
            self.visibility_rules_cache = VisibilityRulesCache {
                epoch: self.geometry_epoch,
                layer_visibility_hash: visibility_hash,
                layer_index: LayerRenderIndex::new(&self.layers),
                zoom_rules: ZoomVisibilityRules::new(&self.db),
            };
        }

        self.export_canvas(ui.ctx(), canvas, world);
        let gpu_layers = gpu_layers::GpuLayerVisibility::new(&self.layers);
        if use_view_tiles {
            self.gpu_tile_worker.clear_active_tiles();
            if self.is_gpu_active() {
                drawn += self.paint_gpu_2d_overview(ui, canvas, world, view_lod, &gpu_layers);
            } else {
                let request = self.cpu_scene_request(
                    ui.ctx(),
                    world,
                    viewport,
                    canvas,
                    query_layer_ids.clone(),
                    bg_color,
                    cache_cpu_overlays,
                );
                cpu_scene = self.cpu_scene_cache.get_or_request(request);
                let geometry_pending = cpu_scene.as_ref().is_none_or(|scene| {
                    self.glow_rendering && !self.cpu_scene_cache.raster_ready(scene)
                });
                let labels_pending = cpu_scene
                    .as_ref()
                    .is_none_or(|scene| !self.cpu_scene_cache.labels_ready(scene));
                cpu_scene_pending = geometry_pending || labels_pending;
                if geometry_pending {
                    if self.glow_rendering {
                        self.cpu_scene_cache.paint_glow(
                            cpu_scene.as_ref(),
                            &painter,
                            bg_color,
                            None,
                        );
                    }
                    cpu_scene_visible =
                        self.glow_rendering && self.cpu_scene_cache.raster_visible();
                    if cpu_scene_visible {
                        overview_visible = false;
                    } else {
                        drawn += self.paint_cpu_2d_overview(
                            &painter,
                            viewport,
                            world,
                            canvas,
                            view_lod,
                            &visible_layers,
                        );
                    }
                } else if let Some(scene) = &cpu_scene {
                    overview_visible = false;
                    if self.glow_rendering {
                        composition = self.paint_glow_scene(
                            cpu_scene.as_ref(),
                            &painter,
                            bg_color,
                            camera_activity,
                        );
                        cpu_scene_visible = self.cpu_scene_cache.raster_visible();
                    } else {
                        scene.paint(&painter);
                        cpu_scene_visible = true;
                    }
                    drawn = scene.drawn;
                    estimated_primitives = scene.primitives;
                }
                if cpu_scene_pending {
                    ui.ctx().request_repaint_after(Duration::from_millis(16));
                }
                if let Some(scene) = &cpu_scene {
                    query_duration = scene.query_duration;
                    filter_duration = scene.filter_duration;
                }
            }
        } else {
            if self.is_gpu_active() {
                let layer_index = &self.visibility_rules_cache.layer_index;
                let gpu_start = Instant::now();

                self.gpu_tile_worker
                    .set_view_state(self.geometry_epoch, gpu_layers.overflow_hash);
                for (key, data) in self.gpu_tile_worker.poll() {
                    if key.geometry_epoch == self.geometry_epoch
                        && key.layer_visibility_hash == gpu_layers.overflow_hash
                    {
                        self.gpu_tile_instances.insert(key, data);
                        self.gpu_labels = None;
                    }
                }

                self.gpu_tile_instances.retain(|key, _| {
                    key.geometry_epoch == self.geometry_epoch
                        && key.layer_visibility_hash == gpu_layers.overflow_hash
                });

                cached_gpu_labels = gpu_label_key.and_then(|key| {
                    self.gpu_labels
                        .as_ref()?
                        .lookup(key, self.net_selection.generation)
                });
                let uniform = self.gpu_canvas_uniform(
                    world,
                    canvas,
                    ui.ctx().pixels_per_point(),
                    is_interacting,
                    gpu_layers.mask,
                );

                let tile_size = self.gpu_tile_worker.tile_size_dbu;
                let mut tiles = crate::canvas_gpu::tile_coords_for_bbox(viewport, tile_size);
                let vx = (viewport.lx as i64 + viewport.hx as i64) / 2;
                let vy = (viewport.ly as i64 + viewport.hy as i64) / 2;
                let ts = tile_size as i64;
                // The request channel is deliberately small. Build the most
                // useful tile at the viewport center first, then expand
                // outward instead of following raw coordinate order.
                let distance = |tx: i32, ty: i32| {
                    let dx = i64::from(tx) * ts + ts / 2 - vx;
                    let dy = i64::from(ty) * ts + ts / 2 - vy;
                    // Overview keys use sentinel coordinates outside the DBU range.
                    i128::from(dx).pow(2) + i128::from(dy).pow(2)
                };
                tiles.sort_by_key(|&(tx, ty)| distance(tx, ty));
                let tiles: Vec<_> = tiles
                    .into_iter()
                    .map(|(tx, ty)| gpu_layers.buffer_key(self.geometry_epoch, tx, ty, 0))
                    .collect();
                let active_tile_keys: std::collections::HashSet<_> =
                    tiles.iter().copied().collect();
                gpu_tile_worker::trim_cache(&mut self.gpu_tile_instances, |key| {
                    (!active_tile_keys.contains(key)).then(|| distance(key.tile_x, key.tile_y))
                });
                self.gpu_tile_worker.set_active_tiles(active_tile_keys);

                for buffer_key in tiles {
                    let (tx, ty) = (buffer_key.tile_x, buffer_key.tile_y);
                    let tile_bbox = Rect32 {
                        lx: tx.saturating_mul(tile_size),
                        ly: ty.saturating_mul(tile_size),
                        hx: (tx + 1).saturating_mul(tile_size),
                        hy: (ty + 1).saturating_mul(tile_size),
                    };
                    let Some(tile_instances) = self.gpu_tile_instances.get(&buffer_key) else {
                        gpu_scene_pending = true;
                        if let Err(err) = self.gpu_tile_worker.request(
                            buffer_key,
                            tile_bbox,
                            &self.layers,
                            layer_index,
                        ) {
                            log::error!("{err}");
                            if let Some(gpu_canvas) = self.gpu_canvas.as_mut() {
                                gpu_canvas.failed = true;
                            }
                        }
                        ui.ctx().request_repaint_after(Duration::from_millis(16));
                        continue;
                    };

                    if !is_interacting && cached_gpu_labels.is_none() {
                        for label in &tile_instances.labels {
                            if !uniform.shape_visible(
                                label.layer_slot,
                                label.category,
                                label.context_only,
                            ) {
                                continue;
                            }
                            let screen_rect =
                                shape_screen_rect(label.rect, world, canvas, self.zoom, self.pan);
                            let visible_rect = screen_rect.intersect(canvas);
                            if screen_rect.is_positive()
                                && visible_rect.is_positive()
                                && label.kind.eligible_in(
                                    self.selected == Some(label.shape_id),
                                    visible_rect,
                                )
                            {
                                let owner =
                                    self.db.snapshot().owners().get(label.owner_index as usize);
                                let Some(label) = shape_label_info(
                                    &ShapeGeometry::Rect(label.rect),
                                    owner,
                                    owner.and_then(|o| self.db.owner_name(o)),
                                    label.shape_id,
                                ) else {
                                    continue;
                                };
                                self.label_collector.insert_cached_if_winning(
                                    &label.key,
                                    screen_rect,
                                    &label.text,
                                    label.kind,
                                    visible_rect.area(),
                                    self.selected == Some(label.shape_id),
                                    self.highlighted.contains(&label.shape_id),
                                );
                            }
                        }
                    }

                    drawn += tile_instances.visible_count(&uniform);

                    let target_format = self
                        .gpu_canvas
                        .as_ref()
                        .map(|g| g.target_format)
                        .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb);

                    let callback = crate::canvas_gpu::CanvasGpuCallback {
                        highlight_pass: false,
                        tile_bbox: Some(tile_bbox),
                        uniform,
                        instances: std::sync::Arc::clone(&tile_instances.instances),
                        buffer_key,
                        frame_counter: self.gpu_frame_counter,
                        target_format,
                    };

                    ui.painter()
                        .add(egui_wgpu::Callback::new_paint_callback(canvas, callback));
                }

                paint_duration += gpu_start.elapsed();
            } else {
                let paint_started = Instant::now();
                let request = self.cpu_scene_request(
                    ui.ctx(),
                    world,
                    viewport,
                    canvas,
                    query_layer_ids.clone(),
                    bg_color,
                    cache_cpu_overlays,
                );
                let defer_camera_request = is_pan_interacting
                    && self.glow_rendering
                    && !self.cpu_scene_cache.raster_failed();
                if defer_camera_request {
                    self.cpu_scene_cache
                        .defer_camera_request(&request, Instant::now());
                    if self
                        .cpu_scene_cache
                        .paint_glow_preview(&request, &painter, bg_color)
                    {
                        cpu_scene_pending = true;
                        ui.ctx().request_repaint_after(Duration::from_millis(16));
                    } else {
                        cpu_scene = self.cpu_scene_cache.get_or_request(request);
                        if let Some(scene) = &cpu_scene {
                            self.cpu_scene_cache.paint_glow(
                                cpu_scene.as_ref(),
                                &painter,
                                bg_color,
                                None,
                            );
                            cpu_scene_visible = self.cpu_scene_cache.raster_visible();
                            cpu_scene_pending = !self.cpu_scene_cache.raster_ready(scene)
                                || !self.cpu_scene_cache.labels_ready(scene);
                            drawn = scene.drawn + scene.overlay_drawn;
                            estimated_primitives = scene.primitives;
                        } else {
                            cpu_scene_pending = true;
                        }
                    }
                } else {
                    cpu_scene = self.cpu_scene_cache.get_or_request(request);
                    if self.glow_rendering {
                        composition = self.paint_glow_scene(
                            cpu_scene.as_ref(),
                            &painter,
                            bg_color,
                            camera_activity,
                        );
                        cpu_scene_visible = self.cpu_scene_cache.raster_visible();
                    }
                    if let Some(scene) = &cpu_scene {
                        if self.glow_rendering {
                            cpu_scene_pending = !self.cpu_scene_cache.raster_ready(scene);
                        } else {
                            scene.paint(&painter);
                            cpu_scene_visible = true;
                        }
                        if !cpu_scene_pending {
                            drawn = scene.drawn + scene.overlay_drawn;
                            estimated_primitives = scene.primitives;
                        }
                        cpu_scene_pending |= !self.cpu_scene_cache.labels_ready(scene);
                        query_duration = scene.query_duration;
                        filter_duration = scene.filter_duration;
                    } else {
                        cpu_scene_pending = true;
                    }
                    if cpu_scene_pending {
                        ui.ctx().request_repaint_after(Duration::from_millis(16));
                    }
                }
                paint_duration += paint_started.elapsed();
            }
        }
        if !overview_visible && !cpu_scene_pending {
            drawn += self.paint_instance_geometry(
                &painter,
                viewport,
                world,
                canvas,
                &visible_layers,
                is_interacting,
            );
        }
        let geometry_drawn_shapes =
            drawn.saturating_sub(cpu_scene.as_ref().map_or(0, |scene| scene.overlay_drawn));
        if !is_interacting && cached_gpu_labels.is_none() {
            self.queue_selected_pin_label(world, canvas);
        }
        if !self.is_gpu_active() && self.highlight_dim_factor() < 1.0 {
            painter.rect_filled(canvas, 0.0, egui::Color32::from_black_alpha(199));
        }
        // The heatmap is an overlay: paint it after the geometry (and after
        // the view-tile overview branch) so rows / obstructions / instances
        // stacked over the whole die do not hide the density map. Skipping it
        // in the overview branch used to make the EGR maps do nothing at the
        // fit-to-die zoom where they matter most.
        let guides = self.unrouted_net_guides.get();
        let paint_overlays = |painter: &egui::Painter| {
            self.paint_heatmap_overlay(painter, canvas, world);
            if cache_cpu_overlays && !overview_visible {
                return 0;
            }
            let grid_count = paint_parameterized_grid_overlay(
                painter,
                self.db.grid_metadata(),
                &self.layers,
                self.object_visibility,
                viewport,
                self.grid_bounds.unwrap_or(world),
                world,
                canvas,
                self.zoom,
                self.pan,
            );
            grid_count
                + guides.map_or(0, |guides| {
                    paint_unrouted_net_guides_with_overrides(
                        painter,
                        guides,
                        self.object_visibility,
                        viewport,
                        world,
                        canvas,
                        self.zoom,
                        self.pan,
                        Some(self.net_selection.flyline_overrides()),
                    )
                })
        };
        if let Some(heatmap_composition::Composition::Reused(overlay_count)) = composition {
            drawn += overlay_count;
        } else {
            let pan_preview = self.active_heatmap.as_ref().and_then(|heatmap| {
                if composition.is_some()
                    || self.analysis_tab != AnalysisTab::Map
                    || !self.glow_rendering
                    || !(is_pan_interacting || (cpu_scene_pending && cpu_scene_visible))
                {
                    return None;
                }
                self.heatmap_composition.paint_pan(
                    &painter,
                    self.cpu_scene_cache.raster_key()?,
                    heatmap,
                    guides.is_some(),
                    self.net_selection.flyline_override_epoch(),
                )
            });
            if let Some(preview) = pan_preview {
                for strip in preview.exposed.into_iter().filter(egui::Rect::is_positive) {
                    paint_overlays(&painter.with_clip_rect(strip));
                }
                drawn += preview.overlay_count;
            } else {
                let overlay_count = paint_overlays(&painter);
                if let Some(heatmap_composition::Composition::Capture(key)) = composition {
                    self.heatmap_composition
                        .capture(&painter, key, overlay_count);
                }
                drawn += overlay_count;
            }
        }

        let label_resolve_started = collect_stats.then(Instant::now);
        let resolved_labels = if is_interacting || (cpu_scene_pending && cpu_scene.is_none()) {
            Arc::new(ResolvedLabels::default())
        } else if let Some(labels) = cached_gpu_labels {
            labels
        } else {
            let ctx = ui.ctx().clone();
            let measure = move |text: &str, size| {
                ctx.fonts(|fonts| {
                    fonts
                        .layout_no_wrap(
                            text.to_owned(),
                            egui::FontId::proportional(size),
                            egui::Color32::WHITE,
                        )
                        .size()
                })
            };
            if let Some(scene) = &cpu_scene {
                scene.resolved_labels()
            } else {
                let labels = Arc::new(self.label_collector.resolve(canvas, measure));
                if let Some(key) = gpu_label_key.filter(|_| !gpu_scene_pending) {
                    self.gpu_labels = Some(GpuLabelResult {
                        key,
                        generation: self.net_selection.generation,
                        labels: labels.clone(),
                    });
                }
                labels
            }
        };
        let label_resolve_duration =
            label_resolve_started.map_or(Duration::ZERO, |start| start.elapsed());

        let mut label_paint_duration = Duration::ZERO;
        if !is_interacting {
            let label_paint_start = collect_stats.then(Instant::now);
            for overlay in resolved_labels
                .labels
                .iter()
                .filter(|label| !label.selected)
            {
                paint_shape_label_overlay(&painter, overlay, canvas);
            }
            if let Some(start) = label_paint_start {
                label_paint_duration = start.elapsed();
            }
        }

        let hidden_drc_layer_names = self.hidden_drc_layer_names();

        let visible_drc_types: std::collections::HashSet<&str> = self
            .drc_overlay
            .as_ref()
            .map(|o| {
                o.type_states
                    .iter()
                    .filter(|s| s.visible)
                    .map(|s| s.name.as_str())
                    .collect()
            })
            .unwrap_or_default();

        let visible_antenna_types: std::collections::HashSet<&str> = self
            .antenna_overlay
            .as_ref()
            .map(|o| {
                o.type_states
                    .iter()
                    .filter(|s| s.visible)
                    .map(|s| s.name.as_str())
                    .collect()
            })
            .unwrap_or_default();

        let viewport_aabb =
            rstar::AABB::from_corners([viewport.lx, viewport.ly], [viewport.hx, viewport.hy]);

        if let Some(overlay) = &self.drc_overlay {
            for node in overlay.rtree.locate_in_envelope_intersecting(viewport_aabb) {
                let violation = &overlay.violations[node.index];
                if !hidden_drc_layer_names.contains(&violation.layer)
                    && visible_drc_types.contains(violation.drc_type.as_str())
                {
                    visible_drc_count += 1;
                    if paint_drc_violation_overlay(
                        &painter,
                        violation,
                        world,
                        canvas,
                        self.zoom,
                        self.pan,
                        self.selected_drc == Some(violation.id),
                    ) {
                        drawn += 1;
                    }
                }
            }
        }

        if let Some(overlay) = &self.antenna_overlay {
            for node in overlay.rtree.locate_in_envelope_intersecting(viewport_aabb) {
                let violation = &overlay.violations[node.index];
                if antenna_layer_is_visible(&self.layers, &violation.layer)
                    && visible_antenna_types.contains(violation.antenna_type.as_str())
                {
                    visible_antenna_count += 1;
                    if paint_antenna_violation_overlay(
                        &painter,
                        violation,
                        world,
                        canvas,
                        self.zoom,
                        self.pan,
                        self.selected_antenna == Some(violation.id),
                    ) {
                        drawn += 1;
                    }
                }
            }
        }

        if self.analysis_tab == AnalysisTab::Lvs {
            if let Some(analysis) = &self.lvs_analysis {
                if self.show_all_lvs {
                    for rect in analysis.all_shape_rects() {
                        if paint_lvs_anomaly_overlay(
                            &painter, *rect, world, canvas, self.zoom, self.pan,
                        ) {
                            drawn += 1;
                        }
                    }
                } else if let Some(rects) = analysis.selected_shape_rects(self.selected_lvs_group) {
                    for rect in rects {
                        if paint_lvs_anomaly_overlay(
                            &painter, *rect, world, canvas, self.zoom, self.pan,
                        ) {
                            drawn += 1;
                        }
                    }
                }
            }
        }

        if self.analysis_tab == AnalysisTab::Timing {
            if let Some(timing) = &self.timing {
                drawn += timing.paint(
                    &self.db, &painter, world, viewport, canvas, self.zoom, self.pan,
                );
            }
        }

        if self.analysis_tab == AnalysisTab::Map {
            if let Some(bbox) = self.selected_map_bbox {
                paint_map_selection_overlay(&painter, bbox, world, canvas, self.zoom, self.pan);
            }
        }

        self.paint_gpu_highlights(&painter, canvas, world);
        for shape_id in &overlay_shape_ids {
            let Some(shape) = self.db.find_shape(*shape_id) else {
                continue;
            };
            if self.wires.suppressed_shapes.contains(shape_id) || !is_renderable_shape(shape) {
                continue;
            }
            if !self.highlighted.contains(shape_id) && !self.shape_is_visible(shape) {
                continue;
            }
            if !self.highlighted.contains(shape_id) && !self.shape_is_drawn_at_current_zoom(shape) {
                continue;
            }
            let geometry = self
                .macro_staging
                .as_ref()
                .and_then(|staging| {
                    staging
                        .placed_edits
                        .values()
                        .find(|edit| edit.shape_id == *shape_id)
                })
                .map_or_else(
                    || self.db.shape_geometry(shape),
                    |edit| ShapeGeometry::Rect(edit.rect),
                );
            if let Some(role) = self
                .clock_tree_overlay
                .highlight()
                .and_then(|highlight| highlight.role_for(*shape_id))
            {
                paint_clock_tree_highlight_overlay(
                    &painter, geometry, world, canvas, self.zoom, self.pan, role,
                );
            } else if self.highlighted.contains(shape_id) {
                paint_search_highlight_overlay(
                    &painter, geometry, world, canvas, self.zoom, self.pan,
                );
            }
            if self.selected == Some(*shape_id) {
                paint_shape_overlay(
                    &painter,
                    geometry,
                    world,
                    canvas,
                    self.zoom,
                    self.pan,
                    egui::Stroke::new(2.0_f32, ecos_accent()),
                );
            }
        }

        if !is_interacting {
            if let Some(selected_label) = resolved_labels.labels.iter().find(|label| label.selected)
            {
                let selected_paint_start = collect_stats.then(Instant::now);
                paint_shape_label_overlay(&painter, selected_label, canvas);
                if let Some(start) = selected_paint_start {
                    label_paint_duration += start.elapsed();
                }
            }
        }

        if let Some(highlight) = self.clock_tree_overlay.highlight() {
            paint_clock_tree_node_markers(
                &painter,
                &highlight.markers,
                world,
                canvas,
                self.zoom,
                self.pan,
            );
        }

        if let Some(draft) = &self.draft {
            let screen =
                world_to_screen_rect(draft.requested_bbox, world, canvas, self.zoom, self.pan);
            let stroke_color = if self.macro_draft_collider().is_some() {
                egui::Color32::from_rgb(248, 113, 113)
            } else {
                ecos_accent()
            };
            painter.rect_stroke(
                screen.expand(2.0),
                0.0,
                egui::Stroke::new(2.0_f32, stroke_color),
                egui::StrokeKind::Inside,
            );
        }
        self.paint_wire_overlays(&painter, world, canvas);
        self.wire_preview(&painter, world, canvas);
        self.paint_macro_staging(&painter, world, canvas);
        self.paint_macro_interaction(&painter, world, canvas);
        self.paint_macro_review(&painter, world, canvas);

        paint_scale_ruler(
            &painter,
            world,
            canvas,
            self.zoom,
            self.coordinate_unit,
            self.db.design_metadata().dbu_per_micron,
        );

        self.paint_box_zoom(&painter);
        self.paint_measurements(
            &painter,
            world,
            canvas,
            self.zoom,
            self.pan,
            self.coordinate_unit,
            self.db.design_metadata().dbu_per_micron,
        );

        if self.show_debug_hud {
            self.status_line_buffer.clear();
            canvas_status_line_into(
                &mut self.status_line_buffer,
                drawn,
                self.highlighted.len()
                    + usize::from(
                        self.selected
                            .is_some_and(|id| !self.highlighted.contains(&id)),
                    ),
                overview_visible,
                view_lod,
                self.zoom,
                viewport,
            );
            painter.text(
                canvas.left_top() + egui::vec2(10.0, 10.0),
                egui::Align2::LEFT_TOP,
                self.status_line_buffer.as_str(),
                egui::FontId::proportional(13.0),
                ecos_text_secondary(),
            );
        }
        if cpu_scene_pending && self.glow_rendering && self.cpu_scene_cache.raster_partial() {
            painter.text(
                canvas.right_top() + egui::vec2(-10.0, 10.0),
                egui::Align2::RIGHT_TOP,
                "Partial preview - building exact layout",
                egui::FontId::proportional(12.0),
                ecos_text_secondary(),
            );
        }
        self.paint_reload_indicator(ui, &painter, canvas);

        if collect_stats {
            let (cpu_retained_valid_pixels, cpu_retained_validation_ms) =
                self.cpu_scene_cache.retained_stats();
            let stats = CanvasRenderStats {
                frame_time_ms: canvas_start.elapsed().as_secs_f32() * 1000.0,
                frame_interval_ms: 0.0,
                previous_native_cpu_ms: self.previous_native_cpu_ms,
                previous_ui_update_ms: self.previous_ui_update_ms,
                query_time_ms: query_duration.as_secs_f32() * 1000.0,
                filter_time_ms: filter_duration.as_secs_f32() * 1000.0,
                paint_time_ms: paint_duration.as_secs_f32() * 1000.0,
                label_paint_time_ms: label_paint_duration.as_secs_f32() * 1000.0,
                label_resolve_time_ms: label_resolve_duration.as_secs_f32() * 1000.0,
                drawn_shapes: drawn,
                estimated_primitives,
                label_count: resolved_labels.labels.len(),
                selected_shape_id: self.selected,
                use_view_tiles: overview_visible,
                zoom: self.zoom,
                lod: view_lod,
                visible_drc_count,
                visible_antenna_count,
                is_gpu: self.is_gpu_active(),
                cpu_scene_pending,
                cpu_scene_visible,
                cpu_stats_after_paint: false,
                cpu_scene_preview: self.glow_rendering && self.cpu_scene_cache.raster_preview(),
                cpu_scene_held: false,
                cpu_scene_partial: self.cpu_scene_cache.raster_partial(),
                cpu_retained_valid_pixels,
                cpu_retained_validation_ms,
                cpu_history_bytes: self.cpu_scene_cache.history_bytes(),
                cpu_scene_cache_hit: self.cpu_scene_cache.restored(),
                cpu_labels_pending: cpu_scene
                    .as_ref()
                    .is_some_and(|scene| !self.cpu_scene_cache.labels_ready(scene)),
                cpu_scene_build_ms: cpu_scene
                    .as_ref()
                    .map_or(0.0, |scene| scene.build_duration.as_secs_f32() * 1000.0),
                cpu_scene_pipeline_ms: cpu_scene
                    .as_ref()
                    .map_or(0.0, |scene| scene.pipeline_duration.as_secs_f32() * 1000.0),
                cpu_rasterizations: self.cpu_scene_cache.rasterizations(),
                scene_pending: cpu_scene_pending || gpu_scene_pending,
                geometry_drawn_shapes,
                cpu_scene_raster_ms: cpu_scene
                    .as_ref()
                    .map_or(0.0, |scene| scene.raster_duration.as_secs_f32() * 1000.0),
                cpu_label_resolve_ms: cpu_scene
                    .as_ref()
                    .map_or(0.0, |scene| scene.label_duration().as_secs_f32() * 1000.0),
                previous_raster_present_ms: self.cpu_scene_cache.paint_ms(),
            };
            if !(self.glow_rendering
                && !stats.is_gpu
                && self.cpu_scene_cache.record_glow_stats(&painter, &stats))
            {
                record_render_stats(&stats);
            }
            if env_flag_requested(std::env::var(RENDER_STATS_ENV).ok().as_deref()) {
                paint_render_stats_overlay(&painter, canvas, &stats);
            }
        }

        if let Some(point) = hover_world_point {
            hover_status_line_into(
                &mut self.cursor_readout,
                point,
                self.coordinate_unit,
                self.db.design_metadata().dbu_per_micron,
                hover_nearest,
            );
            if self.analysis_tab == AnalysisTab::Map {
                if let Some(heatmap) = &self.active_heatmap {
                    if let Some((row, col)) = heatmap.data.cell_at_world_point(point) {
                        if let Some(val) = heatmap.data.value(row, col) {
                            let _ = std::fmt::Write::write_fmt(
                                &mut self.cursor_readout,
                                format_args!(
                                    " | Heatmap: {} (Row {row}, Col {col})",
                                    format_map_value(val)
                                ),
                            );
                        }
                    }
                }
            }
            painter.text(
                canvas.left_top() + egui::vec2(10.0, 28.0),
                egui::Align2::LEFT_TOP,
                self.status_line_buffer.as_str(),
                egui::FontId::monospace(12.0),
                ecos_text_secondary(),
            );
        }
        if let Some(status) = ruler_status_line(
            &self.ruler_tool.points,
            ruler_preview,
            self.ruler_tool.active,
            self.coordinate_unit,
            self.db.design_metadata().dbu_per_micron,
        ) {
            painter.text(
                canvas.left_top() + egui::vec2(10.0, 46.0),
                egui::Align2::LEFT_TOP,
                status,
                egui::FontId::monospace(12.0),
                ecos_info_text(),
            );
        }
        paint_coordinate_rulers(
            &ruler_painter,
            frame,
            canvas,
            world,
            self.zoom,
            self.pan,
            self.coordinate_unit,
            self.db.design_metadata().dbu_per_micron,
        );

        self.drc_detail_overlay(ui, canvas);
        self.antenna_detail_overlay(ui, canvas);
        self.map_heatmap_overlay(ui, canvas);
        if let Some(map) = minimap_rect {
            self.paint_minimap(ui, map, world, canvas, viewport, visibility_hash);
        }
    }

    fn map_heatmap_popup_rect(&self, canvas: egui::Rect) -> Option<egui::Rect> {
        if !self.map_grid || self.analysis_tab != AnalysisTab::Map {
            return None;
        }
        let heatmap = self.active_heatmap.as_ref()?;
        if heatmap.data.is_instance_power() {
            return Some(crate::power_map::legend_rect(canvas));
        }
        let (popup_size, _) =
            map_heatmap_layout(canvas, heatmap.data.rows(), heatmap.data.columns());
        let min = egui::pos2(
            (canvas.right() - popup_size.x - 12.0).max(canvas.left() + 12.0),
            (canvas.bottom() - popup_size.y - 12.0).max(canvas.top() + 12.0),
        );
        Some(egui::Rect::from_min_size(min, popup_size))
    }

    fn map_heatmap_overlay(&mut self, ui: &mut egui::Ui, canvas: egui::Rect) {
        let Some(popup_rect) = self.map_heatmap_popup_rect(canvas) else {
            return;
        };
        let Some(heatmap) = self.active_heatmap.as_ref() else {
            return;
        };
        if heatmap.data.is_instance_power() {
            if crate::power_map::legend(
                ui.ctx(),
                canvas,
                &heatmap.title,
                &heatmap.data,
                heatmap.colormap_mode,
            ) {
                self.active_heatmap = None;
                self.selected_map_item = None;
            }
            return;
        }
        let title = heatmap.title.clone();
        let rows = heatmap.data.rows();
        let columns = heatmap.data.columns();
        let selected_cell = heatmap.selected_cell;
        let (_, grid_size) = map_heatmap_layout(canvas, rows, columns);
        let mut close_requested = false;
        let mut focus_peak_requested = false;
        let mut clicked_cell = None;
        let mut updated_threshold = None;
        let mut updated_invert = None;
        let ctx = ui.ctx().clone();

        egui::Area::new(egui::Id::new("chip_viewer_map_heatmap_popup"))
            .order(egui::Order::Foreground)
            .fixed_pos(popup_rect.min)
            .show(&ctx, |ui| {
                ui.set_width(popup_rect.width());
                egui::Frame::NONE
                    .fill(ecos_panel())
                    .stroke(egui::Stroke::new(1.0_f32, ecos_accent()))
                    .corner_radius(8)
                    .inner_margin(egui::Margin::same(10))
                    .show(ui, |ui| {
                        ui.set_min_size(popup_rect.size() - egui::vec2(20.0, 20.0));
                        ui.horizontal(|ui| {
                            ui.add(
                                egui::Label::new(
                                    egui::RichText::new(&title)
                                        .strong()
                                        .size(13.0)
                                        .color(ecos_text_primary()),
                                )
                                .truncate(),
                            );
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    if ui
                                        .small_button("×")
                                        .on_hover_text("Close heatmap")
                                        .clicked()
                                    {
                                        close_requested = true;
                                    }
                                },
                            );
                        });
                        ui.label(
                            egui::RichText::new(format!("{rows} rows × {columns} columns"))
                                .small()
                                .color(ecos_text_secondary()),
                        );
                        ui.add_space(2.0);

                        ui.horizontal(|ui| {
                            let side_padding =
                                ((ui.available_width() - grid_size.x) * 0.5).max(0.0);
                            ui.add_space(side_padding);
                            let (grid_rect, response) =
                                ui.allocate_exact_size(grid_size, egui::Sense::click());
                            let painter = ui.painter_at(grid_rect);
                            paint_heatmap_grid(&painter, grid_rect, heatmap);
                            let hovered_cell = response.hover_pos().and_then(|pos| {
                                interactive_heatmap_cell_at(pos, grid_rect, &heatmap.data)
                            });
                            if let Some((row, column)) = hovered_cell {
                                paint_heatmap_cell_outline(
                                    &painter,
                                    grid_rect,
                                    rows,
                                    columns,
                                    row,
                                    column,
                                    egui::Stroke::new(1.5_f32, egui::Color32::WHITE),
                                );
                                if let Some(value) = heatmap.data.value(row, column) {
                                    response.clone().on_hover_text(format!(
                                        "row {row}, column {column}\nvalue {}",
                                        format_map_value(value)
                                    ));
                                }
                            }
                            if response.clicked() {
                                clicked_cell = hovered_cell;
                            }
                        });

                        if let Some((row, column)) = selected_cell {
                            let detail = heatmap.data.value(row, column).map_or_else(
                                || format!("row {row} · column {column}"),
                                |value| {
                                    format!(
                                        "row {row} · column {column} · {}",
                                        format_map_value(value)
                                    )
                                },
                            );
                            ui.label(
                                egui::RichText::new(detail)
                                    .monospace()
                                    .size(11.0)
                                    .color(ecos_info_text()),
                            );
                        } else {
                            ui.label(
                                egui::RichText::new("Select a cell to focus the layout")
                                    .size(11.0)
                                    .color(ecos_text_secondary()),
                            );
                        }
                        let mut new_threshold = heatmap.threshold;
                        let mut new_invert = heatmap.invert_threshold;
                        let (thresh_chg, inv_chg, peak_req) = paint_heatmap_legend(
                            ui,
                            heatmap.data.min(),
                            heatmap.data.max(),
                            heatmap.colormap_mode,
                            &mut new_threshold,
                            &mut new_invert,
                        );
                        if thresh_chg {
                            updated_threshold = Some(new_threshold);
                        }
                        if inv_chg {
                            updated_invert = Some(new_invert);
                        }
                        if peak_req {
                            focus_peak_requested = true;
                        }
                    });
            });

        if let Some(threshold) = updated_threshold {
            if let Some(heatmap) = self.active_heatmap.as_mut() {
                heatmap.set_threshold(threshold);
            }
        }
        if let Some(invert) = updated_invert {
            if let Some(heatmap) = self.active_heatmap.as_mut() {
                heatmap.set_invert_threshold(invert);
            }
        }
        if focus_peak_requested {
            if let Some(heatmap) = self.active_heatmap.as_ref() {
                clicked_cell = heatmap
                    .data
                    .next_peak_cell(heatmap.selected_cell, heatmap.invert_threshold);
            }
        }

        if close_requested {
            self.active_heatmap = None;
            self.selected_map_bbox = None;
            return;
        }
        let Some((row, column)) = clicked_cell else {
            return;
        };
        let bbox = self
            .active_heatmap
            .as_ref()
            .and_then(|heatmap| heatmap.data.bbox(row, column));
        if let Some(heatmap) = self.active_heatmap.as_mut() {
            heatmap.selected_cell = Some((row, column));
        }
        if let Some(bbox) = bbox {
            self.selected_map_bbox = Some(bbox);
            self.pending_focus = Some(PendingFocus {
                bbox: contextual_map_focus_bbox(bbox),
                select_shape_id: None,
                transition: FocusTransition::Animated,
            });
            self.selected = None;
            self.pan_drag.reset();
            ui.ctx().request_repaint();
        } else {
            self.map_item_error = Some(format!(
                "layout.csv has no coordinate mapping for row {row}, column {column}"
            ));
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "The 3D pass consumes the canvas and hit-test results from the shared frame"
    )]
    fn canvas_3d(
        &mut self,
        ui: &mut egui::Ui,
        response: &egui::Response,
        canvas: egui::Rect,
        painter: &egui::Painter,
        pointer_over_layout: bool,
        pointer_over_heatmap: bool,
        drag_started_in_canvas: bool,
        world: Rect32,
    ) {
        if !self.is_gpu_active() {
            painter.text(
                canvas.center(),
                egui::Align2::CENTER_CENTER,
                "3D acceleration unavailable in this environment.\n2D layout rendering remains available.",
                egui::FontId::proportional(14.0),
                ecos_text_secondary(),
            );
            return;
        }

        let cube_rect = direction_cube::interaction_rect(canvas);
        let (pointer_over_cube, pressed_on_cube) = ui.input(|input| {
            (
                input
                    .pointer
                    .hover_pos()
                    .is_some_and(|pos| cube_rect.contains(pos))
                    || response
                        .interact_pointer_pos()
                        .is_some_and(|pos| cube_rect.contains(pos)),
                input
                    .pointer
                    .press_origin()
                    .is_some_and(|pos| cube_rect.contains(pos)),
            )
        });
        let pointer_over_layout = pointer_over_layout && !pointer_over_cube;
        let drag_started_in_canvas = drag_started_in_canvas && !pressed_on_cube;

        self.ensure_3d_view(world, canvas);

        let dt = ui.input(|i| i.stable_dt);
        let animating_3d = self.camera_ctrl_3d.update(dt);
        if animating_3d {
            ui.ctx().request_repaint();
        }

        let current_camera = self.camera_ctrl_3d.current;

        if let Some(focus) = self.pending_focus.take() {
            let r = focus.bbox;
            let aspect = (canvas.width() / canvas.height().max(1.0)).clamp(0.01, 1.0);
            let span = (f64::from(r.hx) - f64::from(r.lx)).hypot(f64::from(r.hy) - f64::from(r.ly))
                as f32
                / aspect;
            let [cx, cy] = world_center_dbu(r);
            self.camera_ctrl_3d
                .focus_xy(cx as f32, cy as f32, span, self.layer_stack.height());
            self.selected = focus.select_shape_id;
            self.pan_drag.reset();
        }

        let pointer_over_zoom_target = !pointer_over_heatmap
            && !pointer_over_cube
            && ui.ctx().input(|input| {
                input
                    .pointer
                    .hover_pos()
                    .is_some_and(|pos| canvas.contains(pos) || response.rect.contains(pos))
            });
        if pointer_over_zoom_target {
            let (scroll_y, pinch_zoom) = ui.ctx().input(|input| {
                let scroll_y = if input.raw_scroll_delta.y.abs() > f32::EPSILON {
                    input.raw_scroll_delta.y
                } else {
                    input.smooth_scroll_delta.y
                };
                (scroll_y, input.zoom_delta())
            });
            if scroll_y.abs() > f32::EPSILON || (pinch_zoom - 1.0).abs() > f32::EPSILON {
                let pivot = ui
                    .ctx()
                    .input(|input| input.pointer.hover_pos())
                    .and_then(|pos| {
                        current_camera.cursor_pivot(
                            [pos.x, pos.y],
                            [canvas.left(), canvas.top()],
                            [canvas.width(), canvas.height()],
                            world,
                            self.layer_stack.height(),
                        )
                    });
                let steps = if scroll_y.abs() > f32::EPSILON {
                    scroll_y / 50.0
                } else {
                    (pinch_zoom - 1.0) * 10.0
                };
                let fine = ui.input(|i| i.modifiers.ctrl || i.modifiers.command);
                self.camera_ctrl_3d.dolly_steps(steps, pivot, fine);
                ui.ctx().input_mut(|input| {
                    input.raw_scroll_delta.y = 0.0;
                    input.smooth_scroll_delta.y = 0.0;
                });
                self.pan_drag.reset();
                ui.ctx().request_repaint();
            }
        }

        let modifier_scale = if ui.input(|i| i.modifiers.shift) {
            0.25
        } else if ui.input(|i| i.modifiers.ctrl || i.modifiers.command) {
            4.0
        } else {
            1.0
        };

        if response.drag_started() && drag_started_in_canvas && !pointer_over_heatmap {
            let mode = if response.drag_started_by(egui::PointerButton::Middle)
                || response.drag_started_by(egui::PointerButton::Secondary)
            {
                Some(CanvasDragMode::Pan)
            } else if response.drag_started_by(egui::PointerButton::Primary) {
                Some(CanvasDragMode::Edit)
            } else {
                None
            };
            if let Some(mode) = mode {
                self.camera_ctrl_3d.start_drag();
                self.pan_drag.start(mode);
            }
        }
        if response.dragged() && !pointer_over_heatmap {
            let delta = response.drag_delta();
            match self.pan_drag.mode() {
                Some(CanvasDragMode::Edit) => {
                    self.camera_ctrl_3d.orbit(delta.x, delta.y, modifier_scale);
                    ui.ctx().request_repaint();
                }
                Some(CanvasDragMode::Pan) => {
                    self.camera_ctrl_3d.pan(delta.x, delta.y, modifier_scale);
                    ui.ctx().request_repaint();
                }
                _ => {}
            }
        }
        if response.drag_stopped() {
            self.camera_ctrl_3d.stop_drag();
            self.pan_drag.reset();
        }

        if response.double_clicked_by(egui::PointerButton::Primary) && pointer_over_layout {
            if let Some(pos) = response.interact_pointer_pos() {
                if let Some(point) = self.hover_world_point_3d(pos, canvas) {
                    let span = (current_camera.distance * 0.35).max(100.0);
                    self.camera_ctrl_3d.focus_xy(
                        point.x as f32,
                        point.y as f32,
                        span,
                        self.layer_stack.height(),
                    );
                    ui.ctx().request_repaint();
                }
            }
        }

        if response.clicked_by(egui::PointerButton::Primary) && pointer_over_layout {
            let query_layer_ids = render_query_layer_ids(&self.layers, self.object_visibility);
            self.selected = response
                .interact_pointer_pos()
                .and_then(|pos| self.pick_shape_at_3d(pos, canvas, world, &query_layer_ids));
        }

        if pointer_over_layout {
            ui.ctx().set_cursor_icon(egui::CursorIcon::Grab);
        }

        let aspect = (canvas.width() / canvas.height().max(1.0)).max(0.2);
        let die_diag = crate::canvas_gpu3d::die_diagonal(world);
        let is_zoomed_out = current_camera.distance >= die_diag * 0.7;
        let ground_viewport =
            current_camera.visible_ground_rect(aspect, self.layer_stack.height(), world);
        let covers_majority = (ground_viewport.hx - ground_viewport.lx)
            >= (world.hx - world.lx) * 2 / 3
            || (ground_viewport.hy - ground_viewport.ly) >= (world.hy - world.ly) * 2 / 3;
        let stable_viewport = if is_zoomed_out || covers_majority {
            world
        } else {
            ground_viewport
        };

        // Overview slabs replace shapes once the camera is far enough out.
        let overview_lod = (self.wires.suppressed_shapes.is_empty()
            && crate::canvas_gpu3d::use_overview_slabs(current_camera, world))
        .then(|| crate::canvas_gpu3d::overview_lod_level(current_camera, world));
        let pixels_per_point = ui.ctx().pixels_per_point();

        let scene = self.gpu_3d_scene(ui.ctx(), world, stable_viewport, overview_lod);
        let drawn = scene.as_ref().map_or(0, |(_, instances)| instances.len());

        // Moving vs settled state tracking
        let is_camera_moving = animating_3d
            || self.pan_drag.mode().is_some()
            || self.perf_3d.last_camera.is_some_and(|last| {
                (last.yaw - current_camera.yaw).abs() > 1e-4
                    || (last.pitch - current_camera.pitch).abs() > 1e-4
                    || (last.distance - current_camera.distance).abs() > 1e-2
                    || (last.target.x - current_camera.target.x).abs() > 1e-2
                    || (last.target.y - current_camera.target.y).abs() > 1e-2
            });
        self.perf_3d.last_camera = Some(current_camera);

        if is_camera_moving {
            ui.ctx().request_repaint();
        }

        if !self.is_gpu_active() {
            painter.text(
                canvas.center(),
                egui::Align2::CENTER_CENTER,
                "3D view requires hardware acceleration or GPU canvas (running in CPU fallback mode)",
                egui::FontId::proportional(14.0),
                ecos_text_secondary(),
            );
        } else {
            let target_w = ((canvas.width() * pixels_per_point).round() as u32).max(1);
            let target_h = ((canvas.height() * pixels_per_point).round() as u32).max(1);
            let bg = self.color_theme.background_rgba();
            let z_cut_dbu = if self.z_cut_ratio_3d > 0.001 {
                (self.layer_stack.height() * (1.0 - self.z_cut_ratio_3d)).max(1.0)
            } else {
                1.0e9
            };
            let elapsed_time = self.start_time.elapsed().as_secs_f32();
            if is_camera_moving {
                ui.ctx().request_repaint();
            }
            let instances_key = {
                use std::hash::{Hash, Hasher};
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                base_key.hash(&mut hasher);
                (instances.as_ptr() as usize).hash(&mut hasher);
                instances.len().hash(&mut hasher);
                hasher.finish()
            };
            let target_format = self
                .gpu_canvas
                .as_ref()
                .map(|g| g.target_format)
                .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb);
            let callback = crate::canvas_gpu3d::CanvasGpu3dCallback::<false> {
                uniform: crate::canvas_gpu3d::CanvasUniform3d::from_camera(
                    current_camera,
                    aspect,
                    bg,
                    self.show_3d_grid,
                    true,
                    z_cut_dbu,
                    self.shading_style_3d,
                    self.lighting_preset_3d,
                    elapsed_time,
                ),
                instances,
                instances_key,
                target_pixels: [target_w, target_h],
                target_format,
            };
            ui.painter()
                .add(egui_wgpu::Callback::new_paint_callback(canvas, callback));
        }

        self.status_line_buffer.clear();
        use std::fmt::Write as _;
        let _ = write!(
            self.status_line_buffer,
            "3D  {}/{} {}  yaw {:.0}°  pitch {:.0}°  z×{:.1}",
            drawn,
            crate::canvas_gpu3d::MAX_3D_INSTANCES,
            if using_overview_tiles {
                "tiles"
            } else {
                "shapes"
            },
            current_camera.yaw.to_degrees(),
            current_camera.pitch.to_degrees(),
            current_camera.z_scale
        );
        painter.text(
            canvas.left_top() + egui::vec2(10.0, 10.0),
            egui::Align2::LEFT_TOP,
            self.status_line_buffer.as_str(),
            egui::FontId::proportional(13.0),
            ecos_text_secondary(),
        );
        self.paint_reload_indicator(ui, painter, canvas);

        if let Some(pos) = ui
            .ctx()
            .input(|input| input.pointer.hover_pos())
            .filter(|_| pointer_over_layout)
        {
            if let Some(point) = self.hover_world_point_3d(pos, canvas) {
                self.status_line_buffer.clear();
                hover_status_line_into(
                    &mut self.status_line_buffer,
                    point,
                    self.coordinate_unit,
                    self.db.design_metadata().dbu_per_micron,
                    None,
                );
                painter.text(
                    canvas.left_top() + egui::vec2(10.0, 28.0),
                    egui::Align2::LEFT_TOP,
                    self.status_line_buffer.as_str(),
                    egui::FontId::monospace(12.0),
                    ecos_text_secondary(),
                );
            }
        }

        if let Some(start) = self.loading_3d_start {
            let elapsed = start.elapsed().as_secs_f32();
            const ANIM_DURATION: f32 = 0.70;
            if elapsed < ANIM_DURATION {
                ui.ctx().request_repaint();
                let alpha = if elapsed < 0.12 {
                    elapsed / 0.12
                } else if elapsed > 0.48 {
                    ((ANIM_DURATION - elapsed) / 0.22).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let pill_w = 236.0;
                let pill_h = 36.0;
                let center = egui::pos2(canvas.center().x, canvas.top() + 38.0);
                let pill_rect = egui::Rect::from_center_size(center, egui::vec2(pill_w, pill_h));

                let bg_color =
                    egui::Color32::from_rgba_unmultiplied(18, 22, 28, (235.0 * alpha) as u8);
                let stroke_color =
                    egui::Color32::from_rgba_unmultiplied(0, 180, 255, (220.0 * alpha) as u8);
                painter.rect_filled(pill_rect, 18.0_f32, bg_color);
                painter.rect_stroke(
                    pill_rect,
                    18.0_f32,
                    egui::Stroke::new(1.5_f32, stroke_color),
                    egui::StrokeKind::Inside,
                );

                let spinner_center = egui::pos2(pill_rect.left() + 22.0, pill_rect.center().y);
                let spin_angle = elapsed * 9.0;
                let radius = 7.5;
                let num_segments = 16;
                let points: Vec<egui::Pos2> = (0..=num_segments)
                    .map(|i| {
                        let a = spin_angle
                            + (i as f32 / num_segments as f32) * std::f32::consts::PI * 1.5;
                        egui::pos2(
                            spinner_center.x + radius * a.cos(),
                            spinner_center.y + radius * a.sin(),
                        )
                    })
                    .collect();
                painter.add(egui::Shape::line(
                    points,
                    egui::Stroke::new(
                        2.0_f32,
                        egui::Color32::from_rgba_unmultiplied(0, 220, 255, (255.0 * alpha) as u8),
                    ),
                ));

                let text_color =
                    egui::Color32::from_rgba_unmultiplied(240, 245, 255, (240.0 * alpha) as u8);
                painter.text(
                    egui::pos2(pill_rect.left() + 38.0, pill_rect.center().y),
                    egui::Align2::LEFT_CENTER,
                    "Pre-rendering Full 3D Stack...",
                    egui::FontId::proportional(13.0),
                    text_color,
                );
            } else {
                self.loading_3d_start = None;
            }
        }

        self.canvas_info_overlay(ui, canvas);
        self.drc_detail_overlay(ui, canvas);
        self.antenna_detail_overlay(ui, canvas);
        self.map_heatmap_overlay(ui, canvas);
        self.direction_cube_3d_overlay(ui, canvas, painter);
    }

    fn direction_cube_3d_overlay(
        &mut self,
        ui: &mut egui::Ui,
        canvas: egui::Rect,
        painter: &egui::Painter,
    ) {
        let center = egui::pos2(canvas.right() - 56.0, canvas.top() + 56.0);
        let radius = 22.0_f32;

        let yaw = self.camera_ctrl_3d.current.yaw;
        let pitch = self.camera_ctrl_3d.current.pitch;
        let cos_y = yaw.cos();
        let sin_y = yaw.sin();
        let cos_p = pitch.cos();
        let sin_p = pitch.sin();

        // Camera basis vectors
        let forward = [-cos_p * cos_y, -cos_p * sin_y, -sin_p];
        let right = [-sin_y, cos_y, 0.0];
        let up = [-sin_p * cos_y, -sin_p * sin_y, cos_p];

        let project = |v: [f32; 3]| -> (egui::Pos2, f32) {
            let dot_r = v[0] * right[0] + v[1] * right[1] + v[2] * right[2];
            let dot_u = v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
            let dot_f = v[0] * forward[0] + v[1] * forward[1] + v[2] * forward[2];
            (
                egui::pos2(center.x + radius * dot_r, center.y - radius * dot_u),
                -dot_f,
            )
        };

        // Draw backdrop circle
        painter.circle_filled(
            center,
            radius * 1.75,
            egui::Color32::from_rgba_unmultiplied(16, 20, 26, 180),
        );
        painter.circle_stroke(
            center,
            radius * 1.75,
            egui::Stroke::new(1.0, egui::Color32::from_rgba_unmultiplied(60, 80, 110, 140)),
        );

        struct CubeFaceDef {
            normal: [f32; 3],
            label: &'static str,
            accent: egui::Color32,
            target_yaw: f32,
            target_pitch: f32,
            verts: [[f32; 3]; 4],
        }

        let faces = [
            CubeFaceDef {
                normal: [0.0, 0.0, 1.0],
                label: "TOP",
                accent: egui::Color32::from_rgb(0, 220, 255),
                target_yaw: -std::f32::consts::FRAC_PI_2,
                target_pitch: std::f32::consts::FRAC_PI_2 * 0.98,
                verts: [
                    [-1.0, -1.0, 1.0],
                    [1.0, -1.0, 1.0],
                    [1.0, 1.0, 1.0],
                    [-1.0, 1.0, 1.0],
                ],
            },
            CubeFaceDef {
                normal: [0.0, -1.0, 0.0],
                label: "FRONT",
                accent: egui::Color32::from_rgb(80, 220, 140),
                target_yaw: -std::f32::consts::FRAC_PI_2,
                target_pitch: 0.08,
                verts: [
                    [-1.0, -1.0, -1.0],
                    [1.0, -1.0, -1.0],
                    [1.0, -1.0, 1.0],
                    [-1.0, -1.0, 1.0],
                ],
            },
            CubeFaceDef {
                normal: [1.0, 0.0, 0.0],
                label: "RIGHT",
                accent: egui::Color32::from_rgb(255, 180, 60),
                target_yaw: std::f32::consts::PI,
                target_pitch: 0.08,
                verts: [
                    [1.0, -1.0, -1.0],
                    [1.0, 1.0, -1.0],
                    [1.0, 1.0, 1.0],
                    [1.0, -1.0, 1.0],
                ],
            },
            CubeFaceDef {
                normal: [0.0, 1.0, 0.0],
                label: "BACK",
                accent: egui::Color32::from_rgb(170, 130, 240),
                target_yaw: std::f32::consts::FRAC_PI_2,
                target_pitch: 0.08,
                verts: [
                    [-1.0, 1.0, -1.0],
                    [-1.0, 1.0, 1.0],
                    [1.0, 1.0, 1.0],
                    [1.0, 1.0, -1.0],
                ],
            },
            CubeFaceDef {
                normal: [-1.0, 0.0, 0.0],
                label: "LEFT",
                accent: egui::Color32::from_rgb(255, 100, 140),
                target_yaw: 0.0,
                target_pitch: 0.08,
                verts: [
                    [-1.0, -1.0, -1.0],
                    [-1.0, -1.0, 1.0],
                    [-1.0, 1.0, 1.0],
                    [-1.0, 1.0, -1.0],
                ],
            },
            CubeFaceDef {
                normal: [0.0, 0.0, -1.0],
                label: "BOT",
                accent: egui::Color32::from_rgb(120, 140, 160),
                target_yaw: -std::f32::consts::FRAC_PI_2,
                target_pitch: 0.08,
                verts: [
                    [-1.0, -1.0, -1.0],
                    [-1.0, 1.0, -1.0],
                    [1.0, 1.0, -1.0],
                    [1.0, -1.0, -1.0],
                ],
            },
        ];

        let pointer_pos = ui.ctx().input(|input| input.pointer.hover_pos());
        let pointer_clicked = ui.ctx().input(|input| input.pointer.primary_clicked());

        let point_in_quad = |p: egui::Pos2, quad: &[egui::Pos2; 4]| -> bool {
            let mut signs = [false, false];
            for i in 0..4 {
                let p1 = quad[i];
                let p2 = quad[(i + 1) % 4];
                let cross = (p2.x - p1.x) * (p.y - p1.y) - (p2.y - p1.y) * (p.x - p1.x);
                if cross.abs() > 1e-4 {
                    if cross > 0.0 {
                        signs[0] = true;
                    } else {
                        signs[1] = true;
                    }
                }
            }
            !(signs[0] && signs[1])
        };

        if let Some((instances_key, instances)) = scene {
            let target_w = ((canvas.width() * pixels_per_point).round() as u32).max(1);
            let target_h = ((canvas.height() * pixels_per_point).round() as u32).max(1);
            let bg = self.color_theme.background_rgba();
            let slice = self.slice_bounds_3d(world);
            let elapsed_time = self.start_time.elapsed().as_secs_f32();
            if is_camera_moving {
                ui.ctx().request_repaint();
            }
            let target_format = self
                .gpu_canvas
                .as_ref()
                .map(|g| g.target_format)
                .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb);
            let mut uniform = crate::canvas_gpu3d::CanvasUniform3d::from_camera(
                current_camera,
                aspect,
                bg,
                self.show_3d_grid,
                true,
                slice,
                self.shading_style_3d,
                self.lighting_preset_3d,
                elapsed_time,
            );
            if self.object_visibility.allows_view_tiles()
                && self.selected.is_none()
                && self.highlighted.is_empty()
            {
                uniform.render_flags |= crate::canvas_gpu3d::SHOW_OVERVIEW_TILES;
            }
            uniform.layer_visibility_mask = gpu_layers::GpuLayerVisibility::new(&self.layers).mask;
            uniform.object_visibility_mask = self.object_visibility.gpu_visibility_mask();
            let callback = crate::canvas_gpu3d::CanvasGpu3dCallback::<false> {
                uniform,
                overlay: self.gpu_3d_overlay(),
                instances,
                instances_key,
                target_pixels: [target_w, target_h],
                target_format,
            };
            ui.painter()
                .add(egui_wgpu::Callback::new_paint_callback(canvas, callback));
        }

        if self.show_debug_hud {
            self.status_line_buffer.clear();
            use std::fmt::Write as _;
            let _ = write!(
                self.status_line_buffer,
                "3D  {}/{} {}  yaw {:.0}°  pitch {:.0}°  z×{:.1}",
                drawn,
                crate::canvas_gpu3d::MAX_3D_INSTANCES,
                if overview_lod.is_some() {
                    "tiles"
                } else {
                    "shapes"
                },
                current_camera.yaw.to_degrees(),
                current_camera.pitch.to_degrees(),
                current_camera.z_scale
            );
            painter.text(
                canvas.left_top() + egui::vec2(10.0, 10.0),
                egui::Align2::LEFT_TOP,
                &self.status_line_buffer,
                egui::FontId::monospace(12.0),
                ecos_text_secondary(),
            );
        }
        self.paint_reload_indicator(ui, painter, canvas);

        if let Some(pos) = ui
            .ctx()
            .input(|input| input.pointer.hover_pos())
            .filter(|_| pointer_over_layout)
        {
            if let Some(point) = self.hover_world_point_3d(pos, canvas) {
                hover_status_line_into(
                    &mut self.cursor_readout,
                    point,
                    self.coordinate_unit,
                    self.db.snapshot().manifest().dbu_per_micron,
                    None,
                );
            }
        }

        if self.gpu_3d_worker.is_pending() {
            ui.ctx().request_repaint_after(Duration::from_millis(16));
            painter.text(
                canvas.center_top() + egui::vec2(0.0, 28.0),
                egui::Align2::CENTER_TOP,
                "Building 3D geometry…",
                egui::FontId::proportional(13.0),
                ecos_text_secondary(),
            );
        } else if self.gpu_3d_worker.stopped() {
            painter.text(
                canvas.center(),
                egui::Align2::CENTER_CENTER,
                "3D geometry worker stopped.",
                egui::FontId::proportional(13.0),
                ecos_text_secondary(),
            );
        }

        self.drc_detail_overlay(ui, canvas);
        self.antenna_detail_overlay(ui, canvas);
        self.map_heatmap_overlay(ui, canvas);
        direction_cube::paint(&mut self.camera_ctrl_3d, ui, canvas, painter);
    }

    fn handle_macro_placement_keyboard_shortcuts(&mut self, ui: &egui::Ui) {
        if !self.macro_edit_idle() {
            return;
        }
        let Some(staging) = self.macro_staging.as_ref() else {
            return;
        };
        if staging.selection.is_empty() {
            return;
        }
        let multiple = staging.selected_placed_count() >= 2;
        let dbu_per_micron = self
            .db
            .design_metadata()
            .dbu_per_micron
            .unwrap_or(1000)
            .max(1);
        let preferences = self.macro_toolbox_preferences.clone();
        let shift_held = ui.input(|input| input.modifiers.shift);
        let command = egui::Modifiers::COMMAND;
        let command_shift = command | egui::Modifiers::SHIFT;

        // Check the more specific Cmd/Ctrl+Shift shortcuts before plain
        // Cmd/Ctrl+Arrow, because egui matches shortcuts logically and would
        // otherwise let the nudge mapping consume the alignment chord.
        if shift_held && multiple {
            for (key, axis, edge) in [
                (egui::Key::ArrowLeft, AlignAxis::X, AlignEdge::Min),
                (egui::Key::ArrowRight, AlignAxis::X, AlignEdge::Max),
                (egui::Key::ArrowUp, AlignAxis::Y, AlignEdge::Max),
                (egui::Key::ArrowDown, AlignAxis::Y, AlignEdge::Min),
            ] {
                if ui.input_mut(|input| input.consume_key(command_shift, key)) {
                    self.run_macro_op(&MacroOp::Align {
                        axis,
                        edge,
                        reference: preferences.align_reference,
                    });
                }
            }
            if ui.input_mut(|input| input.consume_key(command_shift, egui::Key::C)) {
                self.run_macro_op(&MacroOp::Align {
                    axis: AlignAxis::X,
                    edge: AlignEdge::Center,
                    reference: preferences.align_reference,
                });
            }
            if ui.input_mut(|input| input.consume_key(command_shift, egui::Key::M)) {
                self.run_macro_op(&MacroOp::Align {
                    axis: AlignAxis::Y,
                    edge: AlignEdge::Center,
                    reference: preferences.align_reference,
                });
            }
        }

        if shift_held {
            return;
        }

        let distance = crate::macro_toolbar::microns_to_dbu(preferences.shift_um, dbu_per_micron);
        for (key, direction) in [
            (egui::Key::ArrowLeft, ShiftDirection::Left),
            (egui::Key::ArrowRight, ShiftDirection::Right),
            (egui::Key::ArrowUp, ShiftDirection::Up),
            (egui::Key::ArrowDown, ShiftDirection::Down),
        ] {
            if ui.input_mut(|input| input.consume_key(command, key)) {
                self.run_macro_op(&MacroOp::Shift {
                    direction,
                    distance_dbu: distance,
                });
            }
        }
        if ui.input_mut(|input| input.consume_key(command, egui::Key::OpenBracket)) {
            self.run_macro_op(&MacroOp::Transform {
                transform: MacroTransform::RotateCounterClockwise,
                keep_relative: preferences.keep_relative,
            });
        }
        if ui.input_mut(|input| input.consume_key(command, egui::Key::CloseBracket)) {
            self.run_macro_op(&MacroOp::Transform {
                transform: MacroTransform::RotateClockwise,
                keep_relative: preferences.keep_relative,
            });
        }
    }

    fn handle_canvas_keyboard_shortcuts(
        &mut self,
        ui: &mut egui::Ui,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        if self.go_to_is_open() {
            if ui.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Escape)) {
                self.close_go_to(ui.ctx());
            }
            return;
        }
        if self.shortcuts_overlay_visible
            && ui.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Escape))
        {
            self.shortcuts_overlay_visible = false;
            return;
        }
        self.minimap_shortcut(ui);
        self.focus_coordinate_target(ui, world, canvas);
        self.poll_timing_violation_step(ui.ctx());
        if navigation::plain_shortcut(ui, egui::Key::G) {
            self.open_go_to();
            return;
        }
        if navigation::plain_shortcut(ui, egui::Key::C) {
            self.copy_cursor_coordinate(ui, world, canvas);
        }
        self.handle_violation_shortcut(ui);
        if !navigation::text_input_focused(ui.ctx()) {
            self.handle_macro_history_shortcuts(ui);
            self.handle_macro_placement_keyboard_shortcuts(ui);
            if ui.input(|input| input.key_pressed(egui::Key::Escape)) {
                if self.ruler_tool.enabled {
                    self.ruler_tool.cancel();
                } else if self.selected.is_some()
                    || !self.highlighted.is_empty()
                    || self.search_worker.is_pending()
                    || self
                        .macro_staging
                        .as_ref()
                        .is_some_and(|staging| !staging.selection.is_empty())
                    || self.selected_drc.is_some()
                    || self.selected_antenna.is_some()
                    || self.selected_lvs_group.is_some()
                    || self.show_all_lvs
                    || self.selected_map_bbox.is_some()
                {
                    self.selected = None;
                    self.net_selection.clear_highlight();
                    self.cancel_search();
                    self.highlighted.clear();
                    self.clock_tree_overlay.clear();
                    self.selected_drc = None;
                    self.selected_antenna = None;
                    self.selected_lvs_group = None;
                    self.show_all_lvs = false;
                    self.selected_map_bbox = None;
                    if let Some(staging) = self.macro_staging.as_mut() {
                        staging.selection.clear();
                    }
                }
                self.macro_interaction = None;
                self.pan_drag.reset();
            }
            if ui.input(|input| input.key_pressed(egui::Key::Q)) {
                if self.view_mode == ViewMode::TwoD {
                    self.switch_to_3d_mode();
                } else {
                    self.switch_to_2d_mode();
                }
            }
            if ui.input(|input| {
                input.key_pressed(egui::Key::F) || input.key_pressed(egui::Key::Home)
            }) || navigation::plain_shortcut(ui, egui::Key::Num0)
            {
                self.focus_animation = None;
                if self.view_mode == ViewMode::ThreeD {
                    let aspect = (canvas.width() / canvas.height().max(1.0)).max(0.2);
                    self.camera_ctrl_3d.fit_world_with_aspect(
                        crate::camera3d::Vec3::new(world.lx as f32, world.ly as f32, 0.0),
                        crate::camera3d::Vec3::new(world.hx as f32, world.hy as f32, 0.0),
                        self.layer_stack.height(),
                        aspect,
                    );
                    self.camera_ctrl_3d.snap_to_target();
                    self.view3d_fitted = true;
                } else {
                    self.zoom = 1.0;
                    self.pan = egui::Vec2::ZERO;
                }
                self.pan_drag.reset();
            }
            if self.view_mode == ViewMode::ThreeD {
                if ui.input(|input| {
                    input.key_pressed(egui::Key::Num1) || input.key_pressed(egui::Key::T)
                }) {
                    self.camera_ctrl_3d.set_top();
                }
                if ui.input(|input| {
                    input.key_pressed(egui::Key::Num2) || input.key_pressed(egui::Key::I)
                }) {
                    self.camera_ctrl_3d.set_iso();
                }
                if ui.input(|input| input.key_pressed(egui::Key::Num3)) {
                    self.camera_ctrl_3d.set_front();
                }
            }
            if self.view_mode == ViewMode::ThreeD
                && ui.input_mut(|input| {
                    input.modifiers == egui::Modifiers::SHIFT
                        && input.consume_key(egui::Modifiers::SHIFT, egui::Key::G)
                })
            {
                self.show_3d_grid = !self.show_3d_grid;
            }
            if self.active_heatmap.is_some() && ui.input(|input| input.key_pressed(egui::Key::H)) {
                self.active_heatmap = None;
                self.selected_map_bbox = None;
            }
            if let Some(step) = match_browser::Step::shortcut(ui, egui::Key::F3) {
                self.step_query_match(step);
            }
            if matches!(self.analysis_tab, AnalysisTab::Drc | AnalysisTab::Antenna) {
                if let Some(step) = match_browser::Step::shortcut(ui, egui::Key::N) {
                    self.step_violation(step);
                }
            } else if ui.input(|input| input.key_pressed(egui::Key::N)) {
                let shift = ui.input(|input| input.modifiers.shift);
                if let Some(heatmap) = self.active_heatmap.as_ref() {
                    let clicked_cell = if shift {
                        let peaks = heatmap.data.top_peaks(heatmap.invert_threshold);
                        if !peaks.is_empty() {
                            let curr = heatmap.selected_cell.unwrap_or(peaks[0]);
                            if let Some(idx) = peaks.iter().position(|&p| p == curr) {
                                let prev_idx = if idx == 0 { peaks.len() - 1 } else { idx - 1 };
                                Some(peaks[prev_idx])
                            } else {
                                Some(peaks[0])
                            }
                        } else {
                            None
                        }
                    } else {
                        heatmap
                            .data
                            .next_peak_cell(heatmap.selected_cell, heatmap.invert_threshold)
                    };
                    if let Some((row, column)) = clicked_cell {
                        let bbox = heatmap.data.bbox(row, column);
                        if let Some(heatmap) = self.active_heatmap.as_mut() {
                            heatmap.selected_cell = Some((row, column));
                        }
                        if let Some(bbox) = bbox {
                            let contextual = contextual_map_focus_bbox(bbox);
                            self.selected_map_bbox = Some(bbox);
                            if self.view_mode == ViewMode::ThreeD {
                                let span =
                                    ((bbox.hx - bbox.lx).max(bbox.hy - bbox.ly) as f32).max(1.0);
                                self.camera_ctrl_3d.focus_xy(
                                    (bbox.lx + bbox.hx) as f32 * 0.5,
                                    (bbox.ly + bbox.hy) as f32 * 0.5,
                                    span,
                                    self.layer_stack.height(),
                                );
                            } else {
                                self.pending_focus = Some(PendingFocus {
                                    bbox: contextual,
                                    select_shape_id: None,
                                    transition: FocusTransition::Animated,
                                });
                            }
                        }
                    }
                }
            }
            let command_held = ui.input(|input| input.modifiers.command);
            let opacity_shortcut = ui.input(|input| input.modifiers == egui::Modifiers::SHIFT);
            if opacity_shortcut && ui.input(|input| input.key_pressed(egui::Key::OpenBracket)) {
                if let Some(heatmap) = self.active_heatmap.as_mut() {
                    heatmap.opacity = (heatmap.opacity - 0.05).max(0.05);
                }
            }
            if opacity_shortcut && ui.input(|input| input.key_pressed(egui::Key::CloseBracket)) {
                if let Some(heatmap) = self.active_heatmap.as_mut() {
                    heatmap.opacity = (heatmap.opacity + 0.05).min(1.0);
                }
            }
            if !command_held && ui.input(|input| input.key_pressed(egui::Key::ArrowLeft)) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.move_pivot(-1.0, 0.0);
                } else {
                    self.pan.x += canvas.width() * 0.10;
                }
            }
            if !command_held && ui.input(|input| input.key_pressed(egui::Key::ArrowRight)) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.move_pivot(1.0, 0.0);
                } else {
                    self.pan.x -= canvas.width() * 0.10;
                }
            }
            if !command_held && ui.input(|input| input.key_pressed(egui::Key::ArrowUp)) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.move_pivot(0.0, 1.0);
                } else {
                    self.pan.y += canvas.height() * 0.10;
                }
            }
            if !command_held && ui.input(|input| input.key_pressed(egui::Key::ArrowDown)) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.move_pivot(0.0, -1.0);
                } else {
                    self.pan.y -= canvas.height() * 0.10;
                }
            }
            if ui.input(|input| input.key_pressed(egui::Key::Z)) {
                if let Some(shape_id) = self.selected {
                    if let Some(shape) = self.db.find_shape(shape_id) {
                        if self.view_mode == ViewMode::ThreeD {
                            let bbox = shape.bbox;
                            let span = ((bbox.hx - bbox.lx).max(bbox.hy - bbox.ly) as f32).max(1.0);
                            self.camera_ctrl_3d.focus_xy(
                                (bbox.lx + bbox.hx) as f32 * 0.5,
                                (bbox.ly + bbox.hy) as f32 * 0.5,
                                span * 3.0,
                                self.layer_stack.height(),
                            );
                        } else {
                            self.pending_focus = Some(PendingFocus {
                                bbox: shape.bbox,
                                select_shape_id: Some(shape_id),
                                transition: FocusTransition::Animated,
                            });
                        }
                    }
                } else if let Some(bbox) = self.selected_map_bbox {
                    if self.view_mode == ViewMode::ThreeD {
                        let span = ((bbox.hx - bbox.lx).max(bbox.hy - bbox.ly) as f32).max(1.0);
                        self.camera_ctrl_3d.focus_xy(
                            (bbox.lx + bbox.hx) as f32 * 0.5,
                            (bbox.ly + bbox.hy) as f32 * 0.5,
                            span * 2.0,
                            self.layer_stack.height(),
                        );
                    } else {
                        self.pending_focus = Some(PendingFocus {
                            bbox: contextual_map_focus_bbox(bbox),
                            select_shape_id: None,
                            transition: FocusTransition::Animated,
                        });
                    }
                } else if let Some(drc_id) = self.selected_drc {
                    if let Some(violation) = self
                        .drc_overlay
                        .as_ref()
                        .and_then(|overlay| overlay.violations.iter().find(|v| v.id == drc_id))
                    {
                        self.focus_selected_violation(violation.bbox);
                    }
                } else if let Some(antenna_id) = self.selected_antenna {
                    if let Some(violation) = self
                        .antenna_overlay
                        .as_ref()
                        .and_then(|overlay| overlay.violations.iter().find(|v| v.id == antenna_id))
                    {
                        self.focus_selected_violation(violation.bbox);
                    }
                } else if !self.highlighted.is_empty() {
                    self.focus_highlighted_shapes();
                }
            }
            if ui.input(|input| input.key_pressed(egui::Key::K) || input.key_pressed(egui::Key::R))
            {
                self.ruler_tool.toggle();
                self.pan_drag.reset();
            }
            if (self.analysis_tab == AnalysisTab::Map || self.active_heatmap.is_some())
                && ui.input(|input| input.key_pressed(egui::Key::Space))
            {
                self.toggle_previous_map_item();
            }
            if ui.input(|input| {
                input.key_pressed(egui::Key::Questionmark) || input.key_pressed(egui::Key::F1)
            }) {
                self.shortcuts_overlay_visible = !self.shortcuts_overlay_visible;
            }
            if ui.input(|input| {
                input.key_pressed(egui::Key::Plus) || input.key_pressed(egui::Key::Equals)
            }) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.dolly_steps(1.0, None, false);
                } else {
                    let center = canvas.center();
                    let (new_zoom, new_pan) =
                        zoom_at_screen_pos(world, canvas, self.zoom, self.pan, 1.25, center);
                    self.zoom = new_zoom;
                    self.pan = new_pan;
                }
            }
            if ui.input(|input| input.key_pressed(egui::Key::Minus)) {
                if self.view_mode == ViewMode::ThreeD {
                    self.camera_ctrl_3d.dolly_steps(-1.0, None, false);
                } else {
                    let center = canvas.center();
                    let (new_zoom, new_pan) =
                        zoom_at_screen_pos(world, canvas, self.zoom, self.pan, 0.8, center);
                    self.zoom = new_zoom;
                    self.pan = new_pan;
                }
            }
        }
    }

    pub(super) fn handle_search_shortcut(&mut self, ui: &egui::Ui, panels: &mut SidePanels) {
        let allow_slash = !ui.ctx().wants_keyboard_input();
        if ui.input_mut(|input| {
            input.consume_key(egui::Modifiers::COMMAND, egui::Key::F)
                || input.consume_key(egui::Modifiers::CTRL, egui::Key::F)
                || (allow_slash && input.consume_key(egui::Modifiers::NONE, egui::Key::Slash))
        }) {
            panels.left_collapsed = false;
            self.left_dock_tab = Some(LeftDockTab::Query);
            self.query_input_mode = QueryInputMode::Search;
            self.focus_query_input = true;
        }
    }

    fn focus_selected_violation(&mut self, bbox: Rect32) {
        if self.view_mode == ViewMode::ThreeD {
            let width = i64::from(bbox.hx) - i64::from(bbox.lx);
            let height = i64::from(bbox.hy) - i64::from(bbox.ly);
            self.camera_ctrl_3d.focus_xy(
                (bbox.lx as f32 + bbox.hx as f32) * 0.5,
                (bbox.ly as f32 + bbox.hy as f32) * 0.5,
                width.max(height).max(1) as f32 * 3.0,
                self.layer_stack.height(),
            );
        } else {
            self.pending_focus = Some(PendingFocus {
                bbox: contextual_map_focus_bbox(bbox),
                select_shape_id: None,
                transition: FocusTransition::Animated,
            });
        }
    }

    fn switch_to_3d_mode(&mut self) {
        if self.is_gpu_active() && self.view_mode != ViewMode::ThreeD {
            self.visibility_2d = Some(Visibility2d {
                layers: self
                    .layers
                    .iter()
                    .map(|layer| (layer.layer_id, layer.visible))
                    .collect(),
                objects: self.object_visibility,
                object_solo: self.object_solo.take(),
                solo: self.layer_panel.solo.take(),
            });
            self.view_mode = ViewMode::ThreeD;
            self.pan_drag.reset();
            self.focus_animation = None;
            self.view3d_fitted = false;
            self.object_visibility.set_all_visible(true);
            self.apply_object_visibility();
            set_layer_visibility(&mut self.layers, true);
            self.gpu_3d_worker.reset();
        }
    }

    fn switch_to_2d_mode(&mut self) {
        if self.view_mode != ViewMode::TwoD {
            self.view_mode = ViewMode::TwoD;
            if let Some(visibility) = self.visibility_2d.take() {
                for layer in &mut self.layers {
                    layer.visible = visibility
                        .layers
                        .get(&layer.layer_id)
                        .copied()
                        .unwrap_or(false);
                }
                self.layer_panel.solo = visibility.solo;
                self.object_visibility = visibility.objects;
                self.object_solo = visibility.object_solo;
                self.apply_object_visibility();
            }
            self.pan_drag.reset();
            self.focus_animation = None;
            self.gpu_3d_worker.reset();
        }
    }

    fn ensure_3d_view(&mut self, world: Rect32, canvas: egui::Rect) {
        self.rebuild_layer_stack();
        if !self.view3d_bootstrapped {
            self.view3d_bootstrapped = true;
            if visible_layer_count(&self.layers) == 0 {
                set_layer_visibility(&mut self.layers, true);
            }
            self.object_visibility.set_all_visible(true);
            self.apply_object_visibility();
        }
        if !self.view3d_fitted {
            let aspect = (canvas.width() / canvas.height().max(1.0)).max(0.2);
            self.camera_ctrl_3d.fit_world_with_aspect(
                crate::camera3d::Vec3::new(world.lx as f32, world.ly as f32, 0.0),
                crate::camera3d::Vec3::new(world.hx as f32, world.hy as f32, 0.0),
                self.layer_stack.height(),
                aspect,
            );
            self.camera_ctrl_3d.snap_to_target();
            self.view3d_fitted = true;
        }

        self.visit_3d_instance_geometry(world, viewport, layer_index, |shape| {
            if prepared.len() < total_budget {
                prepared.push(shape);
            }
        });
        let mut instances =
            crate::canvas_gpu3d::build_gpu_instances_3d_with_flags(prepared.into_iter());
        instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
        instances
    }

    pub(super) fn rebuild_layer_stack(&mut self) {
        let mut entries: Vec<(LayerId, LayerRole, u32)> = self
            .layers
            .iter()
            .map(|layer| {
                (
                    layer.layer_id,
                    LayerRole::from_metadata(&layer.name, &layer.layer_type),
                    layer.order,
                )
            })
            .collect();
        if !entries
            .iter()
            .any(|(layer_id, _, _)| *layer_id == LAYOUT_GEOMETRY_LAYER)
        {
            entries.push((LAYOUT_GEOMETRY_LAYER, LayerRole::Overlap, 0));
        }
        self.layer_stack = chip_display::heuristic_layer_stack(entries);
    }

    fn hover_world_point_3d(&self, pos: egui::Pos2, canvas: egui::Rect) -> Option<Point32> {
        let ray = self.camera_ctrl_3d.current.ray_from_screen(
            [pos.x, pos.y],
            [canvas.left(), canvas.top()],
            [canvas.width(), canvas.height()],
        )?;
        let hit = ray.intersect_z_plane(0.0)?;
        Some(Point32 {
            x: hit.x.round() as i32,
            y: hit.y.round() as i32,
        })
    }

    fn should_use_view_tiles(
        &mut self,
        viewport: Rect32,
        world: Rect32,
        canvas: egui::Rect,
        pixels_per_point: f32,
        camera_activity: gpu_overview::CameraActivity,
    ) -> bool {
        if !self.wires.suppressed_shapes.is_empty() || !self.object_visibility.allows_view_tiles() {
            self.view_tiles_latch.reset();
            return false;
        }
        self.view_tiles_latch.update(
            self.db.view_tile_count(),
            self.draft.is_some(),
            self.edit_enabled,
            self.zoom,
            self.stats.shape_count,
            viewport,
            world,
            canvas,
            pixels_per_point,
            camera_activity,
        )
    }

    fn view_lod_level(&self, world: Rect32, canvas: egui::Rect, pixels_per_point: f32) -> u8 {
        gpu_overview::pixel_overview_lod(
            self.zoom,
            world,
            canvas,
            pixels_per_point,
            self.db.overview_base_tile_size().unwrap_or(4096),
        )
    }

    fn focus_pending_shape(&mut self, ctx: &egui::Context, world: Rect32, canvas: egui::Rect) {
        let now = ctx.input(|input| input.time);
        if let Some(focus) = self.pending_focus.take() {
            let (zoom, pan) = focus_view_on_bbox(world, focus.bbox, canvas);
            self.pan_drag.reset();
            self.selected = focus.select_shape_id;

            if focus.transition == FocusTransition::AnimatedWithHistory {
                self.record_camera(world, canvas);
            }
            self.record_focus_target(world, canvas, zoom, pan);
            match focus.transition {
                FocusTransition::Animated | FocusTransition::AnimatedWithHistory => {
                    self.animate_camera(ctx, zoom, pan)
                }
                FocusTransition::Immediate => {
                    self.focus_animation = None;
                    (self.zoom, self.pan) = (zoom, pan);
                }
            }
        }

        let Some(animation) = self.focus_animation else {
            return;
        };
        let frame = animation.sample(now);
        self.zoom = frame.zoom;
        self.pan = frame.pan;
        if frame.complete {
            self.focus_animation = None;
        } else {
            ctx.request_repaint();
        }
    }

    fn begin_edit_drag(&mut self, pos: egui::Pos2, world: Rect32, canvas: egui::Rect) -> bool {
        if !can_start_edit_command(
            self.draft.is_some(),
            self.pending_edit.is_some(),
            self.pending_session_action.is_some(),
        ) || self.macro_queue_busy()
        {
            self.last_edit_result = Some("wait for the current edit to finish".to_string());
            return false;
        }
        let Some(shape_id) = self.selected else {
            return false;
        };
        let Some(shape) = self.db.find_shape(shape_id) else {
            return false;
        };
        if shape.state != ShapeState::Alive as u8
            || shape.kind != ShapeKind::Rect as u8
            || !self.shape_is_visible(shape)
        {
            return false;
        }
        let Some(owner) = self.db.owner_for_shape(shape) else {
            return false;
        };
        if !instance_move_is_allowed(owner.owner_type) {
            self.last_edit_result = Some(format!(
                "instance move is not supported for {}",
                ChipViewDb::owner_type_label(owner.owner_type)
            ));
            return false;
        }
        let original_bbox = self
            .macro_staging
            .as_ref()
            .and_then(|staging| {
                self.db
                    .owner_name(owner)
                    .and_then(|name| staging.placed_edits.get(name))
            })
            .map_or(shape.bbox, |edit| edit.rect);
        let screen = world_to_screen_rect(original_bbox, world, canvas, self.zoom, self.pan);
        if !screen.contains(pos) {
            return false;
        }

        let expected_version = shape.version;
        let instance_name = matches!(
            OwnerType::from_raw(owner.owner_type),
            Some(OwnerType::InstanceBBox)
        )
        .then(|| self.db.owner_name(owner).map(str::to_owned))
        .flatten();
        // Macro placements always carry an explicit orientation and fixed
        // status so that already-fixed macros stay editable.
        let (orient, placement_status) = instance_name
            .as_deref()
            .filter(|name| {
                self.macro_staging
                    .as_ref()
                    .is_some_and(|staging| staging.is_macro_instance(&self.db, name))
            })
            .map(|name| {
                let staging = self.macro_staging.as_ref().unwrap();
                (
                    Some(staging.orient_of(name)),
                    Some(staging.status_of(name).as_str().to_string()),
                )
            })
            .unwrap_or((None, None));
        self.draft = Some(EditDraft {
            command_id: self.allocate_command_id(),
            shape_id,
            expected_version,
            instance_name,
            original_bbox,
            requested_bbox: original_bbox,
            orient,
            placement_status,
        });
        true
    }

    fn begin_edit_drag_at_pointer(
        &mut self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
    ) -> bool {
        let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
        let tolerance = edit_pick_tolerance_dbu(world, canvas, self.zoom);
        if let Some(draft) = self.begin_macro_staged_drag(point, tolerance) {
            self.draft = Some(draft);
            return true;
        }
        if let Some(shape_id) = self.pick_editable_instance_bbox_at(point, tolerance) {
            self.selected = Some(shape_id);
        }
        self.begin_edit_drag(pos, world, canvas)
    }

    fn update_edit_drag(&mut self, screen_delta: egui::Vec2, world: Rect32, canvas: egui::Rect) {
        let snap = self.macro_grid_snap();
        let core = self
            .macro_staging
            .as_ref()
            .and_then(|staging| staging.core_rect);
        let Some(draft) = self.draft.as_mut() else {
            return;
        };
        let (dx, dy) = screen_to_world_delta(screen_delta, world, canvas, self.zoom);
        let requested = translate_rect(draft.original_bbox, dx, dy);
        let snap = snap.filter(|_| draft.instance_name.is_some());
        // Macro placements are confined to the core once the draft enters it.
        let requested = if let Some(core) = core.filter(|core| requested.intersects(*core)) {
            snap.and_then(|snap| snap.snap_rect_within(requested, core))
                .unwrap_or_else(|| clamp_rect_into(requested, core))
        } else {
            snap.map_or(requested, |snap| snap.snap_rect(requested))
        };
        draft.requested_bbox = requested;
    }

    fn commit_draft(&mut self) {
        if self.readonly_while_running || self.pending_reload.is_some() {
            return;
        }
        let Some(draft) = self.draft.take() else {
            return;
        };
        if !self.edit_bridge_available() {
            self.last_edit_result = Some("No layout edit bridge is available".into());
            return;
        }

        if !self.validate_macro_draft(&draft) {
            return;
        }
        if let Some((name, orient)) = draft
            .instance_name
            .as_ref()
            .zip(draft.orient)
            .filter(|_| self.macro_staging.is_some())
        {
            self.apply_macro_moves(
                vec![PlannedMacroMove {
                    name: name.clone(),
                    rect: draft.requested_bbox,
                    orient,
                    staged: false,
                    placement_status: None,
                }],
                None,
            );
            return;
        }

        let command = GeometryEditCommand {
            command_id: draft.command_id,
            shape_id: draft.shape_id,
            expected_version: draft.expected_version,
            op: GeometryEditOp::MoveShape,
            requested_bbox: draft.requested_bbox,
        };
        let command_path = self
            .edit_command_dir
            .as_ref()
            .map(|dir| dir.join(format!("command-{}.json", command.command_id)));
        let result_path = self
            .edit_result_dir
            .as_ref()
            .map(|dir| dir.join(format!("result-{}.json", command.command_id)));

        match self.edit_transport.send_geometry(
            command_path.as_deref(),
            &command,
            draft.instance_name.as_deref(),
            draft.orient.map(|orient| orient.as_str()),
            draft.placement_status.as_deref(),
        ) {
            Ok(()) => {
                let staged_macro =
                    draft
                        .instance_name
                        .clone()
                        .zip(draft.orient)
                        .map(|(name, orient)| StagedMacroCommit {
                            name,
                            orient,
                            placement_status: draft.placement_status.clone(),
                        });
                self.pending_edit = Some(PendingEdit {
                    result_path,
                    staged_macro,
                });
                self.last_edit_result = Some(format!("command {} pending", command.command_id));
            }
            Err(err) => {
                self.last_edit_result = Some(format!("failed to write edit command: {err}"));
            }
        }
    }

    fn macro_queue_busy(&self) -> bool {
        self.macro_staging
            .as_ref()
            .is_some_and(|staging| staging.queue.is_busy())
    }

    /// Starts dragging an unplaced macro from its staging slot. The draft
    /// uses `shape_id 0` because the instance has no snapshot shape until
    /// the placement command is accepted.
    fn begin_macro_staged_drag(&mut self, point: Point32, tolerance_dbu: i32) -> Option<EditDraft> {
        if !can_start_edit_command(
            self.draft.is_some(),
            self.pending_edit.is_some(),
            self.pending_session_action.is_some(),
        ) || self.macro_queue_busy()
        {
            self.last_edit_result = Some("wait for the current edit to finish".to_string());
            return None;
        }
        if !self.edit_enabled {
            return None;
        }
        let (name, rect, orient, placement_status) = {
            let staging = self.macro_staging.as_ref()?;
            let index = staging.staged_index_at(point, tolerance_dbu)?;
            let staged = &staging.staged[index];
            let status = staging.status_of(&staged.name);
            (
                staged.name.clone(),
                staged.rect,
                staged.orient,
                if status == PlacementStatus::Unplaced {
                    PlacementStatus::Placed
                } else {
                    status
                },
            )
        };
        Some(EditDraft {
            command_id: self.allocate_command_id(),
            shape_id: 0,
            expected_version: 0,
            instance_name: Some(name),
            original_bbox: rect,
            requested_bbox: rect,
            orient: Some(orient),
            placement_status: Some(placement_status.as_str().to_string()),
        })
    }

    /// Enforces the macro placement constraints for a committed draft:
    /// releases inside the staging row cancel the move, and positions
    /// that overlap another placed instance are refused. Returns false when
    /// the draft must not become an edit command.
    fn validate_macro_draft(&mut self, draft: &EditDraft) -> bool {
        let Some(staging) = self.macro_staging.as_ref() else {
            return true;
        };
        let Some(name) = draft.instance_name.as_deref() else {
            return true;
        };
        if draft.shape_id != 0 && !staging.is_macro_instance(&self.db, name) {
            return true;
        }
        let Some(core) = staging.core_rect else {
            self.last_edit_result = Some("macro move rejected: core area is unknown".to_string());
            return false;
        };
        if !draft.requested_bbox.intersects(core) {
            self.last_edit_result =
                Some("macro move cancelled: released outside the core".to_string());
            return false;
        }
        let colliders = instance_names_intersecting_except(
            staging,
            &self.db,
            draft.requested_bbox,
            &BTreeSet::from([name.to_owned()]),
        );
        if let Some(first) = colliders.first() {
            self.last_edit_result = Some(format!("macro move rejected: overlaps {first}"));
            return false;
        }
        true
    }

    /// First instance name overlapping the current macro draft, if any; used
    /// to paint the draft outline red while the move would be refused.
    fn macro_draft_collider(&self) -> Option<String> {
        let staging = self.macro_staging.as_ref()?;
        let draft = self.draft.as_ref()?;
        let name = draft.instance_name.as_deref()?;
        if draft.shape_id != 0 && !staging.is_macro_instance(&self.db, name) {
            return None;
        }
        let core = staging.core_rect?;
        if !draft.requested_bbox.intersects(core) {
            return None;
        }
        instance_names_intersecting_except(
            staging,
            &self.db,
            draft.requested_bbox,
            &BTreeSet::from([name.to_owned()]),
        )
        .into_iter()
        .next()
    }

    fn placed_shape_is_macro(&self, shape_id: ShapeId) -> bool {
        let Some(staging) = self.macro_staging.as_ref() else {
            return false;
        };
        let Some(shape) = self.db.find_shape(shape_id) else {
            return false;
        };
        let Some(name) = crate::macro_staging::shape_instance_name(&self.db, shape) else {
            return false;
        };
        staging.is_macro_instance(&self.db, name)
    }

    fn macro_hit_at(
        &self,
        point: Point32,
        tolerance_dbu: i32,
    ) -> Option<(MacroTarget, Option<ShapeId>)> {
        if let Some(target) = self
            .macro_staging
            .as_ref()
            .and_then(|staging| staging.staged_target_at(point, tolerance_dbu))
        {
            return Some((target, None));
        }
        let shape_id = self
            .pick_editable_instance_bbox_at(point, tolerance_dbu)
            .filter(|shape_id| self.placed_shape_is_macro(*shape_id))?;
        let shape = self.db.find_shape(shape_id)?;
        let name = crate::macro_staging::shape_instance_name(&self.db, shape)?;
        Some((MacroTarget::Placed(name.to_owned()), Some(shape_id)))
    }

    /// Handles a primary click in macro placement mode. A replace click on
    /// empty space clears the macro selection before ordinary shape picking
    /// continues.
    fn select_macro_at(&mut self, point: Point32, mode: SelectionMode, tolerance_dbu: i32) -> bool {
        let hit = self.macro_hit_at(point, tolerance_dbu);
        let target = hit.as_ref().map(|(target, _)| target.clone());
        let preferred_shape = hit.as_ref().and_then(|(_, shape_id)| *shape_id);
        let Some(staging) = self.macro_staging.as_mut() else {
            return false;
        };
        if let Some(target) = target.clone() {
            apply_selection(&mut staging.selection, [target], mode);
        } else if mode == SelectionMode::Replace {
            staging.selection.clear();
        }
        self.sync_primary_macro_selection(preferred_shape);
        target.is_some()
    }

    fn sync_primary_macro_selection(&mut self, preferred: Option<ShapeId>) {
        let Some(staging) = self.macro_staging.as_ref() else {
            return;
        };
        let preferred_is_selected = preferred.is_some_and(|shape_id| {
            self.db
                .find_shape(shape_id)
                .and_then(|shape| crate::macro_staging::shape_instance_name(&self.db, shape))
                .is_some_and(|name| {
                    staging
                        .selection
                        .contains(&MacroTarget::Placed(name.to_owned()))
                })
        });
        self.selected = if preferred_is_selected {
            preferred
        } else {
            staging.selection.iter().find_map(|target| match target {
                MacroTarget::Placed(name) => {
                    staging.placed_shape(&self.db, name).map(|shape| shape.id)
                }
                MacroTarget::Staged(_) => None,
            })
        };
    }

    fn begin_macro_canvas_interaction(
        &mut self,
        point: Point32,
        shift: bool,
        command_or_ctrl: bool,
        tolerance_dbu: i32,
    ) -> Option<CanvasDragMode> {
        self.macro_staging.as_ref()?;
        if let Some((target, preferred_shape)) = self.macro_hit_at(point, tolerance_dbu) {
            let already_selected = self
                .macro_staging
                .as_ref()
                .is_some_and(|staging| staging.selection.contains(&target));
            if !already_selected {
                let mode = SelectionMode::for_click(shift, command_or_ctrl);
                if let Some(staging) = self.macro_staging.as_mut() {
                    apply_selection(&mut staging.selection, [target], mode);
                }
            }
            self.sync_primary_macro_selection(preferred_shape);
            if !self.edit_enabled
                || self.readonly_while_running
                || self.pending_reload.is_some()
                || !can_start_edit_command(
                    self.draft.is_some(),
                    self.pending_edit.is_some(),
                    self.pending_session_action.is_some(),
                )
                || self.macro_queue_busy()
            {
                self.last_edit_result = Some("wait for the current edit to finish".to_string());
                return Some(CanvasDragMode::Pan);
            }
            let views = self
                .macro_staging
                .as_ref()
                .map(|staging| staging.selected_placement_views(&self.db))
                .unwrap_or_default();
            if views.is_empty() {
                return Some(CanvasDragMode::Pan);
            }
            self.macro_interaction = Some(MacroCanvasInteraction::GroupDrag(MacroGroupDrag::new(
                views,
            )));
            return Some(CanvasDragMode::MacroMove);
        }

        if !self.manifest_macro_mode {
            return None;
        }
        let mode = SelectionMode::for_marquee(shift, command_or_ctrl);
        self.macro_interaction = Some(MacroCanvasInteraction::Marquee(MacroMarquee::new(
            point, mode,
        )));
        Some(CanvasDragMode::MacroMarquee)
    }

    fn update_macro_marquee(&mut self, point: Point32) {
        if let Some(MacroCanvasInteraction::Marquee(marquee)) = self.macro_interaction.as_mut() {
            marquee.update(point);
        }
    }

    fn commit_macro_marquee(&mut self) {
        let Some(MacroCanvasInteraction::Marquee(marquee)) = self.macro_interaction.take() else {
            return;
        };
        let Some(staging) = self.macro_staging.as_mut() else {
            return;
        };
        let hits = staging.targets_intersecting(&self.db, marquee.rect());
        apply_selection(&mut staging.selection, hits, marquee.mode);
        self.sync_primary_macro_selection(None);
    }

    fn commit_macro_group_drag(&mut self) {
        let Some(MacroCanvasInteraction::GroupDrag(drag)) = self.macro_interaction.take() else {
            return;
        };
        if !drag.valid() {
            if let Some(staging) = self.macro_staging.as_mut() {
                staging.message = drag.error().map(str::to_owned);
            }
            return;
        }
        self.apply_macro_moves(drag.planned_moves(), None);
    }

    fn macro_grid_snap(&self) -> Option<GridSnap> {
        let preferences = &self.macro_toolbox_preferences;
        if !preferences.snap_enabled {
            return None;
        }
        let dbu_per_micron = self.db.design_metadata().dbu_per_micron.unwrap_or(1).max(1);
        let origin = self
            .macro_staging
            .as_ref()
            .and_then(|staging| staging.core_rect)
            .map_or((0, 0), |core| (core.lx, core.ly));
        Some(GridSnap {
            origin_x: origin.0,
            origin_y: origin.1,
            step_x: crate::macro_toolbar::microns_to_dbu(preferences.snap_x_um, dbu_per_micron),
            step_y: crate::macro_toolbar::microns_to_dbu(preferences.snap_y_um, dbu_per_micron),
        })
    }

    pub(super) fn macro_toolbar(&mut self, ui: &mut egui::Ui) {
        if self.edit_enabled && self.macro_staging.is_some() {
            self.macro_guidance_banner(ui);
        }
        if self.edit_enabled {
            egui::CollapsingHeader::new("Macro Inventory")
                .default_open(true)
                .show(ui, |ui| self.show_macro_browser(ui));
            self.direct_geometry_editor(ui);
        }
        if self.macro_staging.is_some() {
            egui::CollapsingHeader::new("macro_location.tcl (Live)")
                .default_open(true)
                .show(ui, |ui| self.show_macro_tcl_preview(ui));
        }
        self.macro_history_controls(ui);
        self.macro_review_status(ui);
        let Some(staging) = self.macro_staging.as_ref() else {
            return;
        };
        let views = staging.selected_placement_views(&self.db);
        let feedback = staging
            .message
            .clone()
            .or_else(|| self.last_edit_result.clone());
        let feedback_warning = feedback.as_deref().is_some_and(macro_feedback_is_warning)
            || staging.queue.failure.is_some();
        let state = crate::macro_toolbar::MacroToolbarState {
            unplaced_count: staging.unplaced_staged_count(),
            selected_count: views.len(),
            placed_selected_count: staging.selected_placed_count(),
            unplaced_stdcell_count: staging.stdcell_blob.as_ref().map_or(0, |blob| blob.count),
            first_selected_name: staging
                .selection
                .first()
                .map(|target| target.name().to_owned()),
            common_selected_status: staging.common_selected_status(),
            die_available: staging.die_rect.is_some(),
            die_target_available: staging.die_rect.is_some()
                && staging.die_rect == staging.core_rect,
            core_available: staging.core_rect.is_some(),
            dbu_per_micron: self.db.design_metadata().dbu_per_micron.unwrap_or(1).max(1),
            queue_busy: staging.queue.is_busy(),
            queue_status: staging.queue.status(),
            feedback,
            feedback_warning,
        };
        let mut requested: Vec<MacroOp> = Vec::new();
        let preferences_before = self.macro_toolbox_preferences.clone();
        crate::macro_toolbar::show_macro_toolbar(
            ui,
            &state,
            &mut self.macro_toolbox_preferences,
            |op| requested.push(op),
        );
        if self.macro_toolbox_preferences != preferences_before {
            if let Err(error) = self.macro_toolbox_preferences.persist() {
                self.last_edit_result = Some(error);
            }
        }
        for op in &requested {
            self.run_macro_op(op);
        }
    }

    fn run_macro_op(&mut self, op: &MacroOp) {
        if !self.macro_edit_idle() {
            return;
        }
        let bounds = self
            .macro_staging
            .as_ref()
            .map(|staging| MacroOpBounds {
                core: staging.core_rect,
                die: staging.die_rect,
            })
            .unwrap_or_default();
        let snap = self.macro_grid_snap();
        let Some(staging) = self.macro_staging.as_mut() else {
            return;
        };
        if staging.queue.is_busy() {
            return;
        }
        let views = staging.selected_placement_views(&self.db);
        let plan = plan_macro_op_with_snap(op, &views, bounds, snap);
        let skipped_summary = plan
            .skipped
            .iter()
            .map(|(name, reason)| format!("{name}: {reason}"))
            .collect::<Vec<_>>()
            .join("; ");
        if plan.moves.is_empty() {
            staging.message = Some(if skipped_summary.is_empty() {
                format!("{} is unavailable for the current selection", op.label())
            } else {
                skipped_summary
            });
            return;
        }
        let message = if skipped_summary.is_empty() {
            Some(format!("queued {}", op.label()))
        } else {
            Some(format!("queued {}; {skipped_summary}", op.label()))
        };
        self.apply_macro_moves(plan.moves, message);
    }

    fn paint_macro_staging(&self, painter: &egui::Painter, world: Rect32, canvas: egui::Rect) {
        let Some(staging) = self.macro_staging.as_ref() else {
            return;
        };
        let staged_fill = egui::Color32::from_rgba_unmultiplied(96, 140, 210, 70);
        let staged_selected_fill = egui::Color32::from_rgba_unmultiplied(96, 160, 230, 120);
        if let Some(blob) = &staging.stdcell_blob {
            let stdcell_visible = self.object_visibility.instances.any_standard_visible();
            let screen = world_to_screen_rect(blob.rect, world, canvas, self.zoom, self.pan);
            if stdcell_visible && screen.is_positive() && screen.intersects(canvas) {
                crate::macro_staging::paint_stdcell_blob(painter, blob, screen);
            }
        }
        if !self
            .object_visibility
            .instances
            .is_visible(crate::instance_visibility::InstanceClass::Macro)
        {
            return;
        }
        for (name, rect, target) in staging
            .staged
            .iter()
            .map(|entry| {
                (
                    &entry.name,
                    entry.rect,
                    MacroTarget::Staged(entry.name.clone()),
                )
            })
            .chain(
                staging
                    .placed_edits
                    .iter()
                    .map(|(name, edit)| (name, edit.rect, MacroTarget::Placed(name.clone()))),
            )
        {
            let screen = world_to_screen_rect(rect, world, canvas, self.zoom, self.pan);
            if !screen.is_positive() || !screen.intersects(canvas) {
                continue;
            }
            let selected = staging.selection.contains(&target);
            painter.rect_filled(
                screen,
                0.0,
                if selected {
                    staged_selected_fill
                } else {
                    staged_fill
                },
            );
            painter.rect_stroke(
                screen.expand(1.0),
                0.0,
                egui::Stroke::new(
                    1.5_f32,
                    if selected {
                        ecos_accent()
                    } else {
                        ecos_text_secondary()
                    },
                ),
                egui::StrokeKind::Inside,
            );
            if screen.width() > 40.0 {
                painter.text(
                    screen.left_top() + egui::vec2(4.0, 2.0),
                    egui::Align2::LEFT_TOP,
                    name.as_str(),
                    egui::FontId::proportional(11.0),
                    ecos_text_secondary(),
                );
            }
        }
        for target in &staging.selection {
            let MacroTarget::Placed(name) = target else {
                continue;
            };
            let Some(bbox) = staging.placed_rect(&self.db, name) else {
                continue;
            };
            let screen = world_to_screen_rect(bbox, world, canvas, self.zoom, self.pan);
            painter.rect_stroke(
                screen.expand(2.0),
                0.0,
                egui::Stroke::new(2.0_f32, ecos_accent()),
                egui::StrokeKind::Inside,
            );
        }
    }

    fn paint_macro_interaction(&self, painter: &egui::Painter, world: Rect32, canvas: egui::Rect) {
        match self.macro_interaction.as_ref() {
            Some(MacroCanvasInteraction::Marquee(marquee)) => {
                let screen =
                    world_to_screen_rect(marquee.rect(), world, canvas, self.zoom, self.pan);
                painter.rect_filled(
                    screen,
                    0.0,
                    egui::Color32::from_rgba_unmultiplied(82, 168, 255, 30),
                );
                painter.rect_stroke(
                    screen,
                    0.0,
                    egui::Stroke::new(1.5, ecos_accent()),
                    egui::StrokeKind::Inside,
                );
            }
            Some(MacroCanvasInteraction::GroupDrag(drag)) => {
                self.paint_alignment_guides(drag, painter, world, canvas);
                let invalid =
                    !drag.valid() || self.macro_moves_validation_error(drag.preview()).is_some();
                let stroke = egui::Stroke::new(
                    2.0,
                    if invalid {
                        egui::Color32::from_rgb(248, 113, 113)
                    } else {
                        ecos_accent()
                    },
                );
                for item in drag.preview() {
                    let screen =
                        world_to_screen_rect(item.rect, world, canvas, self.zoom, self.pan);
                    painter.rect_stroke(screen.expand(2.0), 0.0, stroke, egui::StrokeKind::Inside);
                }
            }
            None => {}
        }
    }

    pub(super) fn poll_edit_result(&mut self) {
        if self.pending_edit.is_none() && self.macro_queue_busy() {
            self.pump_macro_queue();
            self.complete_macro_history();
        }
        if self.pending_reload.is_some() {
            // An earlier edit result is still reloading its snapshot; wait for
            // it instead of re-reading the same result file every frame.
            return;
        }
        let Some(pending) = &self.pending_edit else {
            return;
        };
        let result = if self.edit_transport.pending.is_some() {
            let Some(reply) = self.edit_transport.edit_result.take() else {
                return;
            };
            self.edit_transport.pending = None;
            Some(reply)
        } else {
            let Some(path) = pending.result_path.as_deref() else {
                return;
            };
            if !path.exists() {
                return;
            }
            fs::read_to_string(path)
                .ok()
                .and_then(|text| serde_json::from_str::<GeometryEditResult>(&text).ok())
        };
        let result = match result {
            Some(result) => result,
            None => {
                let message = "failed to read edit result".to_string();
                self.last_edit_result = Some(message.clone());
                self.pending_edit = None;
                self.abort_macro_queue(message);
                return;
            }
        };

        if let Some(active) = self
            .macro_staging
            .as_ref()
            .and_then(|staging| staging.queue.active.as_ref())
        {
            if active.command_id != result.command_id {
                let message = format!(
                    "macro edit result command {} does not match active command {}",
                    result.command_id, active.command_id
                );
                self.last_edit_result = Some(message.clone());
                self.pending_edit = None;
                self.abort_macro_queue(message);
                return;
            }
        }

        let action = edit_result_action(&result);
        // Shape id 0 is the placeholder used for staged macro placements;
        // it never identifies a real snapshot shape.
        self.selected = action.selected_shape_id.filter(|shape_id| *shape_id != 0);
        if action.reload_snapshot {
            let completion = ReloadCompletion::EditResult {
                result: result.clone(),
                message: action.message,
            };
            match self.reload_snapshot_at(result.geometry_manifest_path.as_deref(), completion) {
                Ok(()) => return,
                Err(err) => {
                    let message = format!("failed to reload geometry: {err}");
                    self.last_edit_result = Some(message.clone());
                    self.pending_edit = None;
                    self.abort_macro_queue(message);
                    return;
                }
            }
        }
        self.finish_macro_edit_result(&result);

        if matches!(
            result.status,
            GeometryEditStatus::Accepted | GeometryEditStatus::AdjustedAccepted
        ) {
            self.session_dirty = true;
        }

        self.complete_macro_history();
        self.last_edit_result = Some(action.message);
        self.pending_edit = None;
    }

    pub(super) fn show_shortcuts_overlay(&mut self, ctx: &egui::Context) {
        self.coordinate_dialog(ctx);
        if !self.shortcuts_overlay_visible {
            return;
        }
        if ctx.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Escape)) {
            self.shortcuts_overlay_visible = false;
            return;
        }
        let mut open = true;
        egui::Window::new("Keyboard Shortcuts")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
            .show(ctx, |ui| {
                egui::ScrollArea::vertical()
                    .max_height((ctx.screen_rect().height() * 0.75).min(620.0))
                    .show(ui, |ui| {
                        let mut section = |label, rows: &[(&str, &str)]| {
                            ui.label(egui::RichText::new(label).strong().small());
                            egui::Grid::new(label)
                                .min_col_width(130.0)
                                .spacing(egui::vec2(12.0, 4.0))
                                .show(ui, |ui| {
                                    for &(keys, description) in rows {
                                        egui::Frame::NONE
                                            .fill(ecos_canvas())
                                            .stroke(egui::Stroke::new(1.0, ecos_border()))
                                            .corner_radius(4)
                                            .inner_margin(egui::Margin::symmetric(6, 2))
                                            .show(ui, |ui| {
                                                ui.label(
                                                    egui::RichText::new(keys)
                                                        .monospace()
                                                        .small()
                                                        .color(ecos_accent()),
                                                );
                                            });
                                        ui.label(description);
                                        ui.end_row();
                                    }
                                });
                            ui.add_space(8.0);
                        };
                        section(
                            "Navigation",
                            &[
                                ("Alt+PageUp / PageDown", "Previous / next workspace step"),
                                ("F / 0 / Home", "Fit layout"),
                                ("+ / −", "Zoom in / out"),
                                ("Arrows", "Pan"),
                                ("G", "Go to Coordinate"),
                                ("C", "Copy cursor coordinate"),
                                ("B", "Bookmarks (2D)"),
                                ("[ / ]", "View history back / forward (2D)"),
                                ("Alt+← / Alt+→", "View history back / forward (2D)"),
                                ("Alt+[ / Alt+]", "Toggle Explorer / Layers & Objects"),
                                ("Z", "Focus selected object"),
                                ("Q", "Switch 2D / 3D"),
                                ("Wheel", "Zoom / dolly"),
                                ("Shift+Drag", "Box zoom (2D) / fine orbit (3D)"),
                                ("Ctrl+Drag", "Move at 4× speed"),
                                ("Middle / Right Drag", "Pan viewport"),
                                ("Left Drag (3D)", "Orbit / turntable"),
                                ("1 / T · 2 / I · 3", "Top / isometric / front (3D)"),
                                ("Shift+G", "Toggle floor grid (3D)"),
                            ],
                        );
                        section(
                            "Inspection",
                            &[
                                ("R / K", "Ruler measure"),
                                (
                                    "V / Shift+V",
                                    "Next / previous DRC, antenna or timing violation",
                                ),
                                ("Ctrl+F or /", "Search"),
                                ("F3 / Shift+F3", "Next / previous query match"),
                                (
                                    "N / Shift+N",
                                    "Next / previous DRC, antenna or heatmap item",
                                ),
                                ("Space", "Toggle previous heatmap"),
                                ("H", "Hide active heatmap"),
                                ("Shift+[ / Shift+]", "Decrease / increase heatmap opacity"),
                                ("Ctrl+Shift+S", "Export viewport as PNG"),
                                ("M", "Toggle layout navigator (Shift+M in wire editing)"),
                                ("? / F1", "Toggle keyboard shortcuts"),
                                (
                                    "Esc",
                                    "Close window, cancel measurement, or clear selection",
                                ),
                            ],
                        );
                        section(
                            "Macro editing",
                            &[
                                ("Ctrl+Z / Ctrl+Shift+Z", "Undo / redo macro placement"),
                                ("Ctrl+Y", "Redo macro placement"),
                                (
                                    "Shift / Ctrl + Click",
                                    "Add or remove a macro from selection",
                                ),
                                ("Ctrl+Arrows", "Nudge selected macros"),
                                ("Ctrl+[ / Ctrl+]", "Rotate selected macros"),
                                ("Ctrl+Shift+Arrows", "Align selected macro edges"),
                                ("Ctrl+Shift+C / M", "Align horizontal / vertical centers"),
                                ("Drag Empty Area", "Marquee select macros"),
                                ("Drag Selected Macro", "Move the selected macro group"),
                            ],
                        );
                    });
            });
        self.shortcuts_overlay_visible = open;
    }

    pub(super) fn poll_external_snapshot_refresh(&mut self) {
        if (self.edit_domain.is_wire() && self.has_unsaved_edits())
            || self.pending_edit.is_some()
            || self.pending_session_action.is_some()
            || self.pending_reload.is_some()
            || self.draft.is_some()
        {
            return;
        }

        let now = Instant::now();
        if now < self.next_snapshot_refresh_check {
            return;
        }
        self.next_snapshot_refresh_check = now + SNAPSHOT_REFRESH_CHECK_INTERVAL;

        let current_signature = snapshot_signature_for_db(&self.db);
        if !snapshot_file_signature_changed(&self.snapshot_signature, &current_signature) {
            return;
        }

        match self.reload_snapshot(ReloadCompletion::notify(
            "geometry snapshot refreshed",
            "failed to refresh geometry",
        )) {
            Ok(()) => {}
            Err(err) => {
                self.last_edit_result = Some(format!("failed to refresh geometry: {err}"));
            }
        }
    }

    pub(super) fn reload_snapshot(&mut self, completion: ReloadCompletion) -> Result<(), String> {
        let manifest_path = self.db.source_path().to_path_buf();
        self.reload_snapshot_from(&manifest_path, completion)
    }

    fn reload_snapshot_at(
        &mut self,
        manifest_path: Option<&str>,
        completion: ReloadCompletion,
    ) -> Result<(), String> {
        let manifest_path = manifest_path
            .filter(|path| !path.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.db.source_path().to_path_buf());
        self.reload_snapshot_from(&manifest_path, completion)
    }

    fn reload_snapshot_from(
        &mut self,
        manifest_path: &Path,
        completion: ReloadCompletion,
    ) -> Result<(), String> {
        if self.pending_reload.is_some() {
            return Err("geometry reload already in progress".to_string());
        }
        self.pending_reload = Some(PendingReload::start(
            manifest_path.to_path_buf(),
            completion,
        ));
        Ok(())
    }

    pub(super) fn replace_db(&mut self, prepared: PreparedViewer) {
        let PreparedViewer {
            special_paths,
            db,
            stats,
            grid_bounds,
            step_view: _,
            step_catalog,
            snapshot_signature,
            layer_catalog,
        } = prepared;
        let visibility: BTreeMap<LayerId, bool> = self
            .layers
            .iter()
            .map(|layer| (layer.layer_id, layer.visible))
            .collect();
        self.grid_bounds = grid_bounds;
        self.stats = stats;
        let counts = Arc::new(OnceLock::new());
        let guides = Arc::new(OnceLock::new());
        self.drawing_category_counts = Arc::clone(&counts);
        self.unrouted_net_guides = Arc::clone(&guides);
        let index_db = Arc::clone(&db);
        thread::spawn(move || index_db.prewarm_render_indexes());
        self.special_paths = special_paths;
        self.wire_scene_revision = u64::MAX;
        if let Some(staging) = &mut self.macro_staging {
            let paths = Arc::make_mut(&mut self.special_paths);
            // CLI Save can update macro parameters while keeping the source snapshot.
            // Retire an overlay when the reloaded geometry has actually moved.
            staging.placed_edits.retain(|name, edit| {
                let Some(shape) = crate::macro_staging::instance_shape(&db, name) else {
                    return false;
                };
                if self
                    .db
                    .find_shape(edit.shape_id)
                    .is_none_or(|old| old.bbox != shape.bbox)
                {
                    return false;
                }
                edit.shape_id = shape.id;
                paths.suppress_placed(&db, shape.id);
                true
            });
        }
        start_drawing_category_data(
            Arc::clone(&db),
            Arc::clone(&self.special_paths),
            Arc::clone(&counts),
            Arc::clone(&guides),
        );
        self.layers = layer_ui_states_from_summaries(layer_catalog, &visibility, self.color_theme);
        self.layer_panel.sync_solo(&self.layers);
        self.gpu_3d_worker.reset();
        if self.db.snapshot().manifest().path != db.snapshot().manifest().path {
            self.pending_focus = None;
            self.focus_animation = None;
            self.navigation.cancel_pending_focus();
            self.selected_map_item = None;
            self.previous_map_item = None;
            self.selected_map_bbox = None;
            self.map_item_error = None;
            self.reset_report_selections_for_manifest();
        }
        self.clock_drivers = db_clock_drivers(&db);
        self.step_catalog = step_catalog;
        self.navigation.switch_design(&db);
        self.db = db;
        self.snapshot_epoch += 1;
        self.net_selection.clear();
        let graph_open =
            !self.switching_analysis && self.clock_tree.as_ref().is_some_and(|tree| tree.is_open());
        self.clock_tree = crate::clock_tree::ClockTreePanel::new(Arc::clone(&self.db));
        if let Some(tree) = self.clock_tree.as_mut().filter(|_| graph_open) {
            tree.open_graph();
        }
        self.refresh_display_data();
        if self.clock_tree.is_none() && self.analysis_tab == AnalysisTab::ClockTree {
            self.analysis_tab = self.default_analysis_tab();
            self.analysis_tab_user_selected = false;
        }
        self.gpu_tile_worker =
            GpuTileWorker::new(Arc::clone(&self.db), Arc::clone(&self.special_paths));
        if let Some(staging) = self.macro_staging.as_mut() {
            staging.placed_shape_ids.get_mut().clear();
            staging.reconcile(&self.db);
        }
        self.geometry_epoch = self.geometry_epoch.wrapping_add(1);
        self.render_cache.clear();
        self.view_tile_cache.clear();
        self.clock_tree_overlay.clear();
        if self.query_input_mode == QueryInputMode::Search {
            self.run_search_now(false);
        } else {
            self.cancel_search();
        }
        let db = &self.db;
        self.selected =
            retain_existing_shape_id(self.selected, |shape_id| db.find_shape(shape_id).is_some());
        self.rebuild_layer_stack();
        self.view3d_fitted = false;
        self.snapshot_signature = snapshot_signature;
    }

    fn allocate_command_id(&mut self) -> u64 {
        next_native_command_id(&mut self.next_command_counter)
    }

    fn run_search_now(&mut self, focus_results: bool) {
        self.schedule_search();
        self.focus_search_results = focus_results && self.search_worker.is_pending();
        self.search_worker.start_now(&self.db);
    }

    fn schedule_search(&mut self) {
        self.clear_search_results();
        self.search_worker.schedule(
            self.search_text.trim().to_owned(),
            self.search_mode,
            self.match_browser.pattern,
        );
    }

    fn cancel_search(&mut self) {
        self.search_worker.cancel();
        self.clear_search_results();
    }

    fn clear_search_results(&mut self) {
        self.match_browser.clear();
        self.search_highlighted.clear();
        self.search_truncated = false;
        self.last_query_status = None;
        self.focus_search_results = false;
        self.rebuild_highlights();
    }

    pub(super) fn poll_search(&mut self, ctx: &egui::Context) {
        if self.query_input_mode != QueryInputMode::Search {
            return;
        }
        self.search_worker.poll_start(&self.db);
        match self.search_worker.try_take() {
            Ok(Some(result)) => {
                self.search_highlighted = result.shape_ids;
                self.match_browser.items = result.matches;
                self.rebuild_highlights();
                self.search_truncated = result.truncated;
                self.last_query_status = result.error;
                if self.focus_search_results {
                    self.focus_search_results = false;
                    self.focus_search_highlights();
                }
            }
            Ok(None) if self.search_worker.is_pending() => {
                ctx.request_repaint_after(Duration::from_millis(20));
            }
            Err(error) => {
                self.focus_search_results = false;
                self.last_query_status = Some(error);
            }
            Ok(None) => {}
        }
    }

    pub(super) fn rebuild_highlights(&mut self) {
        // Callback resources can outlive an open design.
        static NEXT_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        self.net_selection.generation =
            NEXT_GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.net_selection.instances = None;
        self.highlighted = self
            .search_highlighted
            .iter()
            .chain(self.clock_tree_overlay.shape_ids())
            .chain(&self.net_selection.highlighted)
            .copied()
            .collect();
    }

    fn focus_search_highlights(&mut self) {
        if !self.search_highlighted.is_empty() {
            self.pending_focus = focus_target_for_shape_ids(&self.search_highlighted, |id| {
                self.db.find_shape(id).map(|shape| shape.bbox)
            });
        }
    }

    fn focus_highlighted_shapes(&mut self) {
        if self.highlighted.is_empty() {
            return;
        }
        self.pending_focus = focus_target_for_shape_ids(&self.highlighted, |shape_id| {
            self.db.find_shape(shape_id).map(|shape| shape.bbox)
        });
    }

    fn select_shape_id_from_input(&mut self) {
        let action = shape_id_lookup_action(&self.shape_id_text, |shape_id| {
            self.db
                .find_shape(shape_id)
                .filter(|shape| is_renderable_shape(shape) && self.shape_is_visible(shape))
                .map(|shape| shape.bbox)
        });
        self.pending_focus = action.pending_focus;
        self.last_query_status = Some(action.message);
    }

    fn drawing_category_shape_count(&self, category: DrawingCategory) -> usize {
        self.drawing_category_counts
            .get()
            .and_then(|counts| counts.objects.get(&category))
            .copied()
            .unwrap_or(0)
    }

    fn visible_shape_count(&self) -> Option<usize> {
        let counts = self.drawing_category_counts.get()?;
        let count_layer = |layer| {
            counts
                .shapes
                .get(&layer)
                .into_iter()
                .flatten()
                .filter(|(category, _)| {
                    category.is_none_or(|c| self.object_visibility.is_category_visible(c))
                })
                .map(|(_, count)| count)
                .sum::<usize>()
        };
        Some(
            count_layer(None)
                + self
                    .layers
                    .iter()
                    .filter(|l| l.visible)
                    .map(|l| count_layer(Some(l.layer_id)))
                    .sum::<usize>(),
        )
    }

    fn queue_selected_pin_label(&mut self, world: Rect32, canvas: egui::Rect) {
        if let Some(candidate) = self.selected_pin_label(world, canvas) {
            self.label_collector.insert(candidate);
        }
    }

    pub(super) fn selected_pin_label(
        &self,
        world: Rect32,
        canvas: egui::Rect,
    ) -> Option<ShapeLabelCandidate> {
        let shape_id = self.selected?;
        let shape = self.db.find_shape(shape_id)?;
        if !self.shape_is_visible(shape) || !self.shape_is_drawn_at_current_zoom(shape) {
            return None;
        }
        let owner = self.db.owner_for_shape(shape)?;
        let owner_type = OwnerType::from_raw(owner.owner_type)?;
        if !matches!(
            owner_type,
            OwnerType::PinPortShape | OwnerType::InstancePinPortShape | OwnerType::IoPinPortShape
        ) {
            return None;
        }
        shape_label_candidate(
            self.db.shape_geometry(shape),
            Some(owner),
            self.db.owner_name(owner),
            true,
            self.highlighted.contains(&shape_id),
            world,
            canvas,
            self.zoom,
            self.pan,
        )
    }

    fn shape_is_visible(&self, shape: &ShapeRecord) -> bool {
        let owner_type = self
            .db
            .owner_for_shape(shape)
            .and_then(|owner| OwnerType::from_raw(owner.owner_type));
        let layer_visible = if shape_uses_layer_visibility(shape, owner_type) {
            self.layers
                .iter()
                .find(|layer| layer.layer_id == shape.layer_id)
                .is_some_and(|layer| layer.visible)
        } else {
            true
        };
        let owner_visible = self
            .db
            .owner_for_shape(shape)
            .and_then(|owner| {
                drawing_category_for_owner_with_context(
                    &self.db,
                    owner,
                    Some(&self.clock_drivers),
                    &self.special_paths,
                )
            })
            .is_none_or(|category| self.object_visibility.is_category_visible(category));
        layer_visible && owner_visible
    }

    fn hidden_drc_layer_names(&self) -> std::collections::HashSet<String> {
        self.layers
            .iter()
            .filter(|layer| !layer.visible)
            .map(|layer| layer.name.to_ascii_lowercase())
            .collect()
    }

    #[cfg(test)]
    fn visible_drc_violation_count(&self, viewport: Option<Rect32>) -> usize {
        let Some(overlay) = &self.drc_overlay else {
            return 0;
        };
        let hidden_layers = self.hidden_drc_layer_names();
        let visible_types: std::collections::HashSet<&str> = overlay
            .type_states
            .iter()
            .filter(|s| s.visible)
            .map(|s| s.name.as_str())
            .collect();

        let is_visible = |v: &DrcViolation| {
            !hidden_layers.contains(v.layer.as_str()) && visible_types.contains(v.drc_type.as_str())
        };

        if let Some(vp) = viewport {
            let vp_aabb = rstar::AABB::from_corners([vp.lx, vp.ly], [vp.hx, vp.hy]);
            overlay
                .rtree
                .locate_in_envelope_intersecting(vp_aabb)
                .filter(|node| is_visible(&overlay.violations[node.index]))
                .count()
        } else {
            overlay.violations.iter().filter(|v| is_visible(v)).count()
        }
    }

    // drc_violation_is_visible and antenna_violation_is_visible were removed for performance reasons.

    fn shape_is_drawn_at_current_zoom(&self, shape: &ShapeRecord) -> bool {
        let owner_type = self.db.owner_for_shape(shape).and_then(|owner| {
            let owner_type = OwnerType::from_raw(owner.owner_type)?;
            Some(owner_type)
        });
        if owner_type.is_some_and(|owner_type| {
            matches!(owner_type, OwnerType::TrackGrid | OwnerType::GCellGrid)
                && self.has_parameterized_grid_metadata(owner_type)
        }) {
            return false;
        }
        self.zoom > 1.25
            || self
                .db
                .owner_for_shape(shape)
                .is_some_and(|owner| self.special_paths.contains_detail(owner))
            || owner_type
                .map(|owner_type| !is_context_owner_type(owner_type as u8))
                .unwrap_or(true)
    }

    fn has_parameterized_grid_metadata(&self, owner_type: OwnerType) -> bool {
        self.db
            .grid_metadata()
            .iter()
            .any(|grid| grid_owner_type(grid) == Some(owner_type))
    }

    fn apply_object_visibility(&mut self) {
        self.selected = retain_existing_shape_id(self.selected, |shape_id| {
            self.db
                .find_shape(shape_id)
                .is_some_and(|shape| self.shape_is_visible(shape))
        });
    }

    fn pick_shape_at(
        &self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        query_layer_ids: &[LayerId],
    ) -> Option<ShapeId> {
        let hit = screen_to_world_rect(
            egui::Rect::from_min_max(pos, pos),
            world,
            canvas,
            self.zoom,
            self.pan,
        );
        let point = chip_model::Point32 {
            x: hit.lx,
            y: hit.ly,
        };
        if self.edit_enabled {
            let tolerance = edit_pick_tolerance_dbu(world, canvas, self.zoom);
            if let Some(shape_id) = self.pick_editable_instance_bbox_at(point, tolerance) {
                return Some(shape_id);
            }
        }
        self.db
            .pick_top_shape(query_layer_ids, point)
            .filter(|shape_id| {
                self.db.find_shape(*shape_id).is_some_and(|shape| {
                    self.shape_is_visible(shape) && self.shape_is_drawn_at_current_zoom(shape)
                })
            })
    }

    fn pick_editable_instance_bbox_at(
        &self,
        point: Point32,
        tolerance_dbu: i32,
    ) -> Option<ShapeId> {
        if let Some(id) = self
            .macro_staging
            .as_ref()
            .and_then(|staging| staging.edited_shape_at(point, tolerance_dbu))
            .filter(|id| {
                self.db
                    .find_shape(*id)
                    .is_some_and(|shape| self.shape_is_visible(shape))
            })
        {
            return Some(id);
        }
        let point_bbox = Rect32 {
            lx: point.x.saturating_sub(tolerance_dbu),
            ly: point.y.saturating_sub(tolerance_dbu),
            hx: point.x.saturating_add(tolerance_dbu),
            hy: point.y.saturating_add(tolerance_dbu),
        };
        pick_top_editable_instance_bbox(
            self.db
                .query_layer_intersect_records(LAYOUT_GEOMETRY_LAYER, point_bbox)
                .into_iter()
                .filter_map(|shape| {
                    let owner = self.db.owner_for_shape(shape)?;
                    (!self.special_paths.suppressed(&self.db, shape)
                        && self.shape_is_visible(shape)
                        && self.shape_is_drawn_at_current_zoom(shape))
                    .then_some((shape, owner))
                }),
            point,
            tolerance_dbu,
        )
    }

    fn pick_drc_violation_at(
        &self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        viewport: Rect32,
    ) -> Option<usize> {
        let overlay = self.drc_overlay.as_ref()?;

        let hidden_drc_layer_names = self.hidden_drc_layer_names();

        let visible_drc_types: std::collections::HashSet<&str> = overlay
            .type_states
            .iter()
            .filter(|s| s.visible)
            .map(|s| s.name.as_str())
            .collect();

        let vp_aabb =
            rstar::AABB::from_corners([viewport.lx, viewport.ly], [viewport.hx, viewport.hy]);

        let mut best_match: Option<usize> = None;
        for node in overlay.rtree.locate_in_envelope_intersecting(vp_aabb) {
            let violation = &overlay.violations[node.index];
            if !hidden_drc_layer_names.contains(violation.layer.as_str())
                && visible_drc_types.contains(violation.drc_type.as_str())
            {
                let screen =
                    drc_violation_screen_rect(violation, world, canvas, self.zoom, self.pan);
                if screen.expand(5.0).contains(pos) {
                    if let Some(current_best) = best_match {
                        if violation.id > current_best {
                            best_match = Some(violation.id);
                        }
                    } else {
                        best_match = Some(violation.id);
                    }
                }
            }
        }
        best_match
    }

    fn pick_antenna_violation_at(
        &self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        viewport: Rect32,
    ) -> Option<usize> {
        let overlay = self.antenna_overlay.as_ref()?;

        let visible_types: std::collections::HashSet<&str> = overlay
            .type_states
            .iter()
            .filter(|state| state.visible)
            .map(|state| state.name.as_str())
            .collect();
        let viewport_aabb =
            rstar::AABB::from_corners([viewport.lx, viewport.ly], [viewport.hx, viewport.hy]);

        let mut best_match = None;
        for node in overlay.rtree.locate_in_envelope_intersecting(viewport_aabb) {
            let violation = &overlay.violations[node.index];
            if !antenna_layer_is_visible(&self.layers, &violation.layer)
                || !visible_types.contains(violation.antenna_type.as_str())
            {
                continue;
            }
            let screen =
                antenna_violation_screen_rect(violation, world, canvas, self.zoom, self.pan);
            if screen.expand(5.0).contains(pos)
                && best_match.is_none_or(|current| violation.id > current)
            {
                best_match = Some(violation.id);
            }
        }
        best_match
    }

    fn drc_detail_overlay(&mut self, ui: &mut egui::Ui, canvas: egui::Rect) {
        if self.violations.detail_visible(ui, AnalysisTab::Drc) {
            return;
        }
        let (Some(selected_id), Some(overlay)) = (self.selected_drc, &self.drc_overlay) else {
            return;
        };
        let Some(violation) = overlay
            .violations
            .iter()
            .find(|item| item.id == selected_id)
        else {
            self.selected_drc = None;
            return;
        };
        let title = format!("{} / {}", violation.drc_type, violation.layer);
        let lines = drc_detail_lines(violation);

        let ctx = ui.ctx().clone();
        let popup_width = (canvas.width() * 0.34)
            .clamp(340.0, 480.0)
            .min((canvas.width() - 24.0).max(220.0));
        let popup_height = (canvas.height() * 0.3)
            .clamp(190.0, 280.0)
            .min((canvas.height() - 24.0).max(150.0));
        let popup_pos = egui::pos2(
            canvas.left() + 12.0,
            (canvas.bottom() - popup_height - 12.0).max(canvas.top() + 12.0),
        );

        egui::Area::new(egui::Id::new("chip_viewer_drc_detail_popup"))
            .order(egui::Order::Foreground)
            .fixed_pos(popup_pos)
            .show(&ctx, |ui| {
                ui.set_width(popup_width);
                egui::Frame::NONE
                    .fill(ecos_panel())
                    .stroke(egui::Stroke::new(1.0_f32, drc_overlay_primary_color()))
                    .corner_radius(12)
                    .inner_margin(egui::Margin::same(10))
                    .show(ui, |ui| {
                        ui.set_min_size(egui::vec2(popup_width - 20.0, popup_height - 20.0));
                        ui.horizontal(|ui| {
                            ui.label(
                                egui::RichText::new(title)
                                    .strong()
                                    .size(14.0)
                                    .color(ecos_text_primary()),
                            );
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    if ui
                                        .small_button("×")
                                        .on_hover_text("Hide DRC detail")
                                        .clicked()
                                    {
                                        self.selected_drc = None;
                                    }
                                },
                            );
                        });
                        egui::ScrollArea::vertical()
                            .id_salt("chip_viewer_drc_detail_scroll")
                            .max_height(popup_height - 52.0)
                            .auto_shrink([false, false])
                            .show(ui, |ui| {
                                for line in lines {
                                    info_panel_label(ui, line);
                                }
                            });
                    });
            });
    }

    fn antenna_detail_overlay(&mut self, ui: &mut egui::Ui, canvas: egui::Rect) {
        if self.violations.detail_visible(ui, AnalysisTab::Antenna) {
            return;
        }
        let (Some(selected_id), Some(overlay)) = (self.selected_antenna, &self.antenna_overlay)
        else {
            return;
        };
        let Some(violation) = overlay
            .violations
            .iter()
            .find(|item| item.id == selected_id)
        else {
            self.selected_antenna = None;
            return;
        };
        let title = format!("{} / {}", violation.antenna_type, violation.layer);
        let lines = antenna_detail_lines(violation);

        let ctx = ui.ctx().clone();
        let popup_width = (canvas.width() * 0.34)
            .clamp(340.0, 480.0)
            .min((canvas.width() - 24.0).max(220.0));
        let popup_height = (canvas.height() * 0.3)
            .clamp(190.0, 280.0)
            .min((canvas.height() - 24.0).max(150.0));
        let popup_pos = egui::pos2(
            canvas.left() + 12.0,
            (canvas.bottom() - popup_height - 12.0).max(canvas.top() + 12.0),
        );

        egui::Area::new(egui::Id::new("chip_viewer_antenna_detail_popup"))
            .order(egui::Order::Foreground)
            .fixed_pos(popup_pos)
            .show(&ctx, |ui| {
                ui.set_width(popup_width);
                egui::Frame::NONE
                    .fill(ecos_panel())
                    .stroke(egui::Stroke::new(1.0_f32, antenna_overlay_primary_color()))
                    .corner_radius(12)
                    .inner_margin(egui::Margin::same(10))
                    .show(ui, |ui| {
                        ui.set_min_size(egui::vec2(popup_width - 20.0, popup_height - 20.0));
                        ui.horizontal(|ui| {
                            ui.label(
                                egui::RichText::new(title)
                                    .strong()
                                    .size(14.0)
                                    .color(ecos_text_primary()),
                            );
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    if ui
                                        .small_button("×")
                                        .on_hover_text("Hide Antenna detail")
                                        .clicked()
                                    {
                                        self.selected_antenna = None;
                                    }
                                },
                            );
                        });
                        egui::ScrollArea::vertical()
                            .id_salt("chip_viewer_antenna_detail_scroll")
                            .max_height(popup_height - 52.0)
                            .auto_shrink([false, false])
                            .show(ui, |ui| {
                                for line in lines {
                                    info_panel_label(ui, line);
                                }
                            });
                    });
            });
    }
}

fn wire_tool_cursor_icon(
    tool: wire_edit::WireTool,
    dragging: bool,
    can_mutate: bool,
) -> egui::CursorIcon {
    use wire_edit::WireTool;
    if !can_mutate {
        return egui::CursorIcon::Default;
    }
    match tool {
        WireTool::Select => egui::CursorIcon::Default,
        WireTool::Draw | WireTool::Via => egui::CursorIcon::Crosshair,
        WireTool::Move if dragging => egui::CursorIcon::Grabbing,
        WireTool::Move => egui::CursorIcon::Move,
    }
}

#[cfg(test)]
mod tests;
