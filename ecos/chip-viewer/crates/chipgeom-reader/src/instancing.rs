//! Instanced templates and placements. V1 has no instancing sidecars.

use anyhow::{ensure, Context, Result};
use chipgeom_format::{
    GeometryFileKind, InstanceRecord, MasterGeomRecord, MasterLocalRectRecord, ShapeId,
    ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord, WireSegmentRecord,
};

use crate::{GeometryManifest, GeometryMappedBytes, GeometrySnapshot, OptionalRecords};

pub(super) struct Instancing {
    masters_geom: OptionalRecords<MasterGeomRecord>,
    masters_rects: OptionalRecords<MasterLocalRectRecord>,
    vias_geom: OptionalRecords<ViaMasterGeomRecord>,
    vias_rects: OptionalRecords<ViaLocalRectRecord>,
    instances: OptionalRecords<InstanceRecord>,
    via_instances: OptionalRecords<ViaInstanceRecord>,
    wires: OptionalRecords<WireSegmentRecord>,
}

impl Instancing {
    pub(super) fn open(manifest: &GeometryManifest) -> Result<Self> {
        let version = manifest.schema_version;
        let (masters_geom, masters_rects, vias_geom, vias_rects, instances, via_instances, wires) =
            parallel_reads!(
                masters_geom = OptionalRecords::open(
                    manifest.masters_geom.as_deref(),
                    GeometryFileKind::MasterGeomTable,
                    version
                ),
                masters_rects = OptionalRecords::open(
                    manifest.masters_rects.as_deref(),
                    GeometryFileKind::MasterGeomRects,
                    version
                ),
                vias_geom = OptionalRecords::open(
                    manifest.vias_geom.as_deref(),
                    GeometryFileKind::ViaGeomTable,
                    version
                ),
                vias_rects = OptionalRecords::open(
                    manifest.vias_rects.as_deref(),
                    GeometryFileKind::ViaGeomRects,
                    version
                ),
                instances = OptionalRecords::open(
                    manifest.instances.as_deref(),
                    GeometryFileKind::Instances,
                    version
                ),
                via_instances = OptionalRecords::open(
                    manifest.via_instances.as_deref(),
                    GeometryFileKind::ViaInstances,
                    version
                ),
                wires = OptionalRecords::open(
                    manifest.wires.as_deref(),
                    GeometryFileKind::Wires,
                    version
                ),
            )?;
        Ok(Self {
            masters_geom,
            masters_rects,
            vias_geom,
            vias_rects,
            instances,
            via_instances,
            wires,
        })
    }

    pub(super) fn validate(&self, manifest: &GeometryManifest, end: ShapeId) -> Result<()> {
        let masters = self.masters_geom.records();
        let vias = self.vias_geom.records();
        let instances = self.instances.records();
        let via_instances = self.via_instances.records();
        let wires = self.wires.records();
        for (key, declared, actual) in [
            (
                "master_geom_count",
                manifest.master_geom_count,
                masters.len(),
            ),
            ("via_geom_count", manifest.via_geom_count, vias.len()),
            ("instance_count", manifest.instance_count, instances.len()),
            (
                "via_instance_count",
                manifest.via_instance_count,
                via_instances.len(),
            ),
            ("wire_count", manifest.wire_count, wires.len()),
        ] {
            ensure!(
                declared == Some(actual as u64),
                "manifest {key} does not match record count {actual}"
            );
        }

        let mut next = manifest
            .shape_count
            .checked_add(1)
            .context("flat shape ID overflow")?;
        for (base, len) in [
            (self.wires.base_id(), wires.len()),
            (self.via_instances.base_id(), via_instances.len()),
        ] {
            ensure!(
                base == if len == 0 { 0 } else { next } && u32::try_from(len).is_ok(),
                "invalid compact shape ID range"
            );
            next = next
                .checked_add(len as u64)
                .context("compact shape ID overflow")?;
        }
        ensure!(
            wires
                .iter()
                .all(|w| w.is_special <= 1 && w.rect.lx <= w.rect.hx && w.rect.ly <= w.rect.hy),
            "invalid compact wire"
        );

        let master_rects = self.masters_rects.records().len() as u64;
        let via_rects = self.vias_rects.records().len() as u64;
        for (i, master) in masters.iter().enumerate() {
            ensure!(
                u64::from(master.rect_first) + u64::from(master.rect_count) <= master_rects,
                "masters_geom[{i}] rectangle range exceeds masters_rects"
            );
            ensure!(
                master.pin_rect_count <= master.rect_count,
                "masters_geom[{i}] pin_rect_count exceeds rect_count"
            );
        }
        for (i, via) in vias.iter().enumerate() {
            ensure!(
                u64::from(via.rect_first) + u64::from(via.rect_count) <= via_rects,
                "vias_geom[{i}] rectangle range exceeds vias_rects"
            );
        }
        for (i, instance) in instances.iter().enumerate() {
            ensure!(
                (instance.master_id as usize) < masters.len(),
                "instances[{i}] master_id is out of bounds"
            );
            ensure!(
                instance.shape_id == next
                    && (instance.has_halo == 0 || instance.halo_shape_id_off == 1),
                "invalid instance or halo shape ID"
            );
            next = next
                .checked_add(1 + u64::from(instance.has_halo != 0))
                .context("instance shape ID overflow")?;
        }
        ensure!(next == end, "invalid next_shape_id");
        for (i, via) in via_instances.iter().enumerate() {
            ensure!(
                (via.via_master_id as usize) < vias.len(),
                "via_instances[{i}] via_master_id is out of bounds"
            );
            ensure!(via.orient <= 7, "invalid via_instances[{i}] orientation");
        }
        Ok(())
    }

    pub(super) fn decoded_heap_bytes(&self) -> usize {
        self.masters_geom.decoded_len()
            + self.masters_rects.decoded_len()
            + self.vias_geom.decoded_len()
            + self.vias_rects.decoded_len()
            + self.instances.decoded_len()
            + self.via_instances.decoded_len()
            + self.wires.decoded_len()
    }

    pub(super) fn mapped_bytes(&self) -> GeometryMappedBytes {
        GeometryMappedBytes {
            masters_geom: self.masters_geom.mapped_len(),
            masters_rects: self.masters_rects.mapped_len(),
            vias_geom: self.vias_geom.mapped_len(),
            vias_rects: self.vias_rects.mapped_len(),
            instances: self.instances.mapped_len(),
            via_instances: self.via_instances.mapped_len(),
            wires: self.wires.mapped_len(),
            ..Default::default()
        }
    }
}

impl GeometrySnapshot {
    pub fn master_geometries(&self) -> &[MasterGeomRecord] {
        self.instancing.masters_geom.records()
    }

    pub fn master_rects(&self) -> &[MasterLocalRectRecord] {
        self.instancing.masters_rects.records()
    }

    pub fn via_geometries(&self) -> &[ViaMasterGeomRecord] {
        self.instancing.vias_geom.records()
    }

    pub fn via_rects(&self) -> &[ViaLocalRectRecord] {
        self.instancing.vias_rects.records()
    }

    pub fn instances(&self) -> &[InstanceRecord] {
        self.instancing.instances.records()
    }

    pub fn wires(&self) -> &[WireSegmentRecord] {
        self.instancing.wires.records()
    }

    pub fn wire_base_shape_id(&self) -> ShapeId {
        self.instancing.wires.base_id()
    }

    /// Placements in physical ID order, starting at [`Self::via_base_shape_id`].
    pub fn via_instances(&self) -> &[ViaInstanceRecord] {
        self.instancing.via_instances.records()
    }

    /// First physical via ID, or zero for an empty table.
    pub fn via_base_shape_id(&self) -> ShapeId {
        self.instancing.via_instances.base_id()
    }
}
