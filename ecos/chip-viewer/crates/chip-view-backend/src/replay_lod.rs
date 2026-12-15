pub struct ReplayLodSource<'a> {
    pub current: &'a dyn Fn() -> bool,
    pub kind_at: &'a dyn Fn(usize) -> &'a str,
    pub layer_at: &'a dyn Fn(usize) -> &'a str,
    pub band_at: &'a dyn Fn(usize) -> [f32; 2],
}

impl ReplayLodSource<'_> {
    fn is_current(&self) -> bool {
        (self.current)()
    }

    unsafe fn kind(&self, slot: usize) -> &str {
        (self.kind_at)(slot)
    }

    unsafe fn layer(&self, slot: usize) -> &str {
        (self.layer_at)(slot)
    }

    fn band(&self, slot: usize) -> [f32; 2] {
        (self.band_at)(slot)
    }
}

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct ReplayRayBox {
        slot: usize,
        low: [f32; 3],
        high: [f32; 3],
    }

    struct ReplayPickObject {
        slot: usize,
        bounds: [i32; 4],
        from: [f32; 4],
        animation: [f32; 3],
        height: [f32; 2],
        layer: u16,
        drawing_class: u32,
    }

    struct ReplayPickStyle {
        classes: [f32; 4],
        band: [f32; 4],
    }

    struct ReplayPickView {
        from: ReplayPickStyle,
        to: ReplayPickStyle,
        blend: f32,
        progress: f32,
        z_cut: f32,
        z_scale: f32,
    }

    struct ReplayWorldProjection {
        origin: [i64; 2],
        divisor: f64,
    }

    struct ReplayLodInput {
        bounds: [i64; 4],
        placed: bool,
        active: bool,
    }

    struct ReplayLodShape {
        slot: usize,
        bounds: [i32; 4],
    }

    struct ReplayLodBatch {
        world: [i32; 4],
        exact: Vec<ReplayLodShape>,
        overflow: Vec<ReplayLodShape>,
        simplified: bool,
        has_active_band: bool,
        active_band: [f32; 2],
    }

    extern "Rust" {
        type ReplayLodSource<'a>;
        fn is_current(self: &ReplayLodSource<'_>) -> bool;
        // C++ must keep the returned strings within the synchronous planner call.
        unsafe fn kind<'a>(self: &'a ReplayLodSource<'_>, slot: usize) -> &'a str;
        unsafe fn layer<'a>(self: &'a ReplayLodSource<'_>, slot: usize) -> &'a str;
        fn band(self: &ReplayLodSource<'_>, slot: usize) -> [f32; 2];
    }

    unsafe extern "C++" {
        include!("replay_lod.h");
        type ReplayPicker3d;
        fn build_replay_picker_3d(objects: Vec<ReplayPickObject>) -> UniquePtr<ReplayPicker3d>;
        fn pick(
            self: &ReplayPicker3d,
            origin: &[f32; 3],
            direction: &[f32; 3],
            hidden_layers: &[u16],
            view: &ReplayPickView,
        ) -> usize;
        fn pick_replay_3d(origin: &[f32; 3], direction: &[f32; 3], boxes: &[ReplayRayBox])
            -> usize;
        fn replay_world_projection(bounds: &[i64; 4]) -> Result<ReplayWorldProjection>;
        fn project_replay_bounds(
            projection: &ReplayWorldProjection,
            bounds: &[i64; 4],
        ) -> Result<[i32; 4]>;
        fn plan_replay_lod(
            items: &[ReplayLodInput],
            source: &ReplayLodSource<'_>,
            projection: &ReplayWorldProjection,
            frame_bounds: &[i64; 4],
            budget: usize,
        ) -> Result<ReplayLodBatch>;
    }
}

pub use ffi::{
    pick_replay_3d, plan_replay_lod, project_replay_bounds, replay_world_projection,
    ReplayLodInput, ReplayRayBox, ReplayWorldProjection,
};

pub use ffi::{build_replay_picker_3d, ReplayPickObject, ReplayPickStyle, ReplayPickView};
pub type ReplayPicker3d = cxx::UniquePtr<ffi::ReplayPicker3d>;

// The frame worker transfers the immutable picker to the render thread.
unsafe impl Send for ffi::ReplayPicker3d {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_picker_applies_animation_and_visibility_to_the_nearest_object() {
        let picker = build_replay_picker_3d(vec![
            ReplayPickObject {
                slot: 4,
                bounds: [0, 0, 10, 10],
                from: [20.0, 0.0, 30.0, 10.0],
                animation: [0.25, 0.5, 1.0],
                height: [5.0, 6.0],
                layer: 2,
                drawing_class: 2,
            },
            ReplayPickObject {
                slot: 7,
                bounds: [0, 0, 10, 10],
                from: [0.0; 4],
                animation: [0.0; 3],
                height: [0.0, 1.0],
                layer: 1,
                drawing_class: 1,
            },
        ]);
        let style = || ReplayPickStyle {
            classes: [1.0; 4],
            band: [-f32::MAX, f32::MAX, 1.0, 1.0],
        };
        let mut view = ReplayPickView {
            from: style(),
            to: style(),
            blend: 1.0,
            progress: 1.0,
            z_cut: f32::MAX,
            z_scale: 2.0,
        };
        let ray = |x, hidden: &[u16], view: &ReplayPickView| {
            picker.pick(&[x, 5.0, 20.0], &[0.0, 0.0, -1.0], hidden, view)
        };
        assert_eq!(ray(5.0, &[], &view), 4);
        assert_eq!(ray(5.0, &[2], &view), 7);
        view.progress = 0.25;
        assert_eq!(ray(25.0, &[], &view), usize::MAX);
        view.progress = 0.5;
        assert_eq!(ray(15.0, &[], &view), 4);
        view.progress = 1.0;
        view.z_cut = 4.0;
        assert_eq!(ray(5.0, &[], &view), 7);
        view.z_cut = f32::MAX;
        view.to.classes[2] = 0.0;
        assert_eq!(ray(5.0, &[], &view), 7);
        view.blend = 0.5;
        assert_eq!(ray(5.0, &[], &view), 4);

        // From the side, a ray through the clipped portion of a slab must miss.
        view.z_cut = 5.5;
        assert_eq!(
            picker.pick(&[-1.0, 5.0, 11.5], &[1.0, 0.0, 0.0], &[], &view),
            usize::MAX
        );
        assert_eq!(
            picker.pick(&[-1.0, 5.0, 10.5], &[1.0, 0.0, 0.0], &[], &view),
            4
        );
    }

    #[test]
    fn nearest_3d_box_handles_inside_parallel_and_away_rays() {
        let boxes = [
            ReplayRayBox {
                slot: 0,
                low: [2.0, 0.0, 0.0],
                high: [3.0, 1.0, 1.0],
            },
            ReplayRayBox {
                slot: 1,
                low: [0.0, 0.0, 0.0],
                high: [1.0, 1.0, 1.0],
            },
        ];
        assert_eq!(
            pick_replay_3d(&[-1.0, 0.5, 0.5], &[1.0, 0.0, 0.0], &boxes),
            1
        );
        assert_eq!(
            pick_replay_3d(&[2.5, 0.5, 0.5], &[-1.0, 0.0, 0.0], &boxes),
            0
        );
        assert_eq!(
            pick_replay_3d(&[-1.0, 0.5, 0.5], &[-1.0, 0.0, 0.0], &boxes),
            usize::MAX
        );
        assert_eq!(
            pick_replay_3d(&[-1.0, 2.0, 0.5], &[1.0, 0.0, 0.0], &boxes),
            usize::MAX
        );
    }

    #[test]
    fn world_projection_preserves_large_origins_and_rejects_overflow() {
        let bounds = [
            i64::MAX - 100,
            i64::MIN + 100,
            i64::MAX - 90,
            i64::MIN + 110,
        ];
        let projection = replay_world_projection(&bounds).unwrap();
        assert_eq!(projection.origin, [bounds[0], bounds[1]]);
        assert_eq!(
            project_replay_bounds(&projection, &bounds).unwrap(),
            [0, 0, 10, 10]
        );
        let bounds = [i64::MIN, 0, i64::MAX, 0];
        let wide = replay_world_projection(&bounds).unwrap();
        assert_eq!(project_replay_bounds(&wide, &bounds).unwrap()[2], 1_000_000);
        assert!(project_replay_bounds(&projection, &bounds).is_err());
    }
}
