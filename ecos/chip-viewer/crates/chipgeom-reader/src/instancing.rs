//! Memory-mapped v2 templates and placements. V1 has no instancing sidecars.

use anyhow::{ensure, Result};
use chipgeom_format::{
    GeometryFileKind, InstanceRecord, MasterGeomRecord, MasterLocalRectRecord, ViaInstanceRecord,
    ViaLocalRectRecord, ViaMasterGeomRecord, GEOMETRY_SCHEMA_VERSION_V2,
};

use crate::{GeometryManifest, GeometryMappedBytes, GeometrySnapshot, OptionalRecords};

pub(super) struct Instancing {
    masters_geom: OptionalRecords<MasterGeomRecord>,
    masters_rects: OptionalRecords<MasterLocalRectRecord>,
    vias_geom: OptionalRecords<ViaMasterGeomRecord>,
    vias_rects: OptionalRecords<ViaLocalRectRecord>,
    instances: OptionalRecords<InstanceRecord>,
    via_instances: OptionalRecords<ViaInstanceRecord>,
}

impl Instancing {
    pub(super) fn open(manifest: &GeometryManifest) -> Result<Self> {
        let version = manifest.schema_version;
        let tables = Self {
            masters_geom: OptionalRecords::open(
                manifest.masters_geom.as_deref(),
                GeometryFileKind::MasterGeomTable,
                version,
            )?,
            masters_rects: OptionalRecords::open(
                manifest.masters_rects.as_deref(),
                GeometryFileKind::MasterGeomRects,
                version,
            )?,
            vias_geom: OptionalRecords::open(
                manifest.vias_geom.as_deref(),
                GeometryFileKind::ViaGeomTable,
                version,
            )?,
            vias_rects: OptionalRecords::open(
                manifest.vias_rects.as_deref(),
                GeometryFileKind::ViaGeomRects,
                version,
            )?,
            instances: OptionalRecords::open(
                manifest.instances.as_deref(),
                GeometryFileKind::Instances,
                version,
            )?,
            via_instances: OptionalRecords::open(
                manifest.via_instances.as_deref(),
                GeometryFileKind::ViaInstances,
                version,
            )?,
        };
        if version == GEOMETRY_SCHEMA_VERSION_V2 {
            tables.validate(manifest)?;
        }
        Ok(tables)
    }

    fn validate(&self, manifest: &GeometryManifest) -> Result<()> {
        let masters = self.masters_geom.records();
        let vias = self.vias_geom.records();
        let instances = self.instances.records();
        let via_instances = self.via_instances.records();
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
        ] {
            ensure!(
                declared == Some(actual as u64),
                "manifest {key} does not match record count {actual}"
            );
        }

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
        }
        for (i, via) in via_instances.iter().enumerate() {
            ensure!(
                (via.via_master_id as usize) < vias.len(),
                "via_instances[{i}] via_master_id is out of bounds"
            );
        }
        Ok(())
    }

    pub(super) fn mapped_bytes(&self) -> GeometryMappedBytes {
        GeometryMappedBytes {
            masters_geom: self.masters_geom.mapped_len(),
            masters_rects: self.masters_rects.mapped_len(),
            vias_geom: self.vias_geom.mapped_len(),
            vias_rects: self.vias_rects.mapped_len(),
            instances: self.instances.mapped_len(),
            via_instances: self.via_instances.mapped_len(),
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

    pub fn via_instances(&self) -> &[ViaInstanceRecord] {
        self.instancing.via_instances.records()
    }
}
