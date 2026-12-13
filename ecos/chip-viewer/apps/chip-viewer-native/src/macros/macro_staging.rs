//! Staging state for manual macro placement in the layout edit session.
//!
//! After preFloorplan every instance is unplaced, and the geometry snapshot
//! skips unplaced instances, so the Electron bridge publishes a macro staging
//! manifest (built from the step DEF and master metadata). This module owns
//! the viewer-side state for those macros: the staging row extending left
//! from the die origin, an aggregate placeholder for unplaced standard cells
//! parked just outside the die to the right of its bottom-right corner,
//! multi-selection, placement constraints, and reconciliation against
//! snapshots that already contain placed macros.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::Arc;

#[cfg(any(test, feature = "legacy-comparison"))]
use chip_model::{OwnerRef, OwnerType, ShapeRecord};
use chip_model::{Point32, Rect32};
use chip_view_backend::macro_plan::{
    macro_saved_rect, macro_staging_slots, stdcell_staging_rect, MacroStageSize,
};
use chip_view_backend::{
    BackendSession, PlacementInstance, QueryRect, SavedMacroOrigin, StagedMacroSlot,
};
#[cfg(any(test, feature = "legacy-comparison"))]
use chip_view_db::ChipViewDb;
use serde::Deserialize;

use crate::macro_ops::native_macro_plan::coordinates;
use crate::macro_ops::{MacroOpQueue, PlacementStatus, PlannedMacroMove};
use crate::macro_orient::{MacroOrientation, MasterSymmetry};

/// Layout geometry lives on layer 0; see `LAYOUT_GEOMETRY_LAYER` in app.rs.
const LAYOUT_GEOMETRY_LAYER: u16 = 0;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MacroStagingManifestFile {
    #[serde(default)]
    schema: u32,
    #[serde(default)]
    die_area: Option<Rect32>,
    #[serde(default)]
    dbu_per_micron: Option<u32>,
    #[serde(default)]
    macros: Vec<MacroStagingEntryFile>,
    #[serde(default)]
    saved_macros_microns: Vec<SavedMacroMicronEntry>,
    #[serde(default)]
    stdcell_staging: Option<StdcellStagingFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StdcellStagingFile {
    #[serde(default)]
    count: u64,
    #[serde(default)]
    area_dbu: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MacroStagingEntryFile {
    name: String,
    #[serde(default)]
    master: String,
    #[serde(default)]
    width_dbu: i64,
    #[serde(default)]
    height_dbu: i64,
    #[serde(default)]
    orient: Option<String>,
    #[serde(default)]
    placed: bool,
    #[serde(default)]
    saved_placement: Option<SavedMacroPlacementFile>,
}

#[derive(Deserialize)]
struct SavedMacroMicronEntry {
    instance: String,
    orientation: String,
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedMacroPlacementFile {
    x_dbu: i32,
    y_dbu: i32,
}

/// A selected or manipulated macro: either a placed snapshot shape or an
/// unplaced macro in the staging row.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum MacroTarget {
    Placed(String),
    Staged(String),
}

impl MacroTarget {
    pub(crate) fn name(&self) -> &str {
        match self {
            Self::Placed(name) | Self::Staged(name) => name,
        }
    }
}

/// Ordered macro selection. A set alone cannot represent "first selected",
/// which is part of the alignment and spacing contract.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct MacroSelection {
    order: Vec<MacroTarget>,
    members: BTreeSet<MacroTarget>,
}

impl MacroSelection {
    pub(crate) fn clear(&mut self) {
        self.order.clear();
        self.members.clear();
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    pub(crate) fn contains(&self, target: &MacroTarget) -> bool {
        self.members.contains(target)
    }

    pub(crate) fn insert(&mut self, target: MacroTarget) -> bool {
        if self.members.insert(target.clone()) {
            self.order.push(target);
            true
        } else {
            false
        }
    }

    pub(crate) fn remove(&mut self, target: &MacroTarget) -> bool {
        if self.members.remove(target) {
            self.order.retain(|existing| existing != target);
            true
        } else {
            false
        }
    }

    pub(crate) fn toggle(&mut self, target: MacroTarget) {
        if !self.remove(&target) {
            self.insert(target);
        }
    }

    pub(crate) fn extend(&mut self, targets: impl IntoIterator<Item = MacroTarget>) {
        for target in targets {
            self.insert(target);
        }
    }

    pub(crate) fn replace(&mut self, targets: impl IntoIterator<Item = MacroTarget>) {
        self.clear();
        self.extend(targets);
    }

    pub(crate) fn first(&self) -> Option<&MacroTarget> {
        self.order.first()
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &MacroTarget> {
        self.order.iter()
    }
}

impl<'a> IntoIterator for &'a MacroSelection {
    type Item = &'a MacroTarget;
    type IntoIter = std::slice::Iter<'a, MacroTarget>;

    fn into_iter(self) -> Self::IntoIter {
        self.order.iter()
    }
}

pub(crate) struct StagedMacro {
    pub name: String,
    pub master: String,
    /// Master width in DBU at R0 orientation.
    pub width: i64,
    /// Master height in DBU at R0 orientation.
    pub height: i64,
    pub orient: MacroOrientation,
    /// Current staging slot rectangle in world (DBU) coordinates.
    pub rect: Rect32,
}

/// Consistent snapshot of one macro used by the operation planners and drag
/// previews.
#[derive(Clone, Debug)]
pub(crate) struct MacroPlacementView {
    pub name: String,
    pub orient: MacroOrientation,
    pub bbox: Rect32,
    pub symmetry: MasterSymmetry,
    pub staged: bool,
}

pub(crate) struct MacroStagingState {
    pub staged: Vec<StagedMacro>,
    pub selection: MacroSelection,
    /// Orientations of macros that already have a placed shape; the snapshot
    /// does not encode instance orientation.
    pub orient_by_name: BTreeMap<String, MacroOrientation>,
    /// Session-local placement status. The staging manifest does not yet
    /// carry the DEF placement status, so this starts from conservative
    /// defaults and is updated as the user applies status changes.
    pub status_by_name: BTreeMap<String, PlacementStatus>,
    pub die_rect: Option<Rect32>,
    pub core_rect: Option<Rect32>,
    pub queue: MacroOpQueue,
    pub message: Option<String>,
    /// Aggregate placeholder for unplaced standard cells just outside the
    /// die, to the right of its bottom-right corner; purely visual, never
    /// selectable or saved.
    pub stdcell_blob: Option<StdcellBlob>,
}

pub(crate) fn native_slot(name: &str, orient: MacroOrientation, rect: Rect32) -> StagedMacroSlot {
    StagedMacroSlot {
        name: name.into(),
        orientation: orient.as_str().into(),
        bounds: QueryRect {
            ll_x: rect.lx,
            ll_y: rect.ly,
            ur_x: rect.hx,
            ur_y: rect.hy,
        },
    }
}

pub(crate) struct NativeMacroPlacement {
    session: Arc<BackendSession>,
}

impl NativeMacroPlacement {
    pub(crate) fn new(session: Arc<BackendSession>) -> Self {
        Self { session }
    }

    pub(crate) fn instance(&self, name: &str) -> Option<PlacementInstance> {
        self.session
            .placement_instance(name)
            .map_err(|err| log::warn!("instance placement: {err}"))
            .ok()
            .flatten()
    }

    pub(crate) fn pick_macro(
        &self,
        point: Point32,
        tolerance_dbu: i32,
    ) -> Result<Option<(MacroTarget, Option<u64>)>, String> {
        self.session
            .pick_macro(point.x, point.y, tolerance_dbu)
            .map(|hit| {
                hit.map(|hit| {
                    if hit.staged {
                        (MacroTarget::Staged(hit.name), None)
                    } else {
                        (MacroTarget::Placed(hit.name), Some(hit.id))
                    }
                })
            })
            .map_err(|error| error.to_string())
    }

    pub(crate) fn placed_instances(
        &self,
        bounds: Rect32,
    ) -> Result<Vec<PlacementInstance>, String> {
        self.session
            .placement_instances_in(&QueryRect {
                ll_x: bounds.lx,
                ll_y: bounds.ly,
                ur_x: bounds.hx,
                ur_y: bounds.hy,
            })
            .map_err(|err| err.to_string())
    }
}

pub(crate) fn placement_rect(bounds: &QueryRect) -> Rect32 {
    Rect32 {
        lx: bounds.ll_x,
        ly: bounds.ll_y,
        hx: bounds.ur_x,
        hy: bounds.ur_y,
    }
}

fn read_staging_manifest(path: &Path) -> Option<MacroStagingManifestFile> {
    let content = std::fs::read_to_string(path).ok()?;
    let manifest: MacroStagingManifestFile = serde_json::from_str(&content).ok()?;
    (manifest.schema == 1).then_some(manifest)
}

/// Visual placeholder covering the unplaced standard-cell population.
pub(crate) struct StdcellBlob {
    pub count: u64,
    /// Blob rectangle in world (DBU) coordinates.
    pub rect: Rect32,
}

impl MacroStagingState {
    /// Loads the staging manifest published by the Electron bridge and
    /// reconciles it against the snapshot. Returns `None` when the file is
    /// unreadable or malformed; the viewer then stays in move-only mode.
    #[cfg(any(test, feature = "legacy-comparison"))]
    pub(crate) fn load(path: &Path, db: &ChipViewDb) -> Option<Self> {
        let manifest = read_staging_manifest(path)?;
        let mut state = Self::from_manifest(manifest, die_rect(db), resolve_core_rect(db))?;
        state.reconcile(db);
        Some(state)
    }

    fn from_manifest(
        manifest: MacroStagingManifestFile,
        die: Option<Rect32>,
        core: Option<Rect32>,
    ) -> Option<Self> {
        let die_rect = die.or(manifest.die_area);
        let mut state = MacroStagingState {
            staged: Vec::new(),
            selection: MacroSelection::default(),
            orient_by_name: BTreeMap::new(),
            status_by_name: BTreeMap::new(),
            die_rect,
            core_rect: core.or(die_rect),
            queue: MacroOpQueue::default(),
            message: None,
            stdcell_blob: None,
        };
        let mut saved_positions = BTreeMap::new();
        for entry in manifest.macros {
            let orient = entry
                .orient
                .as_deref()
                .and_then(MacroOrientation::from_str)
                .unwrap_or(MacroOrientation::R0);
            if entry.placed {
                state.orient_by_name.insert(entry.name.clone(), orient);
                state
                    .status_by_name
                    .insert(entry.name.clone(), PlacementStatus::Fixed);
                continue;
            }
            state
                .status_by_name
                .insert(entry.name.clone(), PlacementStatus::Unplaced);
            if let Some(saved) = entry.saved_placement {
                saved_positions.insert(
                    entry.name.clone(),
                    Point32 {
                        x: saved.x_dbu,
                        y: saved.y_dbu,
                    },
                );
            }
            state.staged.push(StagedMacro {
                name: entry.name,
                master: entry.master,
                width: entry.width_dbu,
                height: entry.height_dbu,
                orient,
                rect: Rect32::default(),
            });
        }
        if let Some(die) = state.die_rect {
            state.layout_staged(die);
            if let Some(stdcell) = manifest.stdcell_staging {
                state.layout_stdcell_blob(die, stdcell.count, stdcell.area_dbu);
            }
        }
        for staged in &mut state.staged {
            let Some(position) = saved_positions.get(&staged.name).copied() else {
                continue;
            };
            let (width, height) = staged.orient.bbox_size(staged.width, staged.height);
            staged.rect = saved_macro_rect(position, width, height)?;
            if state
                .core_rect
                .is_some_and(|core| rect_fits_inside(staged.rect, core))
            {
                state
                    .status_by_name
                    .insert(staged.name.clone(), PlacementStatus::Placed);
            }
        }
        Some(state)
    }

    pub(crate) fn load_native(path: Option<&Path>, source: &NativeMacroPlacement) -> Option<Self> {
        let mut message = None;
        let mut manifest = path
            .and_then(
                |path| match chip_view_backend::read_macro_staging_manifest(path) {
                    Ok(manifest) => Some(MacroStagingManifestFile {
                        schema: manifest.schema,
                        die_area: manifest
                            .has_die_area
                            .then(|| placement_rect(&manifest.die_area)),
                        dbu_per_micron: manifest
                            .has_dbu_per_micron
                            .then_some(manifest.dbu_per_micron),
                        macros: manifest
                            .macros
                            .into_iter()
                            .map(|entry| MacroStagingEntryFile {
                                name: entry.name,
                                master: entry.master,
                                width_dbu: entry.width_dbu,
                                height_dbu: entry.height_dbu,
                                orient: entry.has_orient.then_some(entry.orient),
                                placed: entry.placed,
                                saved_placement: entry.has_saved_placement.then_some(
                                    SavedMacroPlacementFile {
                                        x_dbu: entry.saved_x_dbu,
                                        y_dbu: entry.saved_y_dbu,
                                    },
                                ),
                            })
                            .collect(),
                        saved_macros_microns: manifest
                            .saved_macros_microns
                            .into_iter()
                            .map(|entry| SavedMacroMicronEntry {
                                instance: entry.instance,
                                orientation: entry.orientation,
                                x: entry.x,
                                y: entry.y,
                            })
                            .collect(),
                        stdcell_staging: manifest.has_stdcell_staging.then_some(
                            StdcellStagingFile {
                                count: manifest.stdcell_count,
                                area_dbu: manifest.stdcell_area_dbu,
                            },
                        ),
                    }),
                    Err(error) => {
                        message = Some(format!(
                            "Cannot read macro staging manifest {}: {error}",
                            path.display()
                        ));
                        None
                    }
                },
            )
            .unwrap_or(MacroStagingManifestFile {
                schema: 1,
                die_area: None,
                dbu_per_micron: None,
                macros: Vec::new(),
                saved_macros_microns: Vec::new(),
                stdcell_staging: None,
            });
        let workspace_macros: BTreeSet<_> = manifest
            .saved_macros_microns
            .iter()
            .map(|entry| entry.instance.as_str())
            .collect();
        let mut saved: Vec<_> = manifest
            .macros
            .iter_mut()
            .filter_map(|entry| {
                let origin = entry.saved_placement.take()?;
                if workspace_macros.contains(entry.name.as_str()) {
                    return None;
                }
                Some(SavedMacroOrigin {
                    name: entry.name.clone(),
                    orientation: entry.orient.clone().unwrap_or_else(|| "R0".into()),
                    x: f64::from(origin.x_dbu),
                    y: f64::from(origin.y_dbu),
                    in_microns: false,
                })
            })
            .collect();
        saved.extend(
            manifest
                .saved_macros_microns
                .drain(..)
                .map(|entry| SavedMacroOrigin {
                    name: entry.instance,
                    orientation: entry.orientation,
                    x: entry.x,
                    y: entry.y,
                    in_microns: true,
                }),
        );
        if !saved.is_empty() {
            if let Err(error) = source
                .session
                .initialize_saved_macro_origins(&saved, manifest.dbu_per_micron.unwrap_or(0))
            {
                message = Some(format!("Saved macro placements rejected: {error}"));
            }
        }
        let area = source.session.placement_area().ok()?;
        let instances = source.session.placement_macros().ok()?;
        let by_name: BTreeMap<_, _> = instances
            .iter()
            .map(|item| (item.name.as_str(), item))
            .collect();
        // The sidecar supplies display order and saved origins. Every macro's
        // identity, canonical dimensions and placed status come from ECCDB.
        let mut seen = BTreeSet::new();
        manifest.macros.retain_mut(|entry| {
            if !seen.insert(entry.name.clone()) {
                return false;
            }
            let Some(instance) = by_name.get(entry.name.as_str()) else {
                return false;
            };
            entry.master.clone_from(&instance.master);
            entry.width_dbu = i64::from(instance.width);
            entry.height_dbu = i64::from(instance.height);
            entry.placed = instance.status != 0;
            if entry.placed || entry.orient.is_none() {
                entry.orient = Some(instance.orientation.clone());
            }
            true
        });
        let names: BTreeSet<_> = manifest
            .macros
            .iter()
            .map(|entry| entry.name.clone())
            .collect();
        manifest.macros.extend(
            instances
                .iter()
                .filter(|entry| !names.contains(&entry.name))
                .map(|entry| MacroStagingEntryFile {
                    name: entry.name.clone(),
                    master: entry.master.clone(),
                    width_dbu: i64::from(entry.width),
                    height_dbu: i64::from(entry.height),
                    orient: Some(entry.orientation.clone()),
                    placed: entry.status != 0,
                    saved_placement: None,
                }),
        );
        if manifest.stdcell_staging.is_none() {
            let summary = source.session.unplaced_stdcell_staging();
            manifest.stdcell_staging = Some(StdcellStagingFile {
                count: summary.count,
                area_dbu: summary.area_dbu,
            });
        }
        let mut state = Self::from_manifest(
            manifest,
            area.has_die.then(|| placement_rect(&area.die)),
            area.has_core.then(|| placement_rect(&area.core)),
        )?;
        state.message = message;
        for entry in instances {
            if entry.status == 0 {
                continue;
            }
            state.set_status(
                &entry.name,
                if entry.status == 1 {
                    PlacementStatus::Placed
                } else {
                    PlacementStatus::Fixed
                },
            );
            if let Some(orientation) = MacroOrientation::from_str(&entry.orientation) {
                state.orient_by_name.insert(entry.name, orientation);
            }
        }
        state.reconcile_native(source);
        let slots: Vec<_> = state
            .staged
            .iter()
            .map(|entry| native_slot(&entry.name, entry.orient, entry.rect))
            .collect();
        if let Err(error) = source.session.initialize_macro_staging(&slots) {
            state.message = Some(format!("Cannot initialize macro staging: {error}"));
        }
        Some(state)
    }

    /// Assigns each unplaced macro a slot in the row extending left from the
    /// die origin, ordered by manifest order: the first macro's right edge
    /// sits at the die lower-left corner x and every bottom aligns with the
    /// die bottom y.
    pub(crate) fn layout_staged(&mut self, die: Rect32) {
        let sizes: Vec<_> = self
            .staged
            .iter()
            .map(|entry| MacroStageSize {
                width: entry.width,
                height: entry.height,
                quarter_turned: entry.orient.swaps_bbox(),
            })
            .collect();
        let slots = macro_staging_slots(&coordinates(die), &sizes);
        for (entry, slot) in self.staged.iter_mut().zip(slots) {
            entry.rect = staged_rect(slot.rect);
        }
    }

    /// Places the unplaced-stdcell placeholder blob just outside the die to
    /// the right of its bottom-right corner: the blob bottom edge aligns with
    /// the die bottom edge and it extends rightward from the die right edge.
    /// The blob never exceeds a small fraction of the die so it stays a
    /// visual hint rather than a placement obstacle.
    fn layout_stdcell_blob(&mut self, die: Rect32, count: u64, area_dbu: i64) {
        if count == 0 {
            return;
        }
        let preview = stdcell_staging_rect(&coordinates(die), area_dbu);
        self.stdcell_blob = Some(StdcellBlob {
            count,
            rect: staged_rect(preview.rect),
        });
    }

    /// Staging bounds that the canvas world rect must cover (staging row and
    /// stdcell blob).
    pub(crate) fn expanded_world(&self, base: Rect32) -> Rect32 {
        let mut world = base;
        for macro_entry in &self.staged {
            world.include(macro_entry.rect);
        }
        if let Some(blob) = &self.stdcell_blob {
            world.include(blob.rect);
        }
        world
    }

    /// Index of the staged macro whose rectangle contains the point, allowing
    /// `tolerance_dbu` of slop per side so far-out macros stay clickable at
    /// fit zoom. `tolerance_dbu` is 0 for an exact hit test.
    pub(crate) fn staged_index_at(&self, point: Point32, tolerance_dbu: i32) -> Option<usize> {
        self.staged
            .iter()
            .position(|macro_entry| rect_contains_with_slop(macro_entry.rect, point, tolerance_dbu))
    }

    pub(crate) fn staged_target_at(
        &self,
        point: Point32,
        tolerance_dbu: i32,
    ) -> Option<MacroTarget> {
        self.staged_index_at(point, tolerance_dbu)
            .and_then(|index| self.staged.get(index))
            .map(|macro_entry| MacroTarget::Staged(macro_entry.name.clone()))
    }

    /// A staged macro is considered placed once its accepted rectangle fits
    /// inside the core. It remains in this list until a later snapshot emits
    /// a real placed shape, but it no longer blocks Save.
    pub(crate) fn unplaced_staged_names(&self) -> Vec<&str> {
        self.staged
            .iter()
            .filter(|macro_entry| {
                self.status_of(&macro_entry.name) == PlacementStatus::Unplaced
                    || self
                        .core_rect
                        .is_none_or(|core| !rect_fits_inside(macro_entry.rect, core))
            })
            .map(|macro_entry| macro_entry.name.as_str())
            .collect()
    }

    pub(crate) fn unplaced_staged_count(&self) -> usize {
        self.unplaced_staged_names().len()
    }

    /// True when the instance name belongs to a block macro: staged here,
    /// placed with a tracked orientation, or backed by a block master.
    #[cfg(any(test, feature = "legacy-comparison"))]
    pub(crate) fn is_macro_instance(&self, db: &ChipViewDb, name: &str) -> bool {
        if self
            .staged
            .iter()
            .any(|macro_entry| macro_entry.name == name)
            || self.orient_by_name.contains_key(name)
        {
            return true;
        }
        instance_master_name(db, name)
            .and_then(|master| db.master_by_name(&master))
            .is_some_and(is_block_master)
    }

    /// Orientation tracked for a placed macro, defaulting to R0 when the
    /// manifest did not carry it.
    pub(crate) fn orient_of(&self, name: &str) -> MacroOrientation {
        self.orient_by_name
            .get(name)
            .copied()
            .unwrap_or(MacroOrientation::R0)
    }

    pub(crate) fn status_of(&self, name: &str) -> PlacementStatus {
        if let Some(status) = self.status_by_name.get(name) {
            return *status;
        }
        if let Some(staged) = self.staged.iter().find(|entry| entry.name == name) {
            if self
                .core_rect
                .is_some_and(|core| rect_fits_inside(staged.rect, core))
            {
                return PlacementStatus::Placed;
            }
            return PlacementStatus::Unplaced;
        }
        PlacementStatus::Fixed
    }

    pub(crate) fn set_status(&mut self, name: &str, status: PlacementStatus) {
        self.status_by_name.insert(name.to_owned(), status);
    }

    pub(crate) fn common_selected_status(&self) -> Option<PlacementStatus> {
        let mut statuses = self
            .selection
            .iter()
            .map(|target| self.status_of(target.name()));
        let first = statuses.next()?;
        statuses.all(|status| status == first).then_some(first)
    }

    /// Drops staged macros that now have a placed shape and prunes selection
    /// entries whose shapes disappeared. Called after every snapshot reload.
    #[cfg(any(test, feature = "legacy-comparison"))]
    pub(crate) fn reconcile(&mut self, db: &ChipViewDb) {
        self.reconcile_selection(|name| instance_shape(db, name).is_some());
        self.die_rect = die_rect(db).or(self.die_rect);
        self.core_rect = resolve_core_rect(db).or(self.die_rect);
    }

    pub(crate) fn reconcile_native(&mut self, source: &NativeMacroPlacement) {
        self.reconcile_selection(|name| source.instance(name).is_some_and(|item| item.status != 0));
        if let Ok(area) = source.session.placement_area() {
            self.die_rect = area
                .has_die
                .then(|| placement_rect(&area.die))
                .or(self.die_rect);
            self.core_rect = area
                .has_core
                .then(|| placement_rect(&area.core))
                .or(self.die_rect);
        }
    }

    pub(crate) fn refresh_native_placements(&mut self, source: &NativeMacroPlacement) {
        let Ok(instances) = source.session.placement_macros() else {
            return;
        };
        let instances: BTreeMap<_, _> = instances
            .iter()
            .map(|item| (item.name.as_str(), item))
            .collect();
        for entry in instances.values() {
            if let Some(orient) = MacroOrientation::from_str(&entry.orientation) {
                self.orient_by_name.insert(entry.name.clone(), orient);
            }
            self.set_status(
                &entry.name,
                match entry.status {
                    0 => PlacementStatus::Unplaced,
                    1 => PlacementStatus::Placed,
                    _ => PlacementStatus::Fixed,
                },
            );
        }
        self.staged = source
            .session
            .staged_macro_slots()
            .into_iter()
            .filter_map(|slot| {
                let item = instances.get(slot.name.as_str())?;
                Some(StagedMacro {
                    name: slot.name,
                    master: item.master.clone(),
                    width: i64::from(item.width),
                    height: i64::from(item.height),
                    orient: MacroOrientation::from_str(&slot.orientation)?,
                    rect: placement_rect(&slot.bounds),
                })
            })
            .collect();
        self.reconcile_native(source);
    }

    fn reconcile_selection(&mut self, mut placed: impl FnMut(&str) -> bool) {
        let selected_names: Vec<String> = self
            .selection
            .iter()
            .map(|target| target.name().to_owned())
            .collect();
        self.staged.retain(|macro_entry| !placed(&macro_entry.name));
        let reconciled = selected_names
            .into_iter()
            .filter_map(|name| {
                if placed(&name) {
                    Some(MacroTarget::Placed(name))
                } else if self
                    .staged
                    .iter()
                    .any(|macro_entry| macro_entry.name == name)
                {
                    Some(MacroTarget::Staged(name))
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        self.selection.replace(reconciled);
    }

    /// Gathers the current placement views for every selected macro.
    #[cfg(any(test, feature = "legacy-comparison"))]
    pub(crate) fn selected_placement_views(&self, db: &ChipViewDb) -> Vec<MacroPlacementView> {
        self.placement_views(
            |entry| master_symmetry(db, &entry.master),
            |name| {
                Some((
                    instance_shape(db, name)?.bbox,
                    self.orient_of(name),
                    instance_symmetry(db, name),
                ))
            },
        )
    }

    pub(crate) fn native_placement_views(
        &self,
        source: &NativeMacroPlacement,
    ) -> Vec<MacroPlacementView> {
        let symmetry = |flags: u8| {
            if flags == 0 {
                return MasterSymmetry::default();
            }
            MasterSymmetry {
                x: flags & 1 != 0,
                y: flags & 2 != 0,
                r90: flags & 4 != 0,
            }
        };
        self.placement_views(
            |entry| {
                source
                    .instance(&entry.name)
                    .map_or_else(MasterSymmetry::default, |item| symmetry(item.symmetry))
            },
            |name| {
                let item = source.instance(name).filter(|item| item.status != 0)?;
                Some((
                    placement_rect(&item.bounds),
                    MacroOrientation::from_str(&item.orientation)?,
                    symmetry(item.symmetry),
                ))
            },
        )
    }

    fn placement_views(
        &self,
        mut staged_symmetry: impl FnMut(&StagedMacro) -> MasterSymmetry,
        mut placed: impl FnMut(&str) -> Option<(Rect32, MacroOrientation, MasterSymmetry)>,
    ) -> Vec<MacroPlacementView> {
        let mut views = Vec::new();
        for target in &self.selection {
            match target {
                MacroTarget::Staged(name) => {
                    let Some(macro_entry) = self
                        .staged
                        .iter()
                        .find(|macro_entry| macro_entry.name == *name)
                    else {
                        continue;
                    };
                    views.push(MacroPlacementView {
                        name: macro_entry.name.clone(),
                        orient: macro_entry.orient,
                        bbox: macro_entry.rect,
                        symmetry: staged_symmetry(macro_entry),
                        staged: true,
                    });
                }
                MacroTarget::Placed(name) => {
                    let Some((bbox, orient, symmetry)) = placed(name) else {
                        continue;
                    };
                    views.push(MacroPlacementView {
                        name: name.to_owned(),
                        orient,
                        bbox,
                        symmetry,
                        staged: false,
                    });
                }
            }
        }
        views
    }

    pub(crate) fn selected_placed_count(&self) -> usize {
        self.selection
            .iter()
            .filter(|target| match target {
                MacroTarget::Placed(_) => true,
                MacroTarget::Staged(name) => self
                    .staged
                    .iter()
                    .find(|entry| entry.name == *name)
                    .is_some_and(|entry| {
                        self.core_rect
                            .is_none_or(|core| rect_fits_inside(entry.rect, core))
                    }),
            })
            .count()
    }

    pub(crate) fn staged_names_intersecting_except(
        &self,
        rect: Rect32,
        skipped_names: &BTreeSet<String>,
    ) -> Vec<String> {
        self.staged
            .iter()
            .filter(|entry| !skipped_names.contains(&entry.name))
            .filter(|entry| rects_overlap(entry.rect, rect))
            .map(|entry| entry.name.clone())
            .collect()
    }

    #[cfg(any(test, feature = "legacy-comparison"))]
    pub(crate) fn targets_intersecting(
        &self,
        db: &ChipViewDb,
        rect: Rect32,
    ) -> BTreeSet<MacroTarget> {
        let mut targets = self
            .staged
            .iter()
            .filter(|macro_entry| macro_entry.rect.intersects(rect))
            .map(|macro_entry| MacroTarget::Staged(macro_entry.name.clone()))
            .collect::<BTreeSet<_>>();
        for name in self.orient_by_name.keys() {
            if instance_shape(db, name).is_some_and(|shape| shape.bbox.intersects(rect)) {
                targets.insert(MacroTarget::Placed(name.clone()));
            }
        }
        targets
    }

    pub(crate) fn native_targets_intersecting(
        source: &NativeMacroPlacement,
        rect: Rect32,
    ) -> Result<Vec<MacroTarget>, String> {
        source
            .session
            .macros_in(&QueryRect {
                ll_x: rect.lx,
                ll_y: rect.ly,
                ur_x: rect.hx,
                ur_y: rect.hy,
            })
            .map(|hits| {
                hits.into_iter()
                    .map(|entry| {
                        if entry.staged {
                            MacroTarget::Staged(entry.name)
                        } else {
                            MacroTarget::Placed(entry.name)
                        }
                    })
                    .collect()
            })
            .map_err(|error| error.to_string())
    }

    /// Applies orientation-only operations to macros that still live in the
    /// local staging row and returns the moves that require backend commands.
    pub(crate) fn apply_staged_moves(
        &mut self,
        moves: Vec<PlannedMacroMove>,
    ) -> Vec<PlannedMacroMove> {
        let mut committed = Vec::new();
        for item in moves {
            if item.staged {
                if let Some(macro_entry) = self
                    .staged
                    .iter_mut()
                    .find(|macro_entry| macro_entry.name == item.name)
                {
                    macro_entry.orient = item.orient;
                    macro_entry.rect = item.rect;
                }
            } else {
                committed.push(item);
            }
        }
        committed
    }

    /// Applies an accepted manual drag from the unplaced staging row. Staged
    /// macros have no snapshot shape, so their preview rectangle is the only
    /// source of truth until Save publishes macro locations.
    pub(crate) fn commit_staged_move(
        &mut self,
        name: &str,
        orient: MacroOrientation,
        rect: Rect32,
    ) -> bool {
        let Some(macro_entry) = self
            .staged
            .iter_mut()
            .find(|macro_entry| macro_entry.name == name)
        else {
            return false;
        };
        macro_entry.orient = orient;
        macro_entry.rect = rect;
        true
    }
}

fn saved_macro_rect(position: Point32, width: i64, height: i64) -> Option<Rect32> {
    let saved = macro_saved_rect(position.x, position.y, width, height);
    saved.present.then(|| staged_rect(saved.rect))
}

fn staged_rect([lx, ly, hx, hy]: [i32; 4]) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

pub(crate) fn is_block_master(master: &chip_model::MasterMetadata) -> bool {
    master
        .master_type
        .trim()
        .to_ascii_uppercase()
        .starts_with("BLOCK")
}

#[cfg(any(test, feature = "legacy-comparison"))]
fn master_symmetry(db: &ChipViewDb, master: &str) -> MasterSymmetry {
    db.master_by_name(master)
        .map(|metadata| MasterSymmetry::parse(&metadata.symmetry))
        .unwrap_or_default()
}

#[cfg(any(test, feature = "legacy-comparison"))]
fn instance_symmetry(db: &ChipViewDb, instance: &str) -> MasterSymmetry {
    instance_master_name(db, instance)
        .and_then(|master| {
            db.master_by_name(&master)
                .map(|metadata| metadata.symmetry.clone())
        })
        .map(|symmetry| MasterSymmetry::parse(&symmetry))
        .unwrap_or_default()
}

/// Master name for a placed instance.
#[cfg(any(test, feature = "legacy-comparison"))]
pub(crate) fn instance_master_name(db: &ChipViewDb, instance: &str) -> Option<String> {
    let shape = instance_shape(db, instance)?;
    let owner = db.owner_for_shape(shape)?;
    db.instance_master_name(owner).map(str::to_owned)
}

/// The placed `InstanceBBox` shape for an instance name, if any.
#[cfg(any(test, feature = "legacy-comparison"))]
pub(crate) fn instance_shape<'a>(db: &'a ChipViewDb, instance: &str) -> Option<&'a ShapeRecord> {
    db.query_owner_name(instance)
        .into_iter()
        .filter_map(|shape_id| db.find_shape(shape_id))
        .find(|shape| {
            db.owner_for_shape(shape).is_some_and(|owner| {
                OwnerType::from_raw(owner.owner_type) == Some(OwnerType::InstanceBBox)
            })
        })
}

#[cfg(any(test, feature = "legacy-comparison"))]
pub(crate) fn shape_instance_name<'a>(db: &'a ChipViewDb, shape: &ShapeRecord) -> Option<&'a str> {
    db.owner_for_shape(shape)
        .and_then(|owner| db.owner_name(owner))
}

/// Names of placed instances overlapping `bbox`, excluding every instance
/// participating in the same planned batch.
#[cfg(any(test, feature = "legacy-comparison"))]
pub(crate) fn instance_names_intersecting_except(
    db: &ChipViewDb,
    bbox: Rect32,
    skipped_names: &BTreeSet<String>,
) -> Vec<String> {
    db.query_layer_intersect_records(LAYOUT_GEOMETRY_LAYER, bbox)
        .into_iter()
        .filter(|shape| {
            db.owner_for_shape(shape)
                .is_some_and(|owner| owner_type_is(owner, OwnerType::InstanceBBox))
        })
        .filter(|shape| rects_overlap(shape.bbox, bbox))
        .filter_map(|shape| shape_instance_name(db, shape))
        .filter(|name| !skipped_names.contains(*name))
        .map(str::to_owned)
        .collect()
}

#[cfg(any(test, feature = "legacy-comparison"))]
fn owner_type_is(owner: &OwnerRef, expected: OwnerType) -> bool {
    OwnerType::from_raw(owner.owner_type) == Some(expected)
}

#[cfg(any(test, feature = "legacy-comparison"))]
fn die_rect(db: &ChipViewDb) -> Option<Rect32> {
    boundary_rect(db, OwnerType::Die)
}

/// Core boundary used for placement constraints, falling back to the die
/// when the snapshot has no explicit core shape.
#[cfg(any(test, feature = "legacy-comparison"))]
pub(crate) fn resolve_core_rect(db: &ChipViewDb) -> Option<Rect32> {
    boundary_rect(db, OwnerType::Core).or_else(|| boundary_rect(db, OwnerType::Die))
}

#[cfg(any(test, feature = "legacy-comparison"))]
fn boundary_rect(db: &ChipViewDb, expected: OwnerType) -> Option<Rect32> {
    let query_bounds = db.stats().bbox.unwrap_or(Rect32 {
        lx: i32::MIN / 2,
        ly: i32::MIN / 2,
        hx: i32::MAX / 2,
        hy: i32::MAX / 2,
    });
    db.query_layer_intersect_records(LAYOUT_GEOMETRY_LAYER, query_bounds)
        .into_iter()
        .find(|shape| {
            db.owner_for_shape(shape)
                .is_some_and(|owner| owner_type_is(owner, expected))
        })
        .map(|shape| shape.bbox)
}

pub(crate) fn rect_contains_with_slop(rect: Rect32, point: Point32, slop_dbu: i32) -> bool {
    point.x >= rect.lx.saturating_sub(slop_dbu)
        && point.x <= rect.hx.saturating_add(slop_dbu)
        && point.y >= rect.ly.saturating_sub(slop_dbu)
        && point.y <= rect.hy.saturating_add(slop_dbu)
}

/// Paints the unplaced-stdcell placeholder blob in screen space. The striped
/// fill marks it as aggregate staging geometry rather than real shapes.
pub(crate) fn paint_stdcell_blob(painter: &egui::Painter, blob: &StdcellBlob, screen: egui::Rect) {
    if !screen.is_positive() {
        return;
    }
    let base = egui::Color32::from_rgb(150, 150, 160);
    painter.rect_filled(
        screen,
        0.0,
        egui::Color32::from_rgba_unmultiplied(150, 150, 160, 40),
    );
    let clipped = painter.with_clip_rect(screen);
    let step = 14.0;
    let mut x = screen.left();
    while x < screen.right() {
        clipped.line_segment(
            [egui::pos2(x, screen.top()), egui::pos2(x, screen.bottom())],
            egui::Stroke::new(
                1.0,
                egui::Color32::from_rgba_unmultiplied(150, 150, 160, 70),
            ),
        );
        x += step;
    }
    painter.rect_stroke(
        screen,
        0.0,
        egui::Stroke::new(1.0, base),
        egui::StrokeKind::Inside,
    );
    let label = format!("{} unplaced stdcells", blob.count);
    painter.text(
        screen.center(),
        egui::Align2::CENTER_CENTER,
        label,
        egui::FontId::proportional(12.0),
        base,
    );
}

/// Strict interior overlap; macros sharing only an edge do not conflict.
pub(crate) fn rects_overlap(a: Rect32, b: Rect32) -> bool {
    a.lx < b.hx && b.lx < a.hx && a.ly < b.hy && b.ly < a.hy
}

/// True when `rect` lies completely within `bounds` (edges may touch).
pub(crate) fn rect_fits_inside(rect: Rect32, bounds: Rect32) -> bool {
    rect.lx >= bounds.lx && rect.ly >= bounds.ly && rect.hx <= bounds.hx && rect.hy <= bounds.hy
}

/// Translates `rect` by the smallest amount that keeps it inside `bounds`.
pub(crate) fn clamp_rect_into(rect: Rect32, bounds: Rect32) -> Rect32 {
    let dx = if rect.hx > bounds.hx {
        bounds.hx - rect.hx
    } else if rect.lx < bounds.lx {
        bounds.lx - rect.lx
    } else {
        0
    };
    let dy = if rect.hy > bounds.hy {
        bounds.hy - rect.hy
    } else if rect.ly < bounds.ly {
        bounds.ly - rect.ly
    } else {
        0
    };
    Rect32 {
        lx: rect.lx.saturating_add(dx),
        ly: rect.ly.saturating_add(dy),
        hx: rect.hx.saturating_add(dx),
        hy: rect.hy.saturating_add(dy),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_keeps_rect_inside_bounds_by_translation() {
        let bounds = Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        };
        let outside_right = Rect32 {
            lx: 90,
            ly: 10,
            hx: 130,
            hy: 30,
        };
        assert_eq!(
            clamp_rect_into(outside_right, bounds),
            Rect32 {
                lx: 60,
                ly: 10,
                hx: 100,
                hy: 30
            },
        );
        let inside = Rect32 {
            lx: 10,
            ly: 10,
            hx: 30,
            hy: 30,
        };
        assert_eq!(clamp_rect_into(inside, bounds), inside);
    }

    #[test]
    fn manifest_file_deserializes_camel_case_fields() {
        let manifest: MacroStagingManifestFile = serde_json::from_str(
            r#"{
                "schema": 1,
                "dbuPerMicron": 1000,
                "dieArea": { "lx": 0, "ly": 0, "hx": 52000, "hy": 53000 },
                "macros": [
                    {
                        "name": "u_rom01",
                        "master": "ROM_16x8",
                        "widthDbu": 12000,
                        "heightDbu": 8000,
                        "orient": "R0",
                        "placed": false,
                        "savedPlacement": { "xDbu": 12000, "yDbu": 16000 }
                    }
                ],
                "stdcellStaging": { "count": 42, "areaDbu": 900 }
            }"#,
        )
        .expect("manifest parses");

        assert_eq!(manifest.schema, 1);
        assert_eq!(
            manifest.die_area,
            Some(Rect32 {
                lx: 0,
                ly: 0,
                hx: 52000,
                hy: 53000,
            })
        );
        let entry = &manifest.macros[0];
        assert_eq!(entry.name, "u_rom01");
        assert_eq!(entry.width_dbu, 12000);
        assert_eq!(entry.height_dbu, 8000);
        assert!(!entry.placed);
        assert_eq!(
            entry
                .saved_placement
                .as_ref()
                .map(|saved| (saved.x_dbu, saved.y_dbu)),
            Some((12000, 16000))
        );
        let stdcell = manifest.stdcell_staging.expect("stdcell staging");
        assert_eq!(stdcell.count, 42);
        assert_eq!(stdcell.area_dbu, 900);
    }

    #[test]
    fn manifest_file_omits_stdcell_staging_when_absent() {
        let manifest: MacroStagingManifestFile =
            serde_json::from_str(r#"{ "schema": 1, "macros": [] }"#)
                .expect("legacy manifest parses");
        assert!(manifest.stdcell_staging.is_none());
    }

    #[test]
    fn saved_macro_rect_uses_oriented_dimensions() {
        let (width, height) = MacroOrientation::R0.bbox_size(400, 300);
        assert_eq!(
            saved_macro_rect(Point32 { x: 100, y: 200 }, width, height),
            Some(Rect32 {
                lx: 100,
                ly: 200,
                hx: 500,
                hy: 500,
            })
        );
        let (width, height) = MacroOrientation::R90.bbox_size(400, 300);
        assert_eq!(
            saved_macro_rect(Point32 { x: 100, y: 200 }, width, height),
            Some(Rect32 {
                lx: 100,
                ly: 200,
                hx: 400,
                hy: 600,
            })
        );
    }

    #[test]
    fn saved_macro_rect_rejects_invalid_sizes_and_overflow() {
        assert_eq!(saved_macro_rect(Point32 { x: 0, y: 0 }, 0, 10), None);
        assert_eq!(saved_macro_rect(Point32 { x: i32::MAX, y: 0 }, 1, 10), None);
    }

    #[test]
    fn overlap_detection_excludes_touching_edges() {
        let a = Rect32 {
            lx: 0,
            ly: 0,
            hx: 10,
            hy: 10,
        };
        let touching = Rect32 {
            lx: 10,
            ly: 0,
            hx: 20,
            hy: 10,
        };
        let overlapping = Rect32 {
            lx: 5,
            ly: 5,
            hx: 15,
            hy: 15,
        };
        assert!(!rects_overlap(a, touching));
        assert!(rects_overlap(a, overlapping));
    }

    fn staged_state(sizes: &[(i64, i64)]) -> MacroStagingState {
        MacroStagingState {
            staged: sizes
                .iter()
                .enumerate()
                .map(|(index, &(width, height))| StagedMacro {
                    name: format!("u_macro{index}"),
                    master: "BLK".to_string(),
                    width,
                    height,
                    orient: MacroOrientation::R0,
                    rect: Rect32::default(),
                })
                .collect(),
            selection: MacroSelection::default(),
            orient_by_name: BTreeMap::new(),
            status_by_name: BTreeMap::new(),
            die_rect: None,
            core_rect: None,
            queue: MacroOpQueue::default(),
            message: None,
            stdcell_blob: None,
        }
    }

    #[test]
    fn layout_staged_rows_macros_left_from_die_origin() {
        let die = Rect32 {
            lx: 1000,
            ly: 500,
            hx: 51000,
            hy: 5500,
        };
        let mut state = staged_state(&[(400, 300), (200, 100)]);
        state.layout_staged(die);

        // Largest macro is 400 DBU, so the gap is 40 DBU.
        assert_eq!(
            state.staged[0].rect,
            Rect32 {
                lx: 600,
                ly: 500,
                hx: 1000,
                hy: 800,
            },
        );
        assert_eq!(
            state.staged[1].rect,
            Rect32 {
                lx: 360,
                ly: 500,
                hx: 560,
                hy: 600,
            },
        );
    }

    #[test]
    fn explicit_unplaced_status_blocks_save_even_inside_core() {
        let mut state = staged_state(&[(400, 300)]);
        state.core_rect = Some(Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        });
        state.staged[0].rect = Rect32 {
            lx: 100,
            ly: 100,
            hx: 500,
            hy: 400,
        };
        assert!(state.unplaced_staged_names().is_empty());

        state.set_status("u_macro0", PlacementStatus::Unplaced);
        assert_eq!(state.unplaced_staged_names(), vec!["u_macro0"]);
    }

    #[test]
    fn layout_stdcell_blob_parks_right_of_die_bottom_right() {
        let die = Rect32 {
            lx: 0,
            ly: 0,
            hx: 100_000,
            hy: 80_000,
        };
        let mut state = staged_state(&[]);
        state.layout_stdcell_blob(die, 42_000, 900_000_000);
        let blob = state.stdcell_blob.expect("blob");
        assert_eq!(blob.count, 42_000);
        // sqrt(900_000_000) ≈ 30000 clamps to the 5% die cap of 16000.
        assert_eq!(blob.rect.lx, die.hx);
        assert_eq!(blob.rect.ly, die.ly);
        assert_eq!(blob.rect.hx - blob.rect.lx, 16_000);
        assert!(blob.rect.lx >= die.hx);
        assert!(blob.rect.ly >= die.ly);

        let mut empty = staged_state(&[]);
        empty.layout_stdcell_blob(die, 0, 0);
        assert!(empty.stdcell_blob.is_none());
    }

    #[test]
    fn expanded_world_covers_staging_row_and_blob() {
        let die = Rect32 {
            lx: 0,
            ly: 0,
            hx: 10_000,
            hy: 5_000,
        };
        let mut state = staged_state(&[(400, 300)]);
        state.layout_staged(die);
        state.layout_stdcell_blob(die, 10, 100);
        let world = state.expanded_world(die);
        assert!(world.lx <= state.staged[0].rect.lx);
        assert!(world.ly <= die.ly);
        let blob = state.stdcell_blob.expect("blob");
        assert_eq!(world.hx, blob.rect.hx);
        assert!(world.hx > die.hx);
    }

    #[test]
    fn apply_staged_moves_updates_local_preview_and_returns_placed_moves() {
        let mut state = staged_state(&[(400, 300)]);
        state.staged[0].rect = Rect32 {
            lx: -400,
            ly: 0,
            hx: 0,
            hy: 300,
        };
        let staged_move = PlannedMacroMove {
            name: "u_macro0".to_string(),
            orient: MacroOrientation::R90,
            rect: Rect32 {
                lx: -350,
                ly: -50,
                hx: -50,
                hy: 350,
            },
            staged: true,
            placement_status: None,
        };
        let placed_move = PlannedMacroMove {
            name: "u_placed".to_string(),
            orient: MacroOrientation::My,
            rect: Rect32 {
                lx: 100,
                ly: 200,
                hx: 500,
                hy: 500,
            },
            staged: false,
            placement_status: None,
        };

        let committed = state.apply_staged_moves(vec![staged_move.clone(), placed_move.clone()]);

        assert_eq!(state.staged[0].orient, staged_move.orient);
        assert_eq!(state.staged[0].rect, staged_move.rect);
        assert_eq!(committed.len(), 1);
        assert_eq!(committed[0].name, placed_move.name);
        assert_eq!(committed[0].orient, placed_move.orient);
        assert_eq!(committed[0].rect, placed_move.rect);
        assert_eq!(committed[0].staged, placed_move.staged);
    }

    #[test]
    fn apply_staged_moves_ignores_unknown_staged_names() {
        let mut state = staged_state(&[(400, 300)]);
        let original_name = state.staged[0].name.clone();
        let original_orient = state.staged[0].orient;
        let original_rect = state.staged[0].rect;

        let committed = state.apply_staged_moves(vec![PlannedMacroMove {
            name: "missing".to_string(),
            orient: MacroOrientation::R180,
            rect: Rect32 {
                lx: 10,
                ly: 20,
                hx: 410,
                hy: 320,
            },
            staged: true,
            placement_status: None,
        }]);

        assert!(committed.is_empty());
        assert_eq!(state.staged[0].name, original_name);
        assert_eq!(state.staged[0].orient, original_orient);
        assert_eq!(state.staged[0].rect, original_rect);
    }

    #[test]
    fn commit_staged_move_updates_rect_and_orientation() {
        let mut state = staged_state(&[(400, 300)]);
        let name = state.staged[0].name.clone();
        let rect = Rect32 {
            lx: 100,
            ly: 200,
            hx: 500,
            hy: 500,
        };

        assert!(state.commit_staged_move(&name, MacroOrientation::R90, rect));
        assert_eq!(state.staged[0].rect, rect);
        assert_eq!(state.staged[0].orient, MacroOrientation::R90);
        assert!(!state.commit_staged_move("missing", MacroOrientation::R0, rect));
    }

    #[test]
    fn staged_macros_are_unplaced_until_their_rect_is_inside_the_core() {
        let mut state = staged_state(&[(400, 300)]);
        state.core_rect = Some(Rect32 {
            lx: 0,
            ly: 0,
            hx: 1_000,
            hy: 1_000,
        });
        state.staged[0].rect = Rect32 {
            lx: -400,
            ly: 0,
            hx: 0,
            hy: 300,
        };

        assert_eq!(state.unplaced_staged_count(), 1);

        state.staged[0].rect = Rect32 {
            lx: 100,
            ly: 100,
            hx: 500,
            hy: 400,
        };

        assert_eq!(state.unplaced_staged_count(), 0);
        assert!(state.unplaced_staged_names().is_empty());
    }
}
