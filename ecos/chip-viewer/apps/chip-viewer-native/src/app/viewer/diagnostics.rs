use super::*;

impl NetlistDiagnosticCounts {
    fn load(db: &ChipViewDb) -> anyhow::Result<Self> {
        Ok(Self {
            endpoints: db.try_connectivity_metadata()?.len(),
            nets: db.try_net_metadata()?.len(),
            buses: db.try_bus_count()?,
        })
    }
}

impl LoadedViewer {
    pub(super) fn diagnostics_panel(&mut self, ui: &mut egui::Ui) {
        let netlist = self.netlist_diagnostic_counts.get_or_insert_with(|| {
            let counts = Arc::new(OnceLock::new());
            let output = Arc::clone(&counts);
            let db = Arc::clone(&self.db);
            let ctx = ui.ctx().clone();
            if let Err(err) = thread::Builder::new()
                .name("chip-viewer-diagnostics".into())
                .spawn(move || {
                    let _ = output
                        .set(NetlistDiagnosticCounts::load(&db).map_err(|err| format!("{err:#}")));
                    ctx.request_repaint();
                })
            {
                let _ = counts.set(Err(format!("Failed to start netlist diagnostics: {err}")));
            }
            counts
        });
        let netlist = netlist.get();

        section_heading(ui, "DIAGNOSTICS");
        for line in design_metadata_lines(self.db.design_metadata()) {
            info_panel_label(ui, line);
        }
        for line in semantic_metadata_lines(
            self.db.site_metadata().len(),
            self.db.master_metadata().len(),
            self.db.via_metadata().len(),
            self.db.grid_metadata().len(),
            netlist.and_then(|result| result.as_ref().ok()),
            self.db.group_count(),
        ) {
            info_panel_label(ui, line);
        }
        match netlist {
            Some(Ok(_)) => {}
            Some(Err(err)) => info_panel_label(ui, err),
            None => info_panel_label(ui, "Loading netlist counts…"),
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
}
