// SPDX-License-Identifier: MulanPSL-2.0

use serde::{Deserialize, Serialize};

macro_rules! wire_enum {
    ($name:ident: $repr:ident { $($variant:ident = $value:literal,)+ }) => {
        #[repr($repr)]
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name { $($variant = $value,)+ }

        impl $name {
            pub const fn from_raw(value: $repr) -> Option<Self> {
                match value {
                    $($value => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

wire_enum!(BinaryDomainKind: u16 {
    Tech = 1,
    Lib = 2,
    Design = 3,
    Bundle = 4,
});

wire_enum!(BinaryCodec: u8 {
    None = 0,
    Zstd = 1,
    Zlib = 2,
});

wire_enum!(RenderDrawingCategory: u8 {
    InstanceMacro = 0,
    InstanceStdCell = 1,
    InstanceFiller = 2,
    Halo = 3,
    NetSignal = 4,
    NetClock = 5,
    NetOther = 6,
    Vias = 7,
    IoPins = 8,
    Placement = 9,
    Tracks = 10,
    GCells = 11,
    Obstructions = 12,
    Boundaries = 13,
    Fill = 14,
    Regions = 15,
    PdnPower = 16,
    PdnGround = 17,
});

wire_enum!(BinaryV3ChunkType: u32 {
    SymbolTable = 0x0001,
    TechLayersPod = 0x0002,
    TechViasPod = 0x0003,
    LibSitesPod = 0x0004,
    LibMastersPod = 0x0005,
    DesignGlobalPod = 0x0006,
    DesignFloorplanPod = 0x0007,
    DesignInstancesPod = 0x0008,
    DesignNetlistCsrPod = 0x0009,
    DesignCompactRouting = 0x000A,
    DesignGeometryPod = 0x000B,
    RenderLayerShapesPod = 0x000C,
    OverviewTilesPod = 0x000D,
    PackDrcPod = 0x000E,
    PackClockTreePod = 0x000F,
    TechRulesOpaque = 0x1001,
    DesignPinAccessOpaque = 0x1002,
    DesignHierOpaque = 0x1003,
    PackTimingOpaque = 0x1004,
    PackParasiticOpaque = 0x1005,
    PackPowerOpaque = 0x1006,
});

impl RenderDrawingCategory {
    /// Index into the 32-entry category count arrays.
    pub const fn index(self) -> usize {
        self as usize
    }
}

impl BinaryV3ChunkType {
    pub const fn is_opaque(self) -> bool {
        self as u32 >= 0x1000
    }
}
