use std::path::{Path, PathBuf};

use anyhow::Result;
use chip_model::*;
use chipgeom_format::GeometryDeltaRecord;
use chipgeom_reader::GeometrySnapshot;

use super::ChipViewBackend;

pub(crate) struct LegacyEcgeomBackend {
    snapshot: GeometrySnapshot,
    metadata: DesignMetadata,
    watch_paths: Vec<PathBuf>,
}

impl LegacyEcgeomBackend {
    pub(crate) fn open(path: impl AsRef<Path>) -> Result<Self> {
        let snapshot = GeometrySnapshot::open(path)?;
        let manifest = snapshot.manifest();
        let metadata = DesignMetadata {
            schema_version: manifest.schema_version,
            design_name: manifest.design_name.clone(),
            design_version: manifest.design_version.clone(),
            dbu_per_micron: manifest.dbu_per_micron,
            manufacture_grid: manifest.manufacture_grid,
            dirty_lod_tile_count: manifest.dirty_lod_tile_count,
            dirty_lod_rebuild_candidate_count: manifest.dirty_lod_rebuild_candidate_count,
            written_side_file_count: manifest.written_side_file_count,
            reused_side_file_count: manifest.reused_side_file_count,
        };
        let watch_paths = std::iter::once(manifest.path.clone())
            .chain(manifest.side_files().map(Path::to_path_buf))
            .collect();
        Ok(Self {
            snapshot,
            metadata,
            watch_paths,
        })
    }
}

impl ChipViewBackend for LegacyEcgeomBackend {
    fn design_metadata(&self) -> &DesignMetadata {
        &self.metadata
    }

    fn source_path(&self) -> &Path {
        &self.snapshot.manifest().path
    }

    fn display_paths(&self) -> &[PathBuf] {
        &self.snapshot.manifest().display
    }

    fn watch_paths(&self) -> &[PathBuf] {
        &self.watch_paths
    }

    fn shapes(&self) -> &[ShapeRecord] {
        self.snapshot.shapes()
    }

    fn owners(&self) -> &[OwnerRef] {
        self.snapshot.owners()
    }

    fn shape_geometry(&self) -> ShapeGeometryView<'_> {
        ShapeGeometryView::PackedPayloads(self.snapshot.payload_bytes())
    }

    fn owner_names(&self) -> OwnerNames<'_> {
        self.snapshot.owner_names()
    }

    fn instance_master_name(&self, owner: &OwnerRef) -> Option<&str> {
        // Preserve the local-name parser's last nonempty value for duplicate keys.
        self.owner_names()
            .get(owner.name_id)?
            .split_whitespace()
            .rev()
            .filter_map(|token| token.strip_prefix("master:"))
            .find(|name| !name.is_empty())
    }

    fn view_tile_records(&self) -> &[GeometryViewTileRecord] {
        self.snapshot.view_tile_records()
    }

    fn layer_metadata(&self) -> &[LayerMetadata] {
        self.snapshot.layer_metadata()
    }

    fn site_metadata(&self) -> &[SiteMetadata] {
        self.snapshot.site_metadata()
    }

    fn master_metadata(&self) -> &[MasterMetadata] {
        self.snapshot.master_metadata()
    }

    fn via_metadata(&self) -> &[ViaMetadata] {
        self.snapshot.via_metadata()
    }

    fn grid_metadata(&self) -> &[GridMetadata] {
        self.snapshot.grid_metadata()
    }

    fn connectivity_metadata(&self) -> &[ConnectivityMetadata] {
        self.snapshot.connectivity_metadata()
    }

    fn net_metadata(&self) -> &[NetMetadata] {
        self.snapshot.net_metadata()
    }

    fn bus_metadata(&self) -> &[BusMetadata] {
        self.snapshot.bus_metadata()
    }

    fn group_metadata(&self) -> &[GroupMetadata] {
        self.snapshot.group_metadata()
    }

    fn drc_source(&self) -> Option<DrcSource<'_>> {
        self.snapshot
            .manifest()
            .drc
            .as_deref()
            .map(DrcSource::Sidecar)
    }

    fn has_clock_tree(&self) -> bool {
        self.snapshot.has_clock_tree_manifest()
    }

    fn clock_tree(&self) -> Result<Option<&ClockTreeSnapshot>> {
        self.snapshot.clock_tree()
    }

    fn mapped_bytes(&self) -> GeometryMappedBytes {
        self.snapshot.mapped_bytes()
    }

    fn delta_stats(&self) -> DeltaStats {
        delta_stats_from_records(self.snapshot.delta_records())
    }
}

fn delta_stats_from_records(records: &[GeometryDeltaRecord]) -> DeltaStats {
    let latest = records.iter().max_by_key(|record| record.sequence_id);
    DeltaStats {
        record_count: records.len(),
        latest_sequence_id: latest.map(|record| record.sequence_id),
        latest_command_id: latest.map(|record| record.command_id),
        latest_shape_id: latest.map(|record| record.shape_id),
        latest_old_version: latest.map(|record| record.old_version),
        latest_new_version: latest.map(|record| record.new_version),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delta_stats_report_latest_delta_record() {
        let records = [
            GeometryDeltaRecord {
                sequence_id: 1,
                command_id: 10,
                shape_id: 40,
                old_version: 1,
                new_version: 2,
                ..GeometryDeltaRecord::default()
            },
            GeometryDeltaRecord {
                sequence_id: 2,
                command_id: 11,
                shape_id: 41,
                old_version: 3,
                new_version: 4,
                ..GeometryDeltaRecord::default()
            },
        ];

        let stats = delta_stats_from_records(&records);

        assert_eq!(stats.record_count, 2);
        assert_eq!(stats.latest_sequence_id, Some(2));
        assert_eq!(stats.latest_command_id, Some(11));
        assert_eq!(stats.latest_shape_id, Some(41));
        assert_eq!(stats.latest_old_version, Some(3));
        assert_eq!(stats.latest_new_version, Some(4));
    }
}
