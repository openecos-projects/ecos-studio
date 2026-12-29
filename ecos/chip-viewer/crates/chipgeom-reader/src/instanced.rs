use std::path::Path;

use anyhow::{ensure, Context, Result};
use chipgeom_format::{
    GeometryFileKind, InstanceRecord, MasterGeomRecord, MasterLocalRectRecord, ShapeId,
    ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord, WireSegmentRecord,
    MASTER_LOCAL_RECT_OBS, MASTER_LOCAL_RECT_PIN, VIA_LOCAL_RECT_TOP,
};

use crate::binary::{open_table, BinaryTable};
use crate::InstancedManifest;

pub struct InstancedTables {
    wire_base_shape_id: ShapeId,
    via_base_shape_id: ShapeId,
    wires: BinaryTable<WireSegmentRecord>,
    masters: BinaryTable<MasterGeomRecord>,
    master_rects: BinaryTable<MasterLocalRectRecord>,
    vias: BinaryTable<ViaMasterGeomRecord>,
    via_rects: BinaryTable<ViaLocalRectRecord>,
    instances: BinaryTable<InstanceRecord>,
    via_instances: BinaryTable<ViaInstanceRecord>,
}

impl InstancedTables {
    pub(crate) fn open(
        manifest: &InstancedManifest,
        schema_version: u32,
        flat_shape_count: u64,
        meta_next_shape_id: ShapeId,
        original_name_record_count: usize,
    ) -> Result<Self> {
        let (wires, masters, master_rects, vias, via_rects, instances, via_instances) =
            std::thread::scope(|scope| -> Result<_> {
                let h_wires = scope.spawn(|| {
                    open_table::<WireSegmentRecord>(
                        &manifest.wires,
                        schema_version,
                        GeometryFileKind::Wires,
                    )
                });
                let h_masters = scope.spawn(|| {
                    open_table::<MasterGeomRecord>(
                        &manifest.masters_geom,
                        schema_version,
                        GeometryFileKind::MasterGeomTable,
                    )
                });
                let h_master_rects = scope.spawn(|| {
                    open_table::<MasterLocalRectRecord>(
                        &manifest.masters_rects,
                        schema_version,
                        GeometryFileKind::MasterGeomRects,
                    )
                });
                let h_vias = scope.spawn(|| {
                    open_table::<ViaMasterGeomRecord>(
                        &manifest.vias_geom,
                        schema_version,
                        GeometryFileKind::ViaGeomTable,
                    )
                });
                let h_via_rects = scope.spawn(|| {
                    open_table::<ViaLocalRectRecord>(
                        &manifest.vias_rects,
                        schema_version,
                        GeometryFileKind::ViaGeomRects,
                    )
                });
                let h_instances = scope.spawn(|| {
                    open_table::<InstanceRecord>(
                        &manifest.instances,
                        schema_version,
                        GeometryFileKind::Instances,
                    )
                });
                let h_via_instances = scope.spawn(|| {
                    open_table::<ViaInstanceRecord>(
                        &manifest.via_instances,
                        schema_version,
                        GeometryFileKind::ViaInstances,
                    )
                });
                Ok((
                    h_wires.join().expect("wires loader panicked")?,
                    h_masters.join().expect("masters_geom loader panicked")?,
                    h_master_rects
                        .join()
                        .expect("masters_rects loader panicked")?,
                    h_vias.join().expect("vias_geom loader panicked")?,
                    h_via_rects.join().expect("vias_rects loader panicked")?,
                    h_instances.join().expect("instances loader panicked")?,
                    h_via_instances
                        .join()
                        .expect("via_instances loader panicked")?,
                ))
            })?;

        let tables = Self {
            wire_base_shape_id: wires.header.reserved0,
            via_base_shape_id: via_instances.header.reserved0,
            wires,
            masters,
            master_rects,
            vias,
            via_rects,
            instances,
            via_instances,
        };
        tables.validate(
            manifest,
            flat_shape_count,
            meta_next_shape_id,
            original_name_record_count,
        )?;
        Ok(tables)
    }

    pub fn wire_base_shape_id(&self) -> ShapeId {
        self.wire_base_shape_id
    }

    pub fn via_base_shape_id(&self) -> ShapeId {
        self.via_base_shape_id
    }

    pub fn wires(&self) -> &[WireSegmentRecord] {
        self.wires.as_slice()
    }

    pub fn masters(&self) -> &[MasterGeomRecord] {
        self.masters.as_slice()
    }

    pub fn master_rects(&self) -> &[MasterLocalRectRecord] {
        self.master_rects.as_slice()
    }

    pub fn vias(&self) -> &[ViaMasterGeomRecord] {
        self.vias.as_slice()
    }

    pub fn via_rects(&self) -> &[ViaLocalRectRecord] {
        self.via_rects.as_slice()
    }

    pub fn instances(&self) -> &[InstanceRecord] {
        self.instances.as_slice()
    }

    pub fn via_instances(&self) -> &[ViaInstanceRecord] {
        self.via_instances.as_slice()
    }

    pub(crate) fn mapped_bytes(&self) -> usize {
        self.wires.mapped_bytes()
            + self.masters.mapped_bytes()
            + self.master_rects.mapped_bytes()
            + self.vias.mapped_bytes()
            + self.via_rects.mapped_bytes()
            + self.instances.mapped_bytes()
            + self.via_instances.mapped_bytes()
    }

    pub(crate) fn owned_bytes(&self) -> usize {
        self.wires.owned_bytes()
            + self.masters.owned_bytes()
            + self.master_rects.owned_bytes()
            + self.vias.owned_bytes()
            + self.via_rects.owned_bytes()
            + self.instances.owned_bytes()
            + self.via_instances.owned_bytes()
    }

    fn validate(
        &self,
        manifest: &InstancedManifest,
        flat_shape_count: u64,
        meta_next_shape_id: ShapeId,
        original_name_record_count: usize,
    ) -> Result<()> {
        ensure!(
            self.wires().len() as u64 == manifest.wire_count,
            "manifest wire_count ({}) does not match {} ({})",
            manifest.wire_count,
            display_name(&manifest.wires),
            self.wires().len()
        );
        ensure!(
            self.instances().len() as u64 == manifest.instance_count,
            "manifest instance_count ({}) does not match {} ({})",
            manifest.instance_count,
            display_name(&manifest.instances),
            self.instances().len()
        );
        ensure!(
            self.via_instances().len() as u64 == manifest.via_instance_count,
            "manifest via_instance_count ({}) does not match {} ({})",
            manifest.via_instance_count,
            display_name(&manifest.via_instances),
            self.via_instances().len()
        );
        ensure!(
            self.masters().len() as u64 == manifest.master_geom_count,
            "manifest master_geom_count ({}) does not match {} ({})",
            manifest.master_geom_count,
            display_name(&manifest.masters_geom),
            self.masters().len()
        );
        ensure!(
            self.vias().len() as u64 == manifest.via_geom_count,
            "manifest via_geom_count ({}) does not match {} ({})",
            manifest.via_geom_count,
            display_name(&manifest.vias_geom),
            self.vias().len()
        );

        // Validate physical ShapeId allocator (mirrors C++ valid_instanced_ids).
        let mut next = flat_shape_count
            .checked_add(1)
            .context("flat shape_id range overflow")?;
        let expected_wire_base = if self.wires().is_empty() { 0 } else { next };
        ensure!(
            self.wire_base_shape_id == expected_wire_base,
            "invalid wire_base_shape_id {} (expected {})",
            self.wire_base_shape_id,
            expected_wire_base
        );
        next = next
            .checked_add(self.wires().len() as u64)
            .context("wire shape_id range overflow")?;

        let expected_via_base = if self.via_instances().is_empty() {
            0
        } else {
            next
        };
        ensure!(
            self.via_base_shape_id == expected_via_base,
            "invalid via_base_shape_id {} (expected {})",
            self.via_base_shape_id,
            expected_via_base
        );
        next = next
            .checked_add(self.via_instances().len() as u64)
            .context("via shape_id range overflow")?;

        for (idx, inst) in self.instances().iter().enumerate() {
            ensure!(
                inst.shape_id == next,
                "instance[{idx}] shape_id {} does not match expected {next}",
                inst.shape_id
            );
            next = next
                .checked_add(1)
                .context("instance shape_id range overflow")?;
            if inst.has_halo != 0 {
                ensure!(
                    inst.halo_shape_id_off == 1,
                    "instance[{idx}] has invalid halo_shape_id_off {}",
                    inst.halo_shape_id_off
                );
                next = next
                    .checked_add(1)
                    .context("instance halo shape_id range overflow")?;
            }
        }
        ensure!(
            next == meta_next_shape_id,
            "physical shape_id end {next} does not match meta.next_shape_id {meta_next_shape_id}"
        );

        // Validate master templates and local rects.
        let master_rects = self.master_rects();
        for (idx, master) in self.masters().iter().enumerate() {
            ensure!(
                master.master_id as usize == idx,
                "master[{idx}] has non-sequential master_id {}",
                master.master_id
            );
            validate_name_id(master.name_id, original_name_record_count, "master.name_id")?;
            ensure!(
                master.pin_rect_count <= master.rect_count,
                "master[{idx}] pin_rect_count ({}) exceeds rect_count ({})",
                master.pin_rect_count,
                master.rect_count
            );
            let start = usize::try_from(master.rect_first).context("master rect_first overflow")?;
            let count = usize::try_from(master.rect_count).context("master rect_count overflow")?;
            let end = start
                .checked_add(count)
                .context("master rect range overflow")?;
            ensure!(
                end <= master_rects.len(),
                "master[{idx}] rect range {start}..{end} exceeds master_rects len {}",
                master_rects.len()
            );
        }
        for (idx, rect) in master_rects.iter().enumerate() {
            ensure!(
                rect.kind == MASTER_LOCAL_RECT_PIN || rect.kind == MASTER_LOCAL_RECT_OBS,
                "master_rect[{idx}] has invalid kind {}",
                rect.kind
            );
            validate_name_id(
                rect.pin_name_id,
                original_name_record_count,
                "master_rect.pin_name_id",
            )?;
        }

        // Validate via templates and local rects.
        let via_rects = self.via_rects();
        for (idx, via) in self.vias().iter().enumerate() {
            ensure!(
                via.via_master_id as usize == idx,
                "via[{idx}] has non-sequential via_master_id {}",
                via.via_master_id
            );
            validate_name_id(
                via.local_name_id,
                original_name_record_count,
                "via_master.local_name_id",
            )?;
            let start = usize::try_from(via.rect_first).context("via rect_first overflow")?;
            let count = usize::try_from(via.rect_count).context("via rect_count overflow")?;
            let end = start
                .checked_add(count)
                .context("via rect range overflow")?;
            ensure!(
                end <= via_rects.len(),
                "via[{idx}] rect range {start}..{end} exceeds via_rects len {}",
                via_rects.len()
            );
        }
        for (idx, rect) in via_rects.iter().enumerate() {
            ensure!(
                rect.part <= VIA_LOCAL_RECT_TOP,
                "via_rect[{idx}] has invalid part {}",
                rect.part
            );
        }

        // Validate instance placements.
        for (idx, inst) in self.instances().iter().enumerate() {
            ensure!(
                (inst.master_id as usize) < self.masters().len(),
                "instance[{idx}] master_id {} out of range ({})",
                inst.master_id,
                self.masters().len()
            );
            ensure!(
                inst.orient <= 7,
                "instance[{idx}] has invalid orientation {}",
                inst.orient
            );
            validate_name_id(inst.name_id, original_name_record_count, "instance.name_id")?;
            validate_name_id(
                inst.local_name_id,
                original_name_record_count,
                "instance.local_name_id",
            )?;
        }

        // Validate via placements.
        for (idx, via) in self.via_instances().iter().enumerate() {
            ensure!(
                (via.via_master_id as usize) < self.vias().len(),
                "via_instance[{idx}] via_master_id {} out of range ({})",
                via.via_master_id,
                self.vias().len()
            );
            ensure!(
                via.orient <= 7,
                "via_instance[{idx}] has invalid orientation {}",
                via.orient
            );
            validate_name_id(
                via.local_name_id,
                original_name_record_count,
                "via_instance.local_name_id",
            )?;
        }

        // Validate wire records.
        for (idx, wire) in self.wires().iter().enumerate() {
            ensure!(
                wire.is_special <= 1,
                "wire[{idx}] has invalid is_special flag {}",
                wire.is_special
            );
        }

        Ok(())
    }
}

fn validate_name_id(name_id: u32, original_name_record_count: usize, label: &str) -> Result<()> {
    if name_id != 0 {
        ensure!(
            (name_id as usize) <= original_name_record_count,
            "{label} ({name_id}) exceeds name_index len ({original_name_record_count})"
        );
    }
    Ok(())
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}
