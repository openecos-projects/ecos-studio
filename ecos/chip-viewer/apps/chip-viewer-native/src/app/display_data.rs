//! Load geometry analyses off the UI thread, including legacy text compatibility.
use super::*;

impl LoadedViewer {
    fn power_map_layout_changed(&self) -> bool {
        self.map_source_geometry_epoch
            .zip(self.native_canvas.as_ref())
            .is_some_and(|(epoch, canvas)| epoch != canvas.session().geometry_epoch())
    }

    pub(super) fn poll_map(&mut self, ctx: &egui::Context) {
        if let Some(receiver) = &self.map_loading {
            match receiver.try_recv() {
                Ok(result) => {
                    self.map_loading = None;
                    match result {
                        Ok(map)
                            if map.data.is_instance_power() && self.power_map_layout_changed() =>
                        {
                            self.map_item_error = Some("This power report uses the layout before the placement edit. Reload the analyzed layout or rerun power analysis to view the overlay.".into());
                        }
                        Ok(map) => self.active_heatmap = Some(map),
                        Err(e) => self.map_item_error = Some(e),
                    }
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.map_loading = None;
                    self.map_item_error = Some("Map loader stopped".into());
                }
                Err(mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(30))
                }
            }
        }
    }
}

// A single decoder bounds memory during rapid map switching. Each request owns
// its reply channel, so superseded results cannot overwrite the latest selection.
pub(super) type MapRequest = (
    MapItem,
    Option<PathBuf>,
    mpsc::Sender<Result<ActiveHeatmap, String>>,
);

pub(super) fn map_worker(
    native: Option<Arc<chip_view_backend::BackendSession>>,
) -> mpsc::Sender<MapRequest> {
    let (sender, requests) = mpsc::channel::<MapRequest>();
    thread::spawn(move || {
        while let Ok(mut request) = requests.recv() {
            while let Ok(newer) = requests.try_recv() {
                request = newer;
            }
            let (item, layout, reply) = request;
            let result = item
                .source
                .load_with_native(layout.as_deref(), native.as_deref())
                .map(|data| ActiveHeatmap::new(item.label, data));
            let _ = reply.send(result);
        }
    });
    sender
}
