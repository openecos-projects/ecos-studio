// SPDX-License-Identifier: MulanPSL-2.0

use bytemuck::Pod;
use eccdb_format::*;

use crate::{table::header, EccdbError, EccdbFile, PodTableView, Result};

macro_rules! chunk_tables {
    ($view:ident, $method:ident, $kind:ident, $header:ty {
        $($field:ident: $row:ty),+ $(,)?
    }) => {
        #[derive(Debug, Clone, Copy)]
        pub struct $view<'a> {
            $(pub $field: PodTableView<'a, $row>,)+
        }

        impl EccdbFile {
            pub fn $method(&self) -> Result<$view<'_>> {
                let bytes = self.raw_chunk(BinaryV3ChunkType::$kind)?;
                let head = header::<$header>(bytes)?;
                Ok($view { $($field: PodTableView::new(bytes, head.$field)?,)+ })
            }
        }
    };
}

chunk_tables!(
    TechViasView,
    tech_vias,
    TechViasPod,
    TechViasHeader {
        vias: TechViaPod,
        rectangles: LayerRectPod,
    }
);
chunk_tables!(
    LibMastersView,
    lib_masters,
    LibMastersPod,
    LibMastersHeader {
        masters: CellMasterPod,
        terms: MasterTermPod,
        rectangles: LayerRectPod,
        polygons: LayerPolygonPod,
        points: PointPod,
    }
);
chunk_tables!(
    FloorplanView,
    floorplan,
    DesignFloorplanPod,
    FloorplanHeader {
        objects: FloorplanObjectPod,
        rectangles: LayerRectPod,
        polygons: LayerPolygonPod,
        points: PointPod,
        refs: u32,
    }
);
chunk_tables!(
    InstancesView,
    instances,
    DesignInstancesPod,
    InstanceTableHeader {
        records: InstancePod,
    }
);
chunk_tables!(
    NetlistCsrView,
    netlist,
    DesignNetlistCsrPod,
    NetlistCsrHeader {
        nets: NetPod,
        block_terms: BlockTermPod,
        block_pins: BlockPinPod,
        pins: NetPinPod,
        net_pin_offsets: u32,
        net_pin_indices: u32,
        buses: BusPod,
        bus_bits: u32,
    }
);
chunk_tables!(
    CompactRoutingView,
    routing,
    DesignCompactRouting,
    CompactRoutingHeader {
        wires: WirePod,
        order: u32,
        segments: RouteSegmentPod,
        vias: RouteViaPod,
        patches: RoutePatchPod,
        points: RoutePointPod,
    }
);
chunk_tables!(
    GeometryView,
    geometry,
    DesignGeometryPod,
    GeometryHeader {
        records: GeometryPod,
        points: PointPod,
    }
);

impl EccdbFile {
    pub fn design_global(&self) -> Result<&DesignGlobalPod> {
        header(self.raw_chunk(BinaryV3ChunkType::DesignGlobalPod)?)
    }

    pub fn tech_layers(&self) -> Result<PodTableView<'_, TechLayerPod>> {
        self.flat_table(BinaryV3ChunkType::TechLayersPod)
    }

    pub fn lib_sites(&self) -> Result<PodTableView<'_, SitePod>> {
        self.flat_table(BinaryV3ChunkType::LibSitesPod)
    }

    fn flat_table<T: Pod>(&self, kind: BinaryV3ChunkType) -> Result<PodTableView<'_, T>> {
        let bytes = self.raw_chunk(kind)?;
        let stride = self.entry(kind).expect("chunk exists").record_stride;
        PodTableView::from_bytes(bytes, stride.into())
    }
}

impl<'a> NetlistCsrView<'a> {
    /// Returns the CSR pin indices for a dense net index.
    pub fn pin_indices(&self, net_index: u32) -> Result<PodTableView<'a, u32>> {
        let index = net_index as usize;
        if index >= self.nets.len() || self.net_pin_offsets.len() != self.nets.len() + 1 {
            return Err(EccdbError::MalformedTable("netlist CSR offsets"));
        }
        let first = *self
            .net_pin_offsets
            .get(index)
            .expect("validated offset count");
        let end = *self
            .net_pin_offsets
            .get(index + 1)
            .expect("validated offset count");
        let count = end
            .checked_sub(first)
            .ok_or(EccdbError::MalformedTable("decreasing netlist CSR offsets"))?;
        self.net_pin_indices.subrange(first, count)
    }
}

/// Binary v3 Morton key, with the signed DBU axes biased before interleaving.
pub fn morton(x: i32, y: i32) -> u64 {
    fn spread(coordinate: i32) -> u64 {
        let mut bits = u64::from(coordinate as u32 ^ 0x8000_0000);
        bits = (bits | bits << 16) & 0x0000_ffff_0000_ffff;
        bits = (bits | bits << 8) & 0x00ff_00ff_00ff_00ff;
        bits = (bits | bits << 4) & 0x0f0f_0f0f_0f0f_0f0f;
        bits = (bits | bits << 2) & 0x3333_3333_3333_3333;
        (bits | bits << 1) & 0x5555_5555_5555_5555
    }
    spread(x) | spread(y) << 1
}
