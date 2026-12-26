use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use chipgeom_format::{
    ClockEdgeKind, ClockNodeKind, ClockNodeRecord, OwnerRef, OwnerType, Point32, Rect32,
    ShapeRecord, ShapeState, CLOCK_NODE_POSITION_VALID,
};
use chipgeom_reader::{ClockTreeSnapshot, ConnectivityMetadata};

use super::{normalize_rect, union_rect, NetMetadataIndex, OwnerNameIndex};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnroutedNetGuide {
    pub net_name: String,
    pub net_kind: String,
    /// The driver pin center for a directed guide, or the centroid otherwise.
    pub hub: Point32,
    /// Sink centers for a directed guide, or all pin centers otherwise.
    /// A shared sink slice can contain the hub, which does not form a flyline.
    pub pin_centers: Arc<[Point32]>,
    pub bbox: Rect32,
    pub directed: bool,
}

#[path = "unrouted_guides_pin_lookup.rs"]
mod pin_lookup;

use pin_lookup::EndpointPinLookup;

pub(super) struct GuideGeometry<'a> {
    pub shapes: &'a [ShapeRecord],
    pub owners: &'a [OwnerRef],
    pub wires: &'a [chipgeom_format::WireSegmentRecord],
}

fn routed_net_names<'a>(
    geometry: &GuideGeometry<'_>,
    name_index: &'a OwnerNameIndex,
) -> BTreeSet<&'a str> {
    let mut routed = BTreeSet::new();
    let mut seen_owners = HashSet::new();
    let flat = geometry
        .shapes
        .iter()
        .filter(|s| s.state == ShapeState::Alive as u8)
        .filter_map(|s| geometry.owners.get(s.owner_index as usize))
        .map(|o| (o.owner_type, o.owner_id));
    let compact = geometry
        .wires
        .iter()
        .map(|w| (w.owner_type() as u8, w.owner_id));
    for (kind, id) in flat.chain(compact) {
        if kind != OwnerType::NetWireSegment as u8 || !seen_owners.insert(id) {
            continue;
        }
        if let Some(name) = name_index.name_for_owner(kind, id) {
            routed.insert(name);
        }
    }
    routed
}

fn rect_center(rect: Rect32) -> Point32 {
    let rect = normalize_rect(rect);
    Point32 {
        x: midpoint_i32(rect.lx, rect.hx),
        y: midpoint_i32(rect.ly, rect.hy),
    }
}

fn point_centroid(points: &[Point32]) -> Point32 {
    let count = points.len().max(1) as i64;
    let sum_x = points.iter().map(|point| i64::from(point.x)).sum::<i64>();
    let sum_y = points.iter().map(|point| i64::from(point.y)).sum::<i64>();
    Point32 {
        x: saturating_i64_to_i32(sum_x / count),
        y: saturating_i64_to_i32(sum_y / count),
    }
}

fn guide_bbox(pin_bboxes: impl IntoIterator<Item = Rect32>, hub: Point32) -> Rect32 {
    let mut bbox = point_bbox(hub);
    for pin_bbox in pin_bboxes {
        bbox = union_rect(bbox, pin_bbox);
    }
    bbox
}

fn point_bbox(point: Point32) -> Rect32 {
    Rect32 {
        lx: point.x,
        ly: point.y,
        hx: point.x,
        hy: point.y,
    }
}

fn midpoint_i32(lhs: i32, rhs: i32) -> i32 {
    saturating_i64_to_i32((i64::from(lhs) + i64::from(rhs)) / 2)
}

fn saturating_i64_to_i32(value: i64) -> i32 {
    value.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

#[derive(Default)]
struct NetGuideInputs<'a> {
    clock_drivers: Option<BTreeMap<u32, BTreeSet<u32>>>,
    endpoints: Vec<&'a ConnectivityMetadata>,
}

pub(super) fn build_unrouted_net_guides<'a>(
    geometry: GuideGeometry<'_>,
    name_index: &OwnerNameIndex,
    net_index: &NetMetadataIndex,
    endpoints: &[ConnectivityMetadata],
    clock_tree: Option<&ClockTreeSnapshot>,
    placed: impl Fn() -> Option<super::instance_pins::PlacedPins<'a>>,
) -> Vec<UnroutedNetGuide> {
    if endpoints.is_empty() && clock_tree.is_none_or(|tree| tree.edges.is_empty()) {
        return Vec::new();
    }

    let routed_nets = routed_net_names(&geometry, name_index);
    let mut nets = BTreeMap::<&str, NetGuideInputs>::new();
    if let Some(tree) = clock_tree {
        for edge in &tree.edges {
            if edge.kind != ClockEdgeKind::Net as u8 {
                continue;
            }
            let Some(net) = tree.string(edge.net_offset, edge.net_size) else {
                continue;
            };
            if net.is_empty() || routed_nets.contains(net) {
                continue;
            }
            let drivers = nets
                .entry(net)
                .or_default()
                .clock_drivers
                .get_or_insert_default();
            if edge.from_node != edge.to_node {
                drivers
                    .entry(edge.from_node)
                    .or_default()
                    .insert(edge.to_node);
            }
        }
    }
    for endpoint in endpoints {
        let net = endpoint.net_name.as_str();
        if !net.is_empty() && !routed_nets.contains(net) {
            nets.entry(net).or_default().endpoints.push(endpoint);
        }
    }

    let mut guides = Vec::new();
    let mut lookup = None;
    let sparse_nodes = OnceCell::new();
    for (
        net,
        NetGuideInputs {
            clock_drivers,
            endpoints,
        },
    ) in nets
    {
        if endpoints.is_empty() && clock_drivers.as_ref().is_none_or(BTreeMap::is_empty) {
            continue;
        }
        let lookup = lookup.get_or_insert_with(|| {
            EndpointPinLookup::from_parts(geometry.shapes, geometry.owners, name_index, placed())
        });
        let net_kind = if clock_drivers.is_some() {
            clock_net_kind(net_index, net)
        } else {
            net_index
                .kind_for_name(net)
                .or_else(|| {
                    endpoints
                        .iter()
                        .map(|endpoint| endpoint.net_kind.trim())
                        .find(|kind| !kind.is_empty())
                })
                .unwrap_or("other")
        };

        // Reconcile CTS and explicit branches before considering fallback. The
        // per-net deduplication sets are released as soon as its guides are built.
        let mut directed = DirectedGuides::default();
        if let Some((tree, drivers)) = clock_tree.zip(clock_drivers) {
            for (driver_id, sink_ids) in drivers {
                let Some(driver) = clock_node(tree, driver_id, &sparse_nodes)
                    .and_then(|node| clock_pin_bbox(lookup, tree, node))
                else {
                    continue;
                };
                let sinks = sink_ids
                    .into_iter()
                    .filter_map(|id| clock_node(tree, id, &sparse_nodes))
                    .filter_map(|node| clock_pin_bbox(lookup, tree, node));
                directed.append(driver, sinks);
            }
        }

        let has_direction = endpoints
            .iter()
            .any(|endpoint| PinDirection::of(endpoint).is_some());
        if has_direction || directed.groups.is_empty() {
            let pins: Vec<_> = endpoints
                .into_iter()
                .map(|endpoint| {
                    (
                        endpoint,
                        endpoint_pin_bbox(lookup, endpoint).map(normalize_rect),
                    )
                })
                .collect();
            if has_direction {
                append_explicit_guides(&mut directed, &pins);
            } else {
                if net_kind.trim().eq_ignore_ascii_case("clock") {
                    if let Some((driver, sinks)) = legacy_clock_pins(&pins) {
                        directed.append(driver, sinks);
                    }
                }
                if directed.groups.is_empty() {
                    guides.extend(undirected_guide(
                        net,
                        net_kind,
                        pins.into_iter().filter_map(|(_, bbox)| bbox),
                    ));
                }
            }
        }
        guides.extend(directed.into_guides(net, net_kind));
    }
    guides
}

fn clock_net_kind<'a>(net_index: &'a NetMetadataIndex, net: &str) -> &'a str {
    net_index
        .kind_for_name(net)
        .filter(|kind| kind.trim().eq_ignore_ascii_case("clock"))
        .unwrap_or("clock")
}

/// The reader validates dense IDs. A synthetic snapshot can omit or reorder nodes.
fn clock_node<'a>(
    tree: &'a ClockTreeSnapshot,
    node_id: u32,
    sparse_nodes: &OnceCell<Option<HashMap<u32, &'a ClockNodeRecord>>>,
) -> Option<&'a ClockNodeRecord> {
    tree.nodes
        .get(node_id as usize)
        .filter(|node| node.node_id == node_id)
        .or_else(|| {
            sparse_nodes
                .get_or_init(|| {
                    tree.nodes
                        .iter()
                        .enumerate()
                        .any(|(index, node)| node.node_id as usize != index)
                        .then(|| tree.nodes.iter().map(|node| (node.node_id, node)).collect())
                })
                .as_ref()?
                .get(&node_id)
                .copied()
        })
}

fn clock_pin_bbox(
    lookup: &EndpointPinLookup,
    tree: &ClockTreeSnapshot,
    node: &ClockNodeRecord,
) -> Option<Rect32> {
    let instance = tree.node_instance(node).unwrap_or_default().trim();
    let pin = tree.node_pin(node).unwrap_or_default();
    let bbox = if node.kind == ClockNodeKind::RootPort as u8 {
        lookup.io_pin_bbox(pin)
    } else if !instance.is_empty() {
        lookup.exact_instance_pin_bbox(instance, pin)
    } else {
        None
    };
    bbox.or_else(|| {
        (node.flags & CLOCK_NODE_POSITION_VALID != 0).then(|| {
            point_bbox(Point32 {
                x: node.x,
                y: node.y,
            })
        })
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum EndpointType {
    Instance,
    Io,
    Other,
}

impl EndpointType {
    fn of(endpoint: &ConnectivityMetadata) -> Self {
        let kind = endpoint.endpoint_type.trim();
        if kind.eq_ignore_ascii_case("instance") {
            Self::Instance
        } else if kind.eq_ignore_ascii_case("io") {
            Self::Io
        } else {
            Self::Other
        }
    }
}

fn endpoint_pin_bbox(
    lookup: &EndpointPinLookup,
    endpoint: &ConnectivityMetadata,
) -> Option<Rect32> {
    let instance = &endpoint.instance_name;
    let pin = &endpoint.pin_name;
    match EndpointType::of(endpoint) {
        EndpointType::Instance => lookup.instance_pin_bbox(instance, pin),
        EndpointType::Io => lookup.io_pin_bbox(pin),
        EndpointType::Other => lookup
            .instance_pin_bbox(instance, pin)
            .or_else(|| lookup.io_pin_bbox(pin)),
    }
}

#[derive(Clone, Copy)]
enum PinDirection {
    Input,
    Output,
    InOut,
}

impl PinDirection {
    fn of(endpoint: &ConnectivityMetadata) -> Option<Self> {
        let direction = endpoint.pin_direction.trim();
        if direction.eq_ignore_ascii_case("in") || direction.eq_ignore_ascii_case("input") {
            Some(Self::Input)
        } else if direction.eq_ignore_ascii_case("out") || direction.eq_ignore_ascii_case("output")
        {
            Some(Self::Output)
        } else if direction.eq_ignore_ascii_case("inout") {
            Some(Self::InOut)
        } else {
            None
        }
    }
}

fn append_explicit_guides(
    guides: &mut DirectedGuides,
    pins: &[(&ConnectivityMetadata, Option<Rect32>)],
) {
    use EndpointType::{Instance, Io};
    use PinDirection::{InOut, Input, Output};
    let mut drivers = Vec::new();
    let mut sinks = Vec::new();
    let mut driver_boxes = HashSet::new();
    for &(endpoint, bbox) in pins {
        let Some(bbox) = bbox else {
            continue;
        };
        match (EndpointType::of(endpoint), PinDirection::of(endpoint)) {
            (Instance, Some(Output)) | (Io, Some(Input)) => {
                if driver_boxes.insert((bbox.lx, bbox.ly, bbox.hx, bbox.hy)) {
                    drivers.push(bbox);
                }
            }
            (Instance, Some(Input | InOut)) | (Io, Some(Output | InOut)) => sinks.push(bbox),
            _ => {}
        }
    }
    if let [driver] = drivers.as_slice() {
        guides.append(*driver, sinks);
    } else if !drivers.is_empty() {
        guides.append_shared(drivers, &sinks);
    }
}

fn legacy_clock_pins(
    pins: &[(&ConnectivityMetadata, Option<Rect32>)],
) -> Option<(Rect32, Vec<Rect32>)> {
    let mut output = None;
    let mut io = None;
    let mut io_count = 0;
    // Classify all endpoints before considering their geometry.
    for (index, &(endpoint, _)) in pins.iter().enumerate() {
        match EndpointType::of(endpoint) {
            EndpointType::Io => {
                io = Some(index);
                io_count += 1;
            }
            EndpointType::Instance => {
                match endpoint.pin_name.trim().to_ascii_uppercase().as_str() {
                    "Z" | "ZN" | "Y" | "YN" | "X" | "Q" | "QN" | "O" | "OUT" | "CLKOUT"
                    | "GCLK" => {
                        if output.replace(index).is_some() {
                            return None;
                        }
                    }
                    "A" | "A1" | "A2" | "B" | "I" | "IN" | "CK" | "CP" | "CLK" | "CLKIN"
                    | "CLKB" | "D" | "E" | "EN" | "TE" | "SE" => {}
                    _ => return None,
                }
            }
            EndpointType::Other => return None,
        }
    }
    let driver_index = output.or_else(|| io.filter(|_| io_count == 1))?;
    let driver = pins[driver_index].1?;
    let sinks = pins
        .iter()
        .enumerate()
        .filter(|(index, _)| *index != driver_index)
        .filter_map(|(_, (_, bbox))| *bbox)
        .collect();
    Some((driver, sinks))
}

#[derive(Default)]
struct DirectedGuides {
    by_driver: HashMap<(i32, i32), usize>,
    groups: Vec<DirectedGuide>,
    shared_sinks: Option<Arc<[Point32]>>,
}

struct DirectedGuide {
    hub: Point32,
    bbox: Rect32,
    pin_centers: Vec<Point32>,
    seen_sinks: HashSet<(i32, i32)>,
    shared_bbox: Option<Rect32>,
}

impl DirectedGuides {
    fn append(&mut self, driver: Rect32, sinks: impl IntoIterator<Item = Rect32>) {
        let hub = rect_center(driver);
        let mut sinks = sinks
            .into_iter()
            .map(|bbox| (rect_center(bbox), normalize_rect(bbox)))
            .filter(|(center, _)| *center != hub)
            .peekable();
        if sinks.peek().is_none() {
            return;
        }
        let group = self.driver_group(hub, normalize_rect(driver));
        for (center, bbox) in sinks {
            group.bbox = union_rect(group.bbox, bbox);
            if group.seen_sinks.insert((center.x, center.y)) {
                group.pin_centers.push(center);
            }
        }
    }

    fn append_shared(&mut self, drivers: Vec<Rect32>, sinks: &[Rect32]) {
        let Some(explicit_sinks_bbox) = sinks.iter().copied().reduce(union_rect) else {
            return;
        };
        let mut explicit_sinks = HashSet::new();
        let shared_sinks: Arc<[Point32]> = sinks
            .iter()
            .copied()
            .map(rect_center)
            .filter(|point| explicit_sinks.insert((point.x, point.y)))
            .collect();
        for driver in drivers {
            let hub = rect_center(driver);
            if shared_sinks.as_ref() == [hub] {
                continue;
            }
            let group = self.driver_group(hub, driver);
            if group.shared_bbox.is_none() {
                // Driver boxes that share a center use the same CTS sink list.
                group
                    .pin_centers
                    .retain(|point| !explicit_sinks.contains(&(point.x, point.y)));
            }
            group.shared_bbox = Some(union_rect(
                group.shared_bbox.unwrap_or(driver),
                union_rect(driver, explicit_sinks_bbox),
            ));
        }
        self.shared_sinks = Some(shared_sinks);
    }

    fn driver_group(&mut self, hub: Point32, bbox: Rect32) -> &mut DirectedGuide {
        let index = *self.by_driver.entry((hub.x, hub.y)).or_insert_with(|| {
            let index = self.groups.len();
            self.groups.push(DirectedGuide {
                hub,
                bbox,
                pin_centers: Vec::new(),
                seen_sinks: HashSet::new(),
                shared_bbox: None,
            });
            index
        });
        let group = &mut self.groups[index];
        group.bbox = union_rect(group.bbox, bbox);
        group
    }

    fn into_guides<'a>(
        self,
        net: &'a str,
        net_kind: &'a str,
    ) -> impl Iterator<Item = UnroutedNetGuide> + 'a {
        self.groups.into_iter().flat_map(move |group| {
            let make_guide = |pin_centers, bbox| UnroutedNetGuide {
                net_name: net.to_owned(),
                net_kind: net_kind.to_owned(),
                hub: group.hub,
                pin_centers,
                bbox,
                directed: true,
            };
            let shared = group
                .shared_bbox
                .zip(self.shared_sinks.as_ref())
                .map(|(bbox, sinks)| make_guide(Arc::clone(sinks), bbox));
            let local = (!group.pin_centers.is_empty())
                .then(|| make_guide(group.pin_centers.into(), group.bbox));
            [shared, local].into_iter().flatten()
        })
    }
}

fn undirected_guide(
    net: &str,
    net_kind: &str,
    bboxes: impl IntoIterator<Item = Rect32>,
) -> Option<UnroutedNetGuide> {
    let bboxes: BTreeMap<_, _> = bboxes
        .into_iter()
        .map(|bbox| ((bbox.lx, bbox.ly, bbox.hx, bbox.hy), bbox))
        .collect();
    if bboxes.len() < 2 {
        return None;
    }
    let pin_centers: Vec<_> = bboxes.values().copied().map(rect_center).collect();
    let hub = point_centroid(&pin_centers);
    Some(UnroutedNetGuide {
        net_name: net.to_owned(),
        net_kind: net_kind.to_owned(),
        hub,
        pin_centers: pin_centers.into(),
        bbox: guide_bbox(bboxes.into_values(), hub),
        directed: false,
    })
}

#[cfg(test)]
#[path = "unrouted_guides_tests.rs"]
mod tests;
