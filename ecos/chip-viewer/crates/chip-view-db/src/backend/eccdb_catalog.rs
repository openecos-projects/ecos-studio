use std::collections::HashMap;

use anyhow::Result;
use chip_model::{
    BusMetadata, ConnectivityMetadata, GridMetadata, GroupMetadata, LayerMetadata, MasterMetadata,
    NetMetadata, SiteMetadata, ViaMetadata,
};
use eccdb_format::{BinaryV3ChunkType as Chunk, NetPod};
use eccdb_reader::{EccdbFile, SymbolTableView};

use super::eccdb::optional;

#[derive(Default)]
pub(super) struct Catalog {
    pub layers: Vec<LayerMetadata>,
    pub sites: Vec<SiteMetadata>,
    pub masters: Vec<MasterMetadata>,
    pub vias: Vec<ViaMetadata>,
    pub grids: Vec<GridMetadata>,
    pub group_count: usize,
}

const FLOORPLAN_GROUP: u16 = 5;

pub(super) fn name(symbols: SymbolTableView<'_>, id: u32) -> String {
    symbols
        .get_bytes(id)
        .ok()
        .flatten()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .unwrap_or_default()
}

fn symmetry(bits: u8) -> String {
    ["X", "Y", "R90"]
        .into_iter()
        .enumerate()
        .filter_map(|(index, axis)| (bits & (1 << index) != 0).then_some(axis))
        .collect::<Vec<_>>()
        .join(" ")
}

const MASTER_TYPES: &[&str] = &[
    "NONE",
    "COVER",
    "COVER BUMP",
    "RING",
    "BLOCK",
    "BLOCK BLACKBOX",
    "BLOCK SOFT",
    "PAD",
    "PAD INPUT",
    "PAD OUTPUT",
    "PAD INOUT",
    "PAD POWER",
    "PAD SPACER",
    "PAD AREAIO",
    "CORE",
    "CORE FEEDTHRU",
    "CORE TIEHIGH",
    "CORE TIELOW",
    "CORE SPACER",
    "CORE ANTENNACELL",
    "CORE WELLTAP",
    "ENDCAP",
    "ENDCAP PRE",
    "ENDCAP POST",
    "ENDCAP TOPLEFT",
    "ENDCAP TOPRIGHT",
    "ENDCAP BOTTOMLEFT",
    "ENDCAP BOTTOMRIGHT",
];

impl Catalog {
    pub(super) fn read(file: &EccdbFile, symbols: SymbolTableView<'_>) -> Result<Self> {
        let symbol = |id| name(symbols, id);
        let mut catalog = Self {
            layers: layer_metadata(file, symbols)?,
            ..Self::default()
        };
        if let Some(sites) = optional(file, Chunk::LibSitesPod, EccdbFile::lib_sites)? {
            catalog.sites.extend(sites.iter().map(|site| {
                SiteMetadata {
                    name: symbol(site.name_sym),
                    site_class: ["NONE", "CORE", "PAD", "CORNER", "VIRTUAL"]
                        .get(site.site_class as usize)
                        .unwrap_or(&"NONE")
                        .to_string(),
                    symmetry: symmetry(site.symmetry),
                    width: site.width,
                    height: site.height,
                    is_overlap: site.flags & 1 != 0,
                    ..Default::default()
                }
            }));
        }
        let masters = optional(file, Chunk::LibMastersPod, EccdbFile::lib_masters)?;
        if let Some(lib) = masters {
            catalog.masters.extend(lib.masters.iter().map(|master| {
                MasterMetadata {
                    name: symbol(master.name_sym),
                    master_type: MASTER_TYPES
                        .get((master.flags & 255) as usize)
                        .unwrap_or(&"NONE")
                        .to_string(),
                    site: catalog
                        .sites
                        .get(master.site_index as usize)
                        .map(|site| site.name.clone())
                        .unwrap_or_default(),
                    symmetry: symmetry(((master.flags >> 8) & 7) as u8),
                    origin_x: master.bbox.xl.into(),
                    origin_y: master.bbox.yl.into(),
                    width: master.bbox.xh.abs_diff(master.bbox.xl),
                    height: master.bbox.yh.abs_diff(master.bbox.yl),
                    term_count: master.term_count,
                    obs_count: master.obs_count.saturating_add(master.polygon_count),
                }
            }));
        }
        let mut layers_by_id = HashMap::with_capacity(catalog.layers.len());
        for layer in &catalog.layers {
            layers_by_id
                .entry(u32::from(layer.layer_id))
                .or_insert(layer);
        }
        let layer_name = |id| {
            layers_by_id
                .get(&id)
                .map(|layer| layer.name.clone())
                .unwrap_or_default()
        };
        if let Some(vias) = optional(file, Chunk::TechViasPod, EccdbFile::tech_vias)? {
            for via in vias.vias.iter() {
                let via_name = symbol(via.name_sym);
                let mut layers = vias
                    .rectangles
                    .subrange(via.rect_first, via.rect_count)?
                    .iter()
                    .map(|rect| rect.layer_id)
                    .collect::<Vec<_>>();
                layers.sort_unstable_by_key(|id| layers_by_id.get(id).map(|layer| layer.order));
                layers.dedup();
                catalog.vias.push(ViaMetadata {
                    name: via_name.clone(),
                    master_name: via_name,
                    via_type: "fixed".into(),
                    bottom_layer: layers.first().map(|&id| layer_name(id)).unwrap_or_default(),
                    cut_layer: layers.get(1).map(|&id| layer_name(id)).unwrap_or_default(),
                    top_layer: layers.get(2).map(|&id| layer_name(id)).unwrap_or_default(),
                    is_default: via.flags & 1 != 0,
                    ..Default::default()
                });
            }
        }
        if let Some(floorplan) = optional(file, Chunk::DesignFloorplanPod, EccdbFile::floorplan)? {
            for row in floorplan.objects.iter() {
                match row.kind {
                    FLOORPLAN_GROUP => {
                        catalog.group_count += 1;
                        continue;
                    }
                    2 | 3 => {}
                    _ => continue,
                }
                catalog.grids.push(GridMetadata {
                    grid_type: if row.kind == 2 { "track" } else { "gcell" }.into(),
                    direction: if row.aux == 0 { "X" } else { "Y" }.into(),
                    index: catalog.grids.len() as u32,
                    start: row.x.into(),
                    step: row.step_x.into(),
                    count: row.count_x,
                    layer_names: floorplan
                        .refs
                        .subrange(row.first, row.count)?
                        .iter()
                        .map(|&id| layer_name(id))
                        .collect(),
                    ..Default::default()
                });
            }
        }
        Ok(catalog)
    }
}

pub(super) fn layer_metadata(
    file: &EccdbFile,
    symbols: SymbolTableView<'_>,
) -> Result<Vec<LayerMetadata>> {
    let Some(layers) = optional(file, Chunk::TechLayersPod, EccdbFile::tech_layers)? else {
        return Ok(Vec::new());
    };
    let mut metadata = Vec::with_capacity(layers.len());
    for layer in layers.iter() {
        metadata.push(LayerMetadata {
            layer_id: layer.id.try_into()?,
            order: layer.order,
            name: name(symbols, layer.name_sym),
            layer_type: [
                "unknown",
                "routing",
                "cut",
                "implant",
                "masterslice",
                "other",
            ]
            .get(layer.r#type as usize)
            .unwrap_or(&"unknown")
            .to_string(),
            direction: ["", "horizontal", "vertical", "diag45", "diag135"]
                .get(layer.dir as usize)
                .unwrap_or(&"")
                .to_string(),
            width: layer.width,
            pitch_x: layer.pitch_x,
            pitch_y: layer.pitch_y,
            min_spacing: layer.min_spacing,
            cut_spacing: if layer.r#type == 2 {
                layer.min_spacing
            } else {
                0
            },
            lef58_rule_count: layer.lef58_count,
            ..Default::default()
        });
    }
    Ok(metadata)
}

fn net_kind(net: &NetPod) -> &'static str {
    const USE: &[&str] = &[
        "none", "signal", "analog", "power", "ground", "clock", "tieoff", "scan", "reset",
    ];
    USE.get(net.r#use as usize).copied().unwrap_or("unknown")
}

pub(super) fn nets(file: &EccdbFile) -> Result<Vec<NetMetadata>> {
    let Some(netlist) = optional(file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)? else {
        return Ok(Vec::new());
    };
    let symbols = file.symbols()?;
    Ok(netlist
        .nets
        .iter()
        .map(|net| NetMetadata {
            name: name(symbols, net.name_sym),
            kind: net_kind(net).into(),
        })
        .collect())
}

pub(super) fn endpoints(
    file: &EccdbFile,
    master_metadata: &[MasterMetadata],
) -> Result<Vec<ConnectivityMetadata>> {
    let Some(netlist) = optional(file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)? else {
        return Ok(Vec::new());
    };
    let symbols = file.symbols()?;
    let symbol = |id| name(symbols, id);
    let instances = optional(file, Chunk::DesignInstancesPod, EccdbFile::instances)?;
    let masters = optional(file, Chunk::LibMastersPod, EccdbFile::lib_masters)?;
    let mut endpoints = Vec::with_capacity(netlist.net_pin_indices.len().min(4096));
    for (index, net) in netlist.nets.iter().enumerate() {
        let net_name = symbol(net.name_sym);
        let net_kind = net_kind(net);
        for &pin_index in netlist.pin_indices(index as u32)?.iter() {
            let Some(pin) = netlist.pins.get(pin_index as usize) else {
                anyhow::bail!("Binary v3 netlist CSR pin index {pin_index} is out of range");
            };
            let mut endpoint = ConnectivityMetadata {
                net_name: net_name.clone(),
                net_kind: net_kind.into(),
                ..Default::default()
            };
            if let Some(inst) =
                instances.and_then(|view| view.records.get(pin.instance_index as usize))
            {
                endpoint.endpoint_type = "instance".into();
                endpoint.instance_name = symbol(inst.name_sym);
                endpoint.master_name = master_metadata
                    .get(inst.master_idx as usize)
                    .map(|master| master.name.clone())
                    .unwrap_or_default();
                endpoint.pin_name = masters
                    .and_then(|lib| lib.terms.get(pin.terminal_index as usize))
                    .map(|term| symbol(term.name_sym))
                    .unwrap_or_default();
            } else if let Some(term) = netlist
                .block_terms
                .get(pin.terminal_index as usize)
                .filter(|_| pin.instance_index == u32::MAX)
            {
                endpoint.endpoint_type = "io".into();
                endpoint.pin_name = symbol(term.name_sym);
            } else {
                continue;
            }
            endpoints.push(endpoint);
        }
    }
    Ok(endpoints)
}

pub(super) fn buses(file: &EccdbFile) -> Result<Vec<BusMetadata>> {
    let Some(netlist) = optional(file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)? else {
        return Ok(Vec::new());
    };
    let symbols = file.symbols()?;
    let symbol = |id| name(symbols, id);
    let mut buses = Vec::with_capacity(netlist.buses.len());
    for bus in netlist.buses.iter() {
        // Bus bit indices are module-local. The public chunk carries
        // bounds and counts but no module-to-design net ID mapping.
        netlist.bus_bits.subrange(bus.bit_first, bus.bit_count)?;
        buses.push(BusMetadata {
            name: symbol(bus.name_sym),
            bus_type: "net".into(),
            left: bus.left.cast_unsigned(),
            right: bus.right.cast_unsigned(),
            net_count: bus.bit_count,
            ..Default::default()
        });
    }
    Ok(buses)
}

pub(super) fn groups(file: &EccdbFile) -> Result<Vec<GroupMetadata>> {
    let Some(floorplan) = optional(file, Chunk::DesignFloorplanPod, EccdbFile::floorplan)? else {
        return Ok(Vec::new());
    };
    let symbols = file.symbols()?;
    let need_instances = floorplan
        .objects
        .iter()
        .any(|row| row.kind == FLOORPLAN_GROUP && row.count > 0);
    let instances = if need_instances {
        optional(file, Chunk::DesignInstancesPod, EccdbFile::instances)?
    } else {
        None
    };
    let mut groups = Vec::new();
    for row in floorplan
        .objects
        .iter()
        .filter(|row| row.kind == FLOORPLAN_GROUP)
    {
        groups.push(GroupMetadata {
            name: name(symbols, row.name_sym),
            instance_count: row.count,
            instance_names: floorplan
                .refs
                .subrange(row.first, row.count)?
                .iter()
                .filter_map(|&index| instances.and_then(|view| view.records.get(index as usize)))
                .map(|inst| name(symbols, inst.name_sym))
                .collect(),
            ..Default::default()
        });
    }
    Ok(groups)
}
