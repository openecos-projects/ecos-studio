use super::*;

pub(super) fn heading(ui: &mut egui::Ui, title: &str) {
    ui.add_space(4.0);
    ui.label(
        egui::RichText::new(title)
            .size(11.)
            .strong()
            .color(ecos_text_secondary()),
    );
}

pub(super) fn settings_card(ui: &mut egui::Ui, body: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::new()
        .fill(ui.visuals().faint_bg_color)
        .stroke(egui::Stroke::new(1., ecos_border().gamma_multiply(0.9)))
        .corner_radius(6)
        .inner_margin(egui::Margin::symmetric(8, 6))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            body(ui);
        });
}

pub(super) fn tool_tile_button(
    ui: &mut egui::Ui,
    width: f32,
    tool: WireTool,
    selected: bool,
    enabled: bool,
) -> bool {
    let (label, tip) = match tool {
        WireTool::Select => ("Select (S)", "Select and inspect wires or vias (S)"),
        WireTool::Draw => ("Draw Wire (W)", "Draw orthogonal wire segments (W)"),
        WireTool::Via => ("Insert Via (V)", "Insert a single via or via array (V)"),
        WireTool::Move => (
            "Move / Stretch (M)",
            "Move wire segments or stretch endpoints (M)",
        ),
    };
    let (rect, response) = ui.allocate_exact_size(
        egui::vec2(width, 44.),
        if enabled {
            egui::Sense::click()
        } else {
            egui::Sense::hover()
        },
    );
    response.widget_info(|| egui::WidgetInfo::labeled(egui::WidgetType::Button, enabled, label));
    let painter = ui.painter();
    let accent = ecos_accent();
    let active = selected || (enabled && (response.hovered() || response.has_focus()));
    let ink = if !enabled {
        ecos_text_secondary()
    } else if active {
        accent
    } else {
        ecos_text_primary()
    };
    painter.rect(
        rect,
        7.,
        if selected {
            accent.gamma_multiply(0.14)
        } else {
            ui.visuals().faint_bg_color
        },
        egui::Stroke::new(
            1.,
            if active {
                accent.gamma_multiply(0.55)
            } else {
                ecos_border()
            },
        ),
        egui::StrokeKind::Inside,
    );
    let at = |x, y| egui::pos2(rect.center().x + x, rect.top() + 13. + y);
    let stroke = egui::Stroke::new(1.5, ink);
    match tool {
        WireTool::Select => {
            painter.add(egui::Shape::convex_polygon(
                vec![at(-6., -7.), at(7., 1.), at(0., 2.), at(-3., 7.)],
                ink,
                egui::Stroke::NONE,
            ));
        }
        WireTool::Draw => {
            let points = [at(-7., 5.), at(-7., -5.), at(7., -5.)];
            painter.add(egui::Shape::line(points.to_vec(), stroke));
            for p in points {
                painter.circle_filled(p, 2., ink);
            }
        }
        WireTool::Via => {
            for (offset, size) in [(-2., 13.), (1., 13.), (1., 5.)] {
                painter.rect_stroke(
                    egui::Rect::from_center_size(at(offset, offset), egui::Vec2::splat(size)),
                    1.,
                    stroke,
                    egui::StrokeKind::Inside,
                );
            }
        }
        WireTool::Move => {
            for (x, y) in [(0., 8.), (0., -8.), (8., 0.), (-8., 0.)] {
                painter.arrow(at(0., 0.), egui::vec2(x, y), stroke);
            }
        }
    }
    painter.text(
        egui::pos2(rect.center().x, rect.bottom() - 10.),
        egui::Align2::CENTER_CENTER,
        label,
        egui::FontId::proportional(11.),
        ink,
    );
    response.on_hover_text(tip).clicked() && enabled
}

// Reserve the same value column for combos, segmented controls, and numeric fields.
pub(super) fn property_grid(ui: &mut egui::Ui, id: &str, body: impl FnOnce(&mut egui::Ui)) {
    let width = (ui.available_width() - 48.).max(90.);
    ui.push_id(id, |ui| {
        ui.spacing_mut().combo_width = width;
        egui::Grid::new(id)
            .num_columns(2)
            .min_col_width(40.0)
            .spacing([8., 6.])
            .max_col_width(width)
            .show(ui, body);
    });
}

pub(super) fn field(ui: &mut egui::Ui, name: &str) {
    ui.label(
        egui::RichText::new(name)
            .small()
            .color(ecos_text_secondary()),
    );
}

pub(super) fn segments<T: PartialEq>(
    ui: &mut egui::Ui,
    value: &mut T,
    options: impl IntoIterator<Item = (T, &'static str)>,
) -> bool {
    egui::Frame::NONE
        .fill(ui.visuals().extreme_bg_color)
        .corner_radius(5)
        .inner_margin(2)
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 1.;
                let mut changed = false;
                for (item, label) in options {
                    let selected = *value == item;
                    let text = egui::RichText::new(label)
                        .small()
                        .strong()
                        .color(if selected {
                            ecos_accent()
                        } else {
                            ecos_text_secondary()
                        });
                    if ui
                        .add(
                            egui::Button::new(text)
                                .fill(if selected {
                                    ecos_accent().gamma_multiply(0.15)
                                } else {
                                    egui::Color32::TRANSPARENT
                                })
                                .stroke(egui::Stroke::NONE)
                                .corner_radius(4)
                                .min_size(egui::vec2(40., 22.)),
                        )
                        .clicked()
                        && !selected
                    {
                        *value = item;
                        changed = true;
                    }
                }
                changed
            })
            .inner
        })
        .inner
}

pub(super) fn status_picker(ui: &mut egui::Ui, value: &mut String) -> bool {
    segments(
        ui,
        value,
        [
            ("fixed".into(), "FIXED"),
            ("routed".into(), "ROUTED"),
            ("cover".into(), "COVER"),
        ],
    )
}

pub(super) fn badge(ui: &mut egui::Ui, label: &str, color: egui::Color32) {
    egui::Frame::NONE
        .fill(color.gamma_multiply(0.13))
        .corner_radius(4)
        .inner_margin(egui::Margin::symmetric(4, 1))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(label).small().strong().color(color));
        });
}
pub(super) fn net_picker(
    ui: &mut egui::Ui,
    db: &ChipViewDb,
    current: &mut String,
    filter: &str,
) -> bool {
    let mut changed = false;
    let search_id = ui.make_persistent_id("wire_net_filter");
    egui::ComboBox::from_id_salt("wire_setup_net")
        .truncate()
        .selected_text(if current.is_empty() {
            "Choose net"
        } else {
            current.as_str()
        })
        .show_ui(ui, |ui| {
            let mut search: String = ui.data(|d| d.get_temp(search_id)).unwrap_or_default();
            if ui
                .add(egui::TextEdit::singleline(&mut search).hint_text("Search nets"))
                .changed()
            {
                ui.data_mut(|d| d.insert_temp(search_id, search.clone()));
            }
            let needle = search.to_lowercase();
            for net in db
                .editable_net_metadata()
                .iter()
                .filter(|net| {
                    net_matches(&net.kind, filter)
                        && (needle.is_empty() || net.name.to_lowercase().contains(&needle))
                })
                .take(100)
            {
                ui.horizontal(|ui| {
                    if ui
                        .selectable_label(net.name == *current, &net.name)
                        .clicked()
                    {
                        current.clone_from(&net.name);
                        changed = true;
                        ui.close_menu();
                    }
                    field(ui, if power(&net.kind) { "PG" } else { "SIG" });
                });
            }
        });
    changed
}

pub(super) fn layer_picker(
    ui: &mut egui::Ui,
    label: &str,
    layers: &[LayerUiState],
    value: &mut String,
) -> bool {
    let mut changed = false;
    let mut text = egui::text::LayoutJob::default();
    if let Some(layer) = layers.iter().find(|l| l.name == *value) {
        let format = egui::TextFormat::simple(
            egui::TextStyle::Button.resolve(ui.style()),
            ui.visuals().text_color(),
        );
        text.append(
            "■ ",
            0.,
            egui::TextFormat {
                color: color32(layer.style.rgba),
                ..format.clone()
            },
        );
        let direction = match layer.direction.to_ascii_lowercase().as_str() {
            "horizontal" => "H",
            "vertical" => "V",
            _ => layer.direction.as_str(),
        };
        text.append(&format!("{} ({direction})", layer.name), 0., format);
    } else {
        text = egui::WidgetText::from("Choose metal").into_layout_job(
            ui.style(),
            egui::FontSelection::Default,
            egui::Align::Min,
        );
    }
    egui::ComboBox::from_id_salt(label)
        .truncate()
        .selected_text(text)
        .show_ui(ui, |ui| {
            for layer in layers.iter().filter(|l| metal(l)) {
                ui.horizontal(|ui| {
                    crate::instance_visibility::color_swatch(ui, color32(layer.style.rgba));
                    if ui
                        .selectable_label(
                            *value == layer.name,
                            format!("{} {}", layer.name, layer.direction),
                        )
                        .clicked()
                    {
                        value.clone_from(&layer.name);
                        changed = true;
                        ui.close_menu();
                    }
                });
            }
        });
    changed
}

pub(super) fn via_picker(ui: &mut egui::Ui, db: &ChipViewDb, master: &mut String) -> bool {
    let old = master.clone();
    egui::ComboBox::from_id_salt("wire_setup_via_master")
        .truncate()
        .selected_text(if master.is_empty() {
            "Layer pair"
        } else {
            master.as_str()
        })
        .show_ui(ui, |ui| {
            ui.selectable_value(master, String::new(), "Layer pair");
            for via in db.via_metadata() {
                let name = if via.master_name.is_empty() {
                    &via.name
                } else {
                    &via.master_name
                };
                ui.selectable_value(master, name.clone(), name);
            }
        });
    old != *master
}

pub(super) fn coordinate(
    ui: &mut egui::Ui,
    width: f32,
    dbu: &mut i32,
    scale: Option<u32>,
    minimum: i32,
) -> bool {
    let units = scale.filter(|s| *s > 0);
    let divisor = f64::from(units.unwrap_or(1));
    let mut value = f64::from(*dbu) / divisor;

    let response = ui.add_sized(
        [width, 20.],
        egui::DragValue::new(&mut value)
            .speed(1. / divisor)
            .range(f64::from(minimum) / divisor..=f64::from(i32::MAX) / divisor)
            .suffix(if units.is_some() { " µm" } else { " DBU" }),
    );
    if response.changed() {
        *dbu = (value * divisor).round() as i32;
    }
    response.changed()
}

pub(super) fn cuts(ui: &mut egui::Ui, rows: &mut u32, cols: &mut u32) -> bool {
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 2.;
        ui.spacing_mut().interact_size.x = 26.;
        field(ui, "Rows");
        let a = ui
            .add(egui::DragValue::new(rows).range(1..=u32::MAX))
            .changed();
        field(ui, "× Cols");
        let b = ui
            .add(egui::DragValue::new(cols).range(1..=u32::MAX))
            .changed();
        a || b
    })
    .inner
}
