use super::*;
use crate::NetMetadata;
use chipgeom_format::{ClockEdgeRecord, ShapeState};

fn point(x: i32, y: i32) -> Point32 {
    Point32 { x, y }
}

#[derive(Default)]
struct Geometry {
    shapes: Vec<ShapeRecord>,
    owners: Vec<OwnerRef>,
    wires: Vec<chipgeom_format::WireSegmentRecord>,
    names: Vec<(u8, u64, String)>,
}

impl Geometry {
    fn shape(&mut self, kind: OwnerType, name: &str, path: u32, bbox: Rect32) {
        let index = self.owners.len();
        self.owners.push(OwnerRef {
            owner_type: kind as u8,
            owner_id: index as u64,
            path0: path,
            ..OwnerRef::default()
        });
        self.shapes.push(ShapeRecord {
            id: index as u64 + 1,
            owner_index: index as u32,
            state: ShapeState::Alive as u8,
            bbox,
            ..ShapeRecord::default()
        });
        self.names.push((kind as u8, index as u64, name.to_owned()));
    }

    fn pin(&mut self, instance: &str, pin: &str, center: Point32) {
        let bbox = Rect32 {
            lx: center.x - 1,
            ly: center.y - 1,
            hx: center.x + 1,
            hy: center.y + 1,
        };
        if instance.is_empty() {
            self.shape(OwnerType::IoPinPortShape, pin, 0, bbox);
        } else {
            let path = self.owners.len() as u32 + 1;
            self.shape(OwnerType::InstanceBBox, instance, path, bbox);
            self.shape(
                OwnerType::InstancePinPortShape,
                &format!("{instance}/{pin}"),
                path,
                bbox,
            );
        }
    }

    fn pin_lookup(&self) -> EndpointPinLookup<'_> {
        let names = OwnerNameIndex::from_shapes_and_names(
            &self.shapes,
            &self.owners,
            self.names.iter().cloned(),
        );
        EndpointPinLookup::from_parts(&self.shapes, &self.owners, &names, None)
    }

    fn guides(
        &self,
        endpoints: &[ConnectivityMetadata],
        nets: &[NetMetadata],
        clock_tree: Option<&ClockTreeSnapshot>,
    ) -> Vec<UnroutedNetGuide> {
        let name_index = OwnerNameIndex::from_shapes_and_names(
            &self.shapes,
            &self.owners,
            self.names.iter().cloned(),
        );
        build_unrouted_net_guides(
            GuideGeometry {
                shapes: &self.shapes,
                owners: &self.owners,
                wires: &self.wires,
            },
            &name_index,
            &NetMetadataIndex::from_nets(nets),
            endpoints,
            clock_tree,
            || None,
        )
    }
}

#[derive(Default)]
struct ClockTree(ClockTreeSnapshot);

impl ClockTree {
    fn string(&mut self, value: &str) -> (u32, u32) {
        let offset = self.0.strings.len() as u32;
        self.0.strings.extend_from_slice(value.as_bytes());
        (offset, value.len() as u32)
    }

    fn node(
        &mut self,
        kind: ClockNodeKind,
        instance: &str,
        pin: &str,
        position: Option<Point32>,
    ) -> u32 {
        let node_id = self.0.nodes.len() as u32;
        let (instance_offset, instance_size) = self.string(instance);
        let (pin_offset, pin_size) = self.string(pin);
        let Point32 { x, y } = position.unwrap_or_default();
        self.0.nodes.push(ClockNodeRecord {
            node_id,
            kind: kind as u8,
            instance_offset,
            instance_size,
            pin_offset,
            pin_size,
            x,
            y,
            flags: if position.is_some() {
                CLOCK_NODE_POSITION_VALID
            } else {
                0
            },
            ..ClockNodeRecord::default()
        });
        node_id
    }

    fn edge(&mut self, kind: ClockEdgeKind, net: &str, from: u32, to: u32) {
        let (net_offset, net_size) = self.string(net);
        self.0.edges.push(ClockEdgeRecord {
            kind: kind as u8,
            net_offset,
            net_size,
            from_node: from,
            to_node: to,
            ..ClockEdgeRecord::default()
        });
    }
}

fn endpoint(net: &str, instance: &str, pin: &str, direction: &str) -> ConnectivityMetadata {
    ConnectivityMetadata {
        net_name: net.to_owned(),
        endpoint_type: if instance.is_empty() {
            "io"
        } else {
            "instance"
        }
        .to_owned(),
        instance_name: instance.to_owned(),
        pin_name: pin.to_owned(),
        pin_direction: direction.to_owned(),
        ..ConnectivityMetadata::default()
    }
}

fn assert_directed(
    guide: &UnroutedNetGuide,
    net: &str,
    kind: &str,
    driver: Point32,
    sinks: &[Point32],
) {
    assert!(guide.directed, "{guide:?}");
    assert_eq!(guide.net_name, net);
    assert_eq!(guide.net_kind, kind);
    assert_eq!(guide.hub, driver);
    assert_eq!(guide.pin_centers.as_ref(), sinks);
}

#[test]
fn multi_level_cts_guides_use_exact_pin_geometry_and_skip_routed_nets() {
    let mut tree = ClockTree::default();
    let mut geometry = Geometry::default();
    let mut node = |kind, instance, pin, x, y| {
        geometry.pin(instance, pin, point(x, y));
        // Pin geometry takes precedence over the recorded position.
        tree.node(kind, instance, pin, Some(point(-100, -100)))
    };
    let root = node(ClockNodeKind::RootPort, "", "CLK", 5, 10);
    let buf1_in = node(ClockNodeKind::BufferInput, "Buf1", "I", 20, 15);
    let buf1_out = node(ClockNodeKind::BufferOutput, "Buf1", "Z", 25, 15);
    let ff1 = node(ClockNodeKind::Sink, "FF1", "CK", 60, 30);
    let ff2 = node(ClockNodeKind::Sink, "FF2", "CK", 70, 40);
    let buf2_in = node(ClockNodeKind::BufferInput, "Buf2", "I", 50, 10);
    let buf2_out = node(ClockNodeKind::BufferOutput, "Buf2", "Z", 55, 10);
    let ff3 = node(ClockNodeKind::Sink, "FF3", "CK", 75, 15);
    let ff4 = node(ClockNodeKind::Sink, "FF4", "CK", 50, 30);
    // Conflicting pin names exercise instance vs. IO precedence.
    geometry.pin("", "CK", point(1000, 1000));
    geometry.pin("nested/FF1", "CK", point(2000, 2000));
    geometry.pin("other", "CLK", point(1000, 1000));
    tree.edge(ClockEdgeKind::Net, "clk0", root, buf1_in);
    tree.edge(ClockEdgeKind::Cell, "cell_arc", buf1_in, buf1_out);
    for sink in [buf2_in, ff2, ff1, ff2] {
        tree.edge(ClockEdgeKind::Net, "clk1", buf1_out, sink);
    }
    tree.edge(ClockEdgeKind::Cell, "", buf2_in, buf2_out);
    for sink in [ff4, ff3] {
        tree.edge(ClockEdgeKind::Net, "clk2", buf2_out, sink);
    }
    let endpoints = [
        endpoint("clk0", "", "CLK", "input"),
        endpoint("clk0", "Buf1", "I", "input"),
        endpoint("clk1", "Buf1", "Z", "output"),
        endpoint("clk1", "FF1", "CK", "input"),
        endpoint("clk2", "Buf2", "Z", "output"),
        endpoint("clk2", "FF4", "CK", "input"),
    ];
    let nets = [
        NetMetadata {
            name: "clk0".into(),
            kind: "CLOCK".into(),
        },
        NetMetadata {
            name: "clk1".into(),
            kind: "signal".into(),
        },
    ];
    let guides = geometry.guides(&endpoints, &nets, Some(&tree.0));
    assert_eq!(guides.len(), 3);
    assert_directed(&guides[0], "clk0", "CLOCK", point(5, 10), &[point(20, 15)]);
    assert_directed(
        &guides[1],
        "clk1",
        "clock",
        point(25, 15),
        &[point(60, 30), point(70, 40), point(50, 10)],
    );
    assert_directed(
        &guides[2],
        "clk2",
        "clock",
        point(55, 10),
        &[point(75, 15), point(50, 30)],
    );
    assert_eq!(
        guides[1].bbox,
        Rect32 {
            lx: 24,
            ly: 9,
            hx: 71,
            hy: 41
        }
    );

    geometry.shape(OwnerType::NetWireSegment, "clk1", 0, Rect32::default());
    assert_eq!(
        geometry.guides(&endpoints, &nets, Some(&tree.0)),
        [guides[0].clone(), guides[2].clone()]
    );
}

#[test]
fn clock_guides_use_valid_node_positions_and_group_each_driver() {
    let mut tree = ClockTree::default();
    let first = tree.node(ClockNodeKind::BufferOutput, "B1", "Z", Some(point(10, 10)));
    let second = tree.node(ClockNodeKind::BufferOutput, "B2", "Z", Some(point(20, 10)));
    let sink = tree.node(ClockNodeKind::Sink, "FF1", "CK", Some(point(25, 30)));
    let duplicate = tree.node(ClockNodeKind::Sink, "FF2", "CK", Some(point(25, 30)));
    let coincident = tree.node(ClockNodeKind::Sink, "FF3", "CK", Some(point(10, 10)));
    let missing = tree.node(ClockNodeKind::Sink, "FF4", "CK", None);
    for (from, to) in [
        (second, sink),
        (first, first),
        (first, missing),
        (first, coincident),
        (first, duplicate),
        (first, sink),
        (missing, sink),
        (second, u32::MAX),
    ] {
        tree.edge(ClockEdgeKind::Net, "clk", from, to);
    }
    tree.edge(ClockEdgeKind::Net, "empty", first, coincident);
    tree.edge(ClockEdgeKind::Net, "", first, sink);
    let mut geometry = Geometry::default();
    geometry.pin("unrelated", "Z", point(1000, 1000));
    geometry.pin("unrelated", "CK", point(1100, 1100));

    let guides = geometry.guides(&[], &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    assert_directed(&guides[0], "clk", "clock", point(10, 10), &[point(25, 30)]);
    assert_directed(&guides[1], "clk", "clock", point(20, 10), &[point(25, 30)]);
    assert_eq!(
        guides[0].bbox,
        Rect32 {
            lx: 10,
            ly: 10,
            hx: 25,
            hy: 30
        }
    );
}

#[test]
fn explicit_direction_recovers_unresolved_clock_guides_and_reverses_io_polarity() {
    let mut geometry = Geometry::default();
    geometry.pin("", "IN", point(1, 5));
    geometry.pin("", "OUT", point(100, 90));
    geometry.pin("u0", "Y", point(35, 20));
    geometry.pin("u1", "A", point(60, 40));
    let mut tree = ClockTree::default();
    let missing = tree.node(ClockNodeKind::BufferOutput, "missing", "Y", None);
    let load = tree.node(ClockNodeKind::RootPort, "", "OUT", None);
    tree.edge(ClockEdgeKind::Net, "clk", missing, load);
    let endpoints = [
        endpoint("clk", "", "IN", " In "),
        endpoint("clk", "", "OUT", "outPUT"),
        endpoint("clk", "u0", "Y", "output"),
        endpoint("clk", "u0", "Y", "OUT"),
        endpoint("clk", "u1", "A", "inout"),
        endpoint("incomplete", "u0", "Y", "out"),
        endpoint("incomplete", "u1", "A", ""),
    ];

    let guides = geometry.guides(&endpoints, &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    for (guide, driver) in guides.iter().zip([point(1, 5), point(35, 20)]) {
        assert_directed(
            guide,
            "clk",
            "clock",
            driver,
            &[point(100, 90), point(60, 40)],
        );
    }
}

#[test]
fn explicit_multi_driver_guides_share_deduplicated_sinks() {
    let mut geometry = Geometry::default();
    let first = point(10, 10);
    let second = point(-20, 80);
    let sink = point(50, 30);
    geometry.pin("u0", "Z", first);
    geometry.pin("u1", "Y", second);
    geometry.pin("u2", "A", sink);
    let endpoints = [
        endpoint("net", "u0", "Z", "output"),
        endpoint("net", "u1", "Y", "output"),
        endpoint("net", "u0", "Z", "inout"),
        endpoint("net", "u2", "A", "input"),
        endpoint("net", "u2", "A", "input"),
    ];

    let guides = geometry.guides(&endpoints, &[], None);
    let [g1, g2] = guides.as_slice() else {
        panic!("expected two driver guides, got {guides:?}");
    };
    assert!(Arc::ptr_eq(&g1.pin_centers, &g2.pin_centers));
    assert_directed(g1, "net", "other", first, &[first, sink]);
    assert_directed(g2, "net", "other", second, &[first, sink]);
    let lines: Vec<_> = guides
        .iter()
        .flat_map(|guide| {
            guide
                .pin_centers
                .iter()
                .copied()
                .filter(|&pin| pin != guide.hub)
                .map(|pin| (guide.hub, pin))
        })
        .collect();
    assert_eq!(lines, [(first, sink), (second, first), (second, sink)]);
    assert_eq!(
        [g1.bbox, g2.bbox],
        [
            Rect32 {
                lx: 9,
                ly: 9,
                hx: 51,
                hy: 31
            },
            Rect32 {
                lx: -21,
                ly: 9,
                hx: 51,
                hy: 81
            },
        ],
    );
}

#[test]
fn legacy_clock_fallback_and_undirected_signal_guides() {
    let mut geometry = Geometry::default();
    geometry.pin("", "CLK", point(5, 10));
    geometry.pin("u0", "zN", point(15, 20));
    geometry.pin("u0", "CK", point(40, 30));
    geometry.pin("u1", "CK", point(60, 45));
    geometry.pin("u1", "Y", point(70, 50));
    let endpoints = [
        endpoint("branch", "u0", "zN", ""),
        endpoint("branch", "u1", "CK", ""),
        endpoint("root", "", "CLK", ""),
        endpoint("root", "u0", "CK", ""),
        endpoint("signal", "u0", "zN", ""),
        endpoint("signal", "u0", "CK", ""),
        endpoint("ambiguous_clock", "u0", "zN", ""),
        endpoint("ambiguous_clock", "u1", "Y", ""),
        endpoint("ambiguous_clock", "u1", "CK", ""),
    ];
    let nets = [
        NetMetadata {
            name: "branch".into(),
            kind: "clock".into(),
        },
        NetMetadata {
            name: "root".into(),
            kind: "clock".into(),
        },
        NetMetadata {
            name: "signal".into(),
            kind: "signal".into(),
        },
        NetMetadata {
            name: "ambiguous_clock".into(),
            kind: "clock".into(),
        },
    ];
    let guides = geometry.guides(&endpoints, &nets, None);
    assert_eq!(guides.len(), 4);
    assert!(!guides[0].directed);
    assert_directed(
        &guides[1],
        "branch",
        "clock",
        point(15, 20),
        &[point(60, 45)],
    );
    assert_directed(&guides[2], "root", "clock", point(5, 10), &[point(40, 30)]);
    assert_eq!(
        guides[3],
        UnroutedNetGuide {
            net_name: "signal".into(),
            net_kind: "signal".into(),
            hub: point(27, 25),
            pin_centers: [point(15, 20), point(40, 30)].into(),
            bbox: Rect32 {
                lx: 14,
                ly: 19,
                hx: 41,
                hy: 31
            },
            directed: false,
        }
    );
}

#[test]
fn partial_cts_resolution_merges_explicit_sinks_and_preserves_explicit_drivers() {
    let mut geometry = Geometry::default();
    let driver = point(10, 10);
    let second_driver = point(25, 25);
    let a = point(50, 50);
    let b = point(75, 75);
    for (instance, pin, center) in [
        ("D", "Z", driver),
        ("D2", "Z", second_driver),
        ("A", "CK", a),
        ("B", "CK", b),
    ] {
        geometry.pin(instance, pin, center);
    }
    let mut tree = ClockTree::default();
    let from = tree.node(ClockNodeKind::BufferOutput, "D", "Z", None);
    let to = tree.node(ClockNodeKind::Sink, "A", "CK", None);
    let unresolved = tree.node(ClockNodeKind::Sink, "missing", "CK", None);
    tree.edge(ClockEdgeKind::Net, "clk", from, to);
    tree.edge(ClockEdgeKind::Net, "clk", from, unresolved);
    let endpoints = [
        endpoint("clk", "D", "Z", "output"),
        endpoint("clk", "A", "CK", "input"),
        endpoint("clk", "B", "CK", "input"),
        endpoint("clk", "D2", "Z", "output"),
    ];

    let guides = geometry.guides(&endpoints, &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    assert_directed(&guides[0], "clk", "clock", driver, &[a, b]);
    assert_directed(&guides[1], "clk", "clock", second_driver, &[a, b]);
    assert_eq!(
        guides[0].bbox,
        Rect32 {
            lx: 9,
            ly: 9,
            hx: 76,
            hy: 76
        },
    );
}

#[test]
fn cts_multi_driver_guides_share_explicit_sinks_without_duplicate_lines() {
    let mut geometry = Geometry::default();
    let mut tree = ClockTree::default();
    let mut endpoints = Vec::new();
    let a = point(100, 100);
    let b = point(200, 200);
    for (instance, center) in [("A", a), ("B", b)] {
        geometry.pin(instance, "CK", center);
        endpoints.push(endpoint("clk", instance, "CK", "input"));
    }

    let drivers = [point(10, 10), point(20, 20), point(30, 30)];
    let cts_sinks = [point(300, 300), point(400, 400), a];
    for (index, (driver, sink)) in drivers.into_iter().zip(cts_sinks).enumerate() {
        let instance = format!("D{index}");
        geometry.pin(&instance, "Z", driver);
        endpoints.push(endpoint("clk", &instance, "Z", "output"));
        let from = tree.node(ClockNodeKind::BufferOutput, &instance, "Z", None);
        let to = tree.node(ClockNodeKind::Sink, "", "CK", Some(sink));
        tree.edge(ClockEdgeKind::Net, "clk", from, to);
    }

    let guides = geometry.guides(&endpoints, &[], Some(&tree.0));
    let shared: Vec<_> = guides
        .iter()
        .filter(|guide| guide.pin_centers.as_ref() == [a, b])
        .collect();
    assert_eq!(shared.len(), drivers.len());
    for (guide, driver) in shared.iter().zip(drivers) {
        assert_directed(guide, "clk", "clock", driver, &[a, b]);
        assert!(Arc::ptr_eq(&shared[0].pin_centers, &guide.pin_centers));
    }

    let mut actual = HashSet::new();
    for guide in &guides {
        for &sink in guide.pin_centers.iter() {
            assert!(actual.insert(((guide.hub.x, guide.hub.y), (sink.x, sink.y))));
        }
    }
    let expected: HashSet<_> = drivers
        .into_iter()
        .zip(cts_sinks)
        .flat_map(|(driver, cts)| {
            [a, b, cts]
                .into_iter()
                .map(move |sink| ((driver.x, driver.y), (sink.x, sink.y)))
        })
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn missing_cts_pins_use_node_positions_without_cross_matching_endpoint_types() {
    let mut geometry = Geometry::default();
    geometry.pin("", "CK", point(0, 0));
    geometry.pin("FF2", "CLK_IN", point(900, 900));
    let driver = point(100, 100);
    let sink = point(500, 500);
    let mut tree = ClockTree::default();
    let root = tree.node(ClockNodeKind::RootPort, "FF2", "CLK_IN", Some(driver));
    let ff = tree.node(ClockNodeKind::Sink, "FF1", "CK", Some(sink));
    tree.edge(ClockEdgeKind::Net, "clk", root, ff);

    let guides = geometry.guides(&[], &[], Some(&tree.0));
    assert_eq!(guides.len(), 1);
    assert_directed(&guides[0], "clk", "clock", driver, &[sink]);

    tree.0.nodes[root as usize].flags = 0;
    assert!(geometry.guides(&[], &[], Some(&tree.0)).is_empty());
    tree.0.nodes[root as usize].flags = CLOCK_NODE_POSITION_VALID;
    tree.0.nodes[ff as usize].flags = 0;
    assert!(geometry.guides(&[], &[], Some(&tree.0)).is_empty());
}

#[test]
fn clock_buffer_without_instance_uses_recorded_position_even_if_io_pin_exists() {
    let mut geometry = Geometry::default();
    geometry.pin("", "Z", point(0, 0));
    let mut tree = ClockTree::default();
    let driver = point(500, 500);
    let sink = point(600, 500);
    let from = tree.node(ClockNodeKind::BufferOutput, "", "Z", Some(driver));
    let to = tree.node(ClockNodeKind::Sink, "FF", "CK", Some(sink));
    tree.edge(ClockEdgeKind::Net, "clk", from, to);

    for kind in [ClockNodeKind::BufferOutput, ClockNodeKind::Unknown] {
        tree.0.nodes[from as usize].kind = kind as u8;
        let guides = geometry.guides(&[], &[], Some(&tree.0));
        assert_eq!(guides.len(), 1);
        assert_directed(&guides[0], "clk", "clock", driver, &[sink]);
    }
}

#[test]
fn instance_pin_lookup_uses_qualified_names_and_only_unique_aliases() {
    let mut geometry = Geometry::default();
    let left = Rect32 {
        lx: 0,
        ly: 0,
        hx: 10,
        hy: 10,
    };
    let right = Rect32 {
        lx: 1000,
        ly: 0,
        hx: 1010,
        hy: 10,
    };
    geometry.shape(OwnerType::InstancePinPortShape, "left/u0/Y", 1, left);
    geometry.shape(OwnerType::InstancePinPortShape, "right/u0/Y", 2, right);
    geometry.pin("left/u1", "Y", point(15, 5));
    // An instance without this pin still makes its local alias ambiguous.
    geometry.pin("right/u1", "A", point(1015, 5));
    // Qualified owner names also identify instances without a separate bbox.
    let unique = Rect32 {
        lx: 20,
        ly: 0,
        hx: 30,
        hy: 10,
    };
    geometry.shape(OwnerType::InstancePinPortShape, "left/u2/Y", 20, unique);
    let lookup = geometry.pin_lookup();
    assert_eq!(lookup.instance_pin_bbox("left/u0", "Y"), Some(left),);
    assert_eq!(lookup.instance_pin_bbox("other/u0", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("other/u1", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("right/u1", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("missing", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("u1", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("right/u2", "Y"), None);
    assert_eq!(lookup.instance_pin_bbox("u2", "Y"), Some(unique));
}

#[test]
fn unqualified_pin_owners_are_scoped_to_their_instance_paths() {
    let mut geometry = Geometry::default();
    let left = Rect32 {
        lx: 0,
        ly: 0,
        hx: 10,
        hy: 10,
    };
    let right = Rect32 {
        lx: 1000,
        ly: 0,
        hx: 1010,
        hy: 10,
    };
    geometry.shape(OwnerType::InstanceBBox, "left/u0", 1, left);
    geometry.shape(OwnerType::InstancePinPortShape, "Y", 1, left);
    geometry.shape(OwnerType::InstanceBBox, "right/u0", 2, right);
    geometry.shape(OwnerType::InstancePinPortShape, "Y", 2, right);
    let lookup = geometry.pin_lookup();
    assert_eq!(lookup.instance_pin_bbox("left/u0", "Y"), Some(left));
    assert_eq!(lookup.instance_pin_bbox("right/u0", "Y"), Some(right));
    assert_eq!(lookup.instance_pin_bbox("u0", "Y"), None);
}

#[test]
fn qualified_and_path_scoped_shapes_form_one_instance_pin_bbox() {
    let mut geometry = Geometry::default();
    let qualified = Rect32 {
        lx: 0,
        ly: 0,
        hx: 10,
        hy: 10,
    };
    let local = Rect32 {
        lx: 20,
        ly: 0,
        hx: 30,
        hy: 10,
    };
    geometry.shape(OwnerType::InstancePinPortShape, "u0/A", 1, qualified);
    geometry.shape(OwnerType::InstancePinPortShape, "A", 1, local);
    geometry.shape(
        OwnerType::InstancePinPortShape,
        "A",
        2,
        point_bbox(point(100, 100)),
    );

    let bbox = geometry.pin_lookup().instance_pin_bbox("u0", "A").unwrap();
    assert_eq!(
        bbox,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 30,
            hy: 10
        }
    );
    assert_eq!(rect_center(bbox), point(15, 5));
}

#[test]
fn clock_root_ports_resolve_exact_io_names_and_only_unique_local_aliases() {
    let mut geometry = Geometry::default();
    let left = Rect32 {
        lx: 0,
        ly: 0,
        hx: 10,
        hy: 10,
    };
    let right = Rect32 {
        lx: 1000,
        ly: 0,
        hx: 1010,
        hy: 10,
    };
    geometry.shape(OwnerType::IoPinPortShape, "left/CLK", 0, left);
    let lookup = geometry.pin_lookup();
    assert_eq!(lookup.io_pin_bbox("CLK"), Some(left));
    assert_eq!(lookup.io_pin_bbox("other/CLK"), None);
    geometry.shape(OwnerType::IoPinPortShape, "right/CLK", 0, right);
    let lookup = geometry.pin_lookup();
    assert_eq!(lookup.io_pin_bbox("left/CLK"), Some(left));
    assert_eq!(lookup.io_pin_bbox("right/CLK"), Some(right));
    assert_eq!(lookup.io_pin_bbox("CLK"), None);
    assert_eq!(lookup.io_pin_bbox("other/CLK"), None);

    let mut tree = ClockTree::default();
    let recorded = point(200, 200);
    let sink = point(300, 300);
    let exact = tree.node(ClockNodeKind::RootPort, "", "left/CLK", Some(recorded));
    let missing = tree.node(ClockNodeKind::RootPort, "", "other/CLK", Some(recorded));
    let to = tree.node(ClockNodeKind::Sink, "FF", "CK", Some(sink));
    tree.edge(ClockEdgeKind::Net, "exact", exact, to);
    tree.edge(ClockEdgeKind::Net, "missing", missing, to);

    let guides = geometry.guides(&[], &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    assert_directed(&guides[0], "exact", "clock", point(5, 5), &[sink]);
    assert_directed(&guides[1], "missing", "clock", recorded, &[sink]);
}

#[test]
fn legacy_clock_fallback_is_independent_of_other_clock_trees() {
    let mut geometry = Geometry::default();
    let driver = point(50, 60);
    let sink = point(75, 90);
    geometry.pin("BUF", "Z", driver);
    geometry.pin("FF", "CK", sink);
    let endpoints = ["BUF", "FF"]
        .into_iter()
        .zip(["Z", "CK"])
        .map(|(instance, pin)| ConnectivityMetadata {
            net_kind: "clock".into(),
            ..endpoint("clk_b", instance, pin, "")
        })
        .collect::<Vec<_>>();
    let baseline = geometry.guides(&endpoints, &[], None);
    assert_eq!(baseline.len(), 1);
    assert_directed(&baseline[0], "clk_b", "clock", driver, &[sink]);

    let mut tree = ClockTree::default();
    assert_eq!(geometry.guides(&endpoints, &[], Some(&tree.0)), baseline);
    let from = tree.node(ClockNodeKind::RootPort, "", "CLK_A", Some(point(0, 0)));
    let to = tree.node(ClockNodeKind::Sink, "OTHER", "CK", Some(point(10, 10)));
    tree.edge(ClockEdgeKind::Net, "clk_a", from, to);
    let guides = geometry.guides(&endpoints, &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    assert_eq!(guides[0].net_name, "clk_a");
    assert_eq!(guides[1..], baseline);
}

#[test]
fn legacy_clock_polarity_considers_io_inputs_and_outputs() {
    let mut geometry = Geometry::default();
    let clk_in = point(10, 10);
    let clk_out = point(90, 90);
    let ff1 = point(30, 30);
    let ff2 = point(50, 50);
    let buf = point(70, 70);
    geometry.pin("", "CLK_IN", clk_in);
    geometry.pin("", "CLK_OUT", clk_out);
    geometry.pin("FF1", "CK", ff1);
    geometry.pin("FF2", "CK", ff2);
    geometry.pin("BUF", "Z", buf);

    let guides_for = |pins: &[(&str, &str)]| {
        let endpoints: Vec<_> = pins
            .iter()
            .map(|&(instance, pin)| ConnectivityMetadata {
                net_kind: "clock".into(),
                ..endpoint("clk", instance, pin, "")
            })
            .collect();
        geometry.guides(&endpoints, &[], None)
    };
    let input = guides_for(&[("", "CLK_IN"), ("FF1", "CK"), ("FF2", "CK")]);
    assert_eq!(input.len(), 1);
    assert_directed(&input[0], "clk", "clock", clk_in, &[ff1, ff2]);
    let output = guides_for(&[("", "CLK_OUT"), ("BUF", "Z"), ("FF1", "CK")]);
    assert_eq!(output.len(), 1);
    assert_directed(&output[0], "clk", "clock", buf, &[clk_out, ff1]);

    // Both ambiguous endpoints deliberately lack shapes.
    for pin in ["UNRECOGNIZED", "Y"] {
        let ambiguous = guides_for(&[("", "CLK_IN"), ("FF1", "CK"), ("missing", pin)]);
        assert_eq!(ambiguous.len(), 1);
        assert!(!ambiguous[0].directed);
        assert_eq!(ambiguous[0].pin_centers.as_ref(), [clk_in, ff1]);
    }
    let conflicting = guides_for(&[("", "CLK_OUT"), ("BUF", "Z"), ("missing", "Y")]);
    assert_eq!(conflicting.len(), 1);
    assert!(!conflicting[0].directed);
}

#[test]
fn compact_routing_suppresses_flylines() {
    let mut geometry = Geometry::default();
    geometry.pin("a", "Y", point(0, 0));
    geometry.pin("b", "A", point(10, 0));
    let endpoints = [
        endpoint("n", "a", "Y", "output"),
        endpoint("n", "b", "A", "input"),
    ];
    geometry
        .names
        .push((OwnerType::NetWireSegment as u8, 42, "n".into()));
    assert_eq!(geometry.guides(&endpoints, &[], None).len(), 1);
    geometry.wires.push(chipgeom_format::WireSegmentRecord {
        owner_id: 42,
        ..Default::default()
    });
    assert!(geometry.guides(&endpoints, &[], None).is_empty());
}

#[test]
fn deleted_wire_shapes_do_not_suppress_flylines() {
    let mut geometry = Geometry::default();
    geometry.pin("", "CLK", point(0, 0));
    geometry.pin("FF", "CK", point(10, 20));
    geometry.shape(OwnerType::NetWireSegment, "clk", 0, Rect32::default());
    let endpoints = [
        endpoint("clk", "", "CLK", "input"),
        endpoint("clk", "FF", "CK", "input"),
    ];
    assert!(geometry.guides(&endpoints, &[], None).is_empty());
    geometry.shapes.last_mut().unwrap().state = ShapeState::Deleted as u8;
    let guides = geometry.guides(&endpoints, &[], None);
    assert_eq!(guides.len(), 1);
    assert_directed(&guides[0], "clk", "other", point(0, 0), &[point(10, 20)]);
}

#[test]
fn clock_node_uses_dense_index_and_builds_sparse_index_only_on_miss() {
    let mut tree = ClockTree::default();
    let driver = point(10, 10);
    let sink = point(50, 50);
    let from = tree.node(ClockNodeKind::RootPort, "", "CLK", Some(driver));
    let to = tree.node(ClockNodeKind::Sink, "FF", "CK", Some(sink));
    let sparse = OnceCell::new();
    assert_eq!(clock_node(&tree.0, to, &sparse).unwrap().node_id, to);
    assert!(sparse.get().is_none());
    assert!(clock_node(&tree.0, u32::MAX, &sparse).is_none());
    assert!(sparse.get().is_some_and(Option::is_none));

    let sparse_id = 123;
    tree.0.nodes[to as usize].node_id = sparse_id;
    let sparse = OnceCell::new();
    assert_eq!(
        clock_node(&tree.0, sparse_id, &sparse).unwrap().node_id,
        sparse_id
    );
    assert!(sparse.get().is_some_and(Option::is_some));
    assert!(clock_node(&tree.0, to, &sparse).is_none());

    tree.edge(ClockEdgeKind::Net, "clk", from, sparse_id);
    let guides = Geometry::default().guides(&[], &[], Some(&tree.0));
    assert_eq!(guides.len(), 1);
    assert_directed(&guides[0], "clk", "clock", driver, &[sink]);
}

#[test]
fn shared_physical_clock_branches_are_deduplicated_across_logical_clocks() {
    let mut tree = ClockTree::default();
    let driver = point(10, 10);
    let sink = point(50, 50);
    let distinct = point(20, 20);
    for (clock_id, hub) in [(0, driver), (1, driver), (1, distinct)] {
        let from = tree.node(ClockNodeKind::BufferOutput, "BUF", "Z", Some(hub));
        let to = tree.node(ClockNodeKind::Sink, "FF", "CK", Some(sink));
        tree.0.nodes[from as usize].clock_id = clock_id;
        tree.0.nodes[to as usize].clock_id = clock_id;
        tree.edge(ClockEdgeKind::Net, "clk", from, to);
    }

    let guides = Geometry::default().guides(&[], &[], Some(&tree.0));
    assert_eq!(guides.len(), 2);
    assert_directed(&guides[0], "clk", "clock", driver, &[sink]);
    assert_directed(&guides[1], "clk", "clock", distinct, &[sink]);
}

#[test]
fn unknown_only_pin_directions_allow_legacy_fallback() {
    let mut geometry = Geometry::default();
    let driver = point(10, 10);
    let sink = point(50, 50);
    geometry.pin("BUF", "Z", driver);
    geometry.pin("FF", "CK", sink);
    let mut endpoints = [
        endpoint("clk", "BUF", "Z", " UNKNOWN "),
        endpoint("clk", "FF", "CK", ""),
    ];
    for endpoint in &mut endpoints {
        endpoint.net_kind = "clock".into();
    }
    let guides = geometry.guides(&endpoints, &[], None);
    assert_eq!(guides.len(), 1);
    assert_directed(&guides[0], "clk", "clock", driver, &[sink]);
}

#[test]
fn recognized_driver_with_missing_sink_direction_stays_explicit() {
    let mut geometry = Geometry::default();
    geometry.pin("BUF", "Z", point(10, 10));
    geometry.pin("FF", "CK", point(50, 50));
    let endpoints = [
        endpoint("clk", "BUF", "Z", "output"),
        endpoint("clk", "FF", "CK", ""),
    ]
    .map(|endpoint| ConnectivityMetadata {
        net_kind: "clock".into(),
        ..endpoint
    });
    assert!(geometry.guides(&endpoints, &[], None).is_empty());
}
