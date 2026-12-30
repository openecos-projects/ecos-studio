use std::borrow::Cow;

use super::*;

/// Unique matching shape IDs, capped at the requested limit.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BoundedShapeSearch {
    pub shape_ids: Vec<ShapeId>,
    /// At least one additional matching shape was found.
    pub truncated: bool,
}

/// A matched owner alias or pin name and its actual world-space geometry.
#[derive(Clone, Debug)]
pub struct PrimitiveSearchHit {
    pub name: String,
    pub primitive: ResolvedPrimitive,
}

/// One representative per physical shape ID, exact names first.
#[derive(Clone, Debug, Default)]
pub struct BoundedPrimitiveSearch {
    pub hits: Vec<PrimitiveSearchHit>,
    /// Another distinct matching ID was found beyond the limit.
    pub truncated: bool,
}

impl ChipViewDb {
    /// Case-sensitive literal search, including local and instance-qualified pins.
    /// `None` means the caller cancelled; no lazy index builds are required.
    pub fn query_primitives_bounded(
        &self,
        query: &str,
        owner_types: Option<&[OwnerType]>,
        limit: usize,
        is_current: impl Fn() -> bool,
    ) -> Option<BoundedPrimitiveSearch> {
        let mut result = BoundedPrimitiveSearch::default();
        let mut seen = HashSet::new();
        let mut add = |primitive: ResolvedPrimitive, name: &str| {
            if !seen.insert(primitive.shape_id) {
                return false;
            }
            if result.hits.len() == limit {
                result.truncated = true;
                return true;
            }
            result.hits.push(PrimitiveSearchHit {
                name: name.to_owned(),
                primitive,
            });
            false
        };
        let names = BTreeSet::from([Cow::Borrowed(query)]);
        let pins = owner_types.is_none_or(|types| types.contains(&OwnerType::InstancePinPortShape));
        for search in [
            NameSearch::Exact(&names),
            NameSearch::LiteralSubstring(query),
        ] {
            if pins
                && self.visit_master_pins(
                    query,
                    &search,
                    &is_current,
                    |inst_idx, local_rect_idx, name| {
                        self.resolve_primitive(PrimitiveRef::InstanceDetail {
                            inst_idx,
                            local_rect_idx,
                        })
                        .is_some_and(|p| add(p, name))
                    },
                )?
            {
                break;
            }
            if pins
                && matches!(search, NameSearch::Exact(_))
                && self.visit_qualified_flat_pins(query, &is_current, &mut add)?
            {
                break;
            }
            if self.visit_named_shapes(search, owner_types, &is_current, |id, name| {
                self.resolve_shape_id(id).is_some_and(|p| add(p, name))
            })? {
                break;
            }
        }
        is_current().then_some(result)
    }

    // Flat export can store just the local pin name. Scope it by path0 rather
    // than treating every pin with the same suffix as an exact match. Use the
    // cancellable visitor, not the lazily built timing endpoint index.
    fn visit_qualified_flat_pins(
        &self,
        query: &str,
        is_current: &impl Fn() -> bool,
        mut emit: impl FnMut(ResolvedPrimitive, &str) -> bool,
    ) -> Option<bool> {
        let Some((instance, pin)) = query.rsplit_once('/') else {
            return Some(false);
        };
        if self.snapshot.shapes().is_empty() || instance.is_empty() || pin.is_empty() {
            return Some(false);
        }
        let mut paths = HashSet::new();
        self.visit_named_shapes(
            NameSearch::Exact(&BTreeSet::from([Cow::Borrowed(instance)])),
            Some(&[OwnerType::InstanceBBox, OwnerType::InstanceHalo]),
            is_current,
            |id, _| {
                if let Some(p) = self.resolve_shape_id(id) {
                    paths.insert(p.owner_ref.path0);
                }
                false
            },
        )?;
        if paths.is_empty() {
            return Some(false);
        }
        self.visit_named_shapes(
            NameSearch::Exact(&BTreeSet::from([Cow::Borrowed(pin)])),
            Some(&[OwnerType::InstancePinPortShape]),
            is_current,
            |id, _| {
                self.resolve_shape_id(id)
                    .is_some_and(|p| paths.contains(&p.owner_ref.path0) && emit(p, query))
            },
        )
    }

    /// Searches owner names, including aliases. Returns `None` when cancelled.
    pub fn query_owner_name_pattern_bounded(
        &self,
        pattern: &Regex,
        owner_types: Option<&[OwnerType]>,
        limit: usize,
        is_current: impl Fn() -> bool,
    ) -> Option<BoundedShapeSearch> {
        self.search_shapes(
            NameSearch::Pattern(pattern),
            owner_types,
            limit,
            &is_current,
        )
    }

    /// Searches pin and connected net shapes. Returns `None` when cancelled.
    pub fn query_pin_name_bounded(
        &self,
        pin_name: &str,
        limit: usize,
        is_current: &(impl Fn() -> bool + Sync),
    ) -> Option<BoundedShapeSearch> {
        let endpoints = self.connectivity_metadata();
        let mut names = BTreeSet::new();
        let connectivity = self.connectivity_index.get();
        let indices = connectivity.and_then(|index| index.indices_for_pin(pin_name));
        let candidate_indices = indices.into_iter().flatten().copied().chain(
            connectivity
                .is_none()
                .then_some(0..endpoints.len())
                .into_iter()
                .flatten(),
        );
        for (index, endpoint_index) in candidate_indices.enumerate() {
            check_current(index, is_current)?;
            let endpoint = &endpoints[endpoint_index];
            if connectivity.is_none() && !endpoint_matches_pin(endpoint, pin_name) {
                continue;
            }
            names.extend([
                Cow::Borrowed(endpoint.pin_name.as_str()),
                Cow::Borrowed(endpoint.net_name.as_str()),
            ]);
            if !endpoint.instance_name.is_empty() && !endpoint.pin_name.is_empty() {
                names.insert(Cow::Owned(format!(
                    "{}/{}",
                    endpoint.instance_name, endpoint.pin_name
                )));
            }
        }

        let mut result = self.search_shapes(NameSearch::Exact(&names), None, limit, is_current)?;
        if !result.truncated && result.shape_ids.is_empty() {
            let names = name_and_local_name(pin_name).map(Cow::Borrowed).collect();
            result = self.search_shapes(NameSearch::Exact(&names), None, limit, is_current)?;
        }
        self.include_master_pins(result, pin_name, limit, is_current)
    }

    // Master pin names are local strings, not owner aliases. Do not expand a
    // row per placement/term, or prewarm the timing index during a cold search.
    fn include_master_pins(
        &self,
        result: BoundedShapeSearch,
        pin_name: &str,
        limit: usize,
        is_current: &impl Fn() -> bool,
    ) -> Option<BoundedShapeSearch> {
        if result.truncated || self.v2.is_none() || pin_name.is_empty() {
            return Some(result);
        }
        let mut results = SearchResults::new(limit);
        results.ids.extend(result.shape_ids);
        let names = BTreeSet::from([Cow::Borrowed(pin_name)]);
        self.visit_master_pins(
            pin_name,
            &NameSearch::Exact(&names),
            is_current,
            |inst_idx, _, _| results.insert(self.snapshot.instances()[inst_idx as usize].shape_id),
        )?;
        results.finish(is_current)
    }

    // Cache only the first matching local rectangle per master: the search
    // contract returns one representative per physical ID, not every port part.
    fn visit_master_pins(
        &self,
        query: &str,
        search: &NameSearch<'_>,
        is_current: &impl Fn() -> bool,
        mut emit: impl FnMut(u32, u32, &str) -> bool,
    ) -> Option<bool> {
        let Some(v2) = &self.v2 else {
            return Some(false);
        };
        let (instance, pin) = query
            .rsplit_once('/')
            .map_or((None, query), |(i, p)| (Some(i), p));
        let exact = matches!(search, NameSearch::Exact(_));
        let mut matching = HashMap::new();
        let mut visit = |idx: u32| -> Option<bool> {
            let inst = &self.snapshot.instances()[idx as usize];
            let instance_name = self.snapshot.name_by_id(inst.name_id).unwrap_or_default();
            if instance.is_some_and(|name| {
                if exact {
                    instance_name != name
                } else {
                    !instance_name.ends_with(name)
                }
            }) {
                return Some(false);
            }
            let hit = match matching.entry(inst.master_id) {
                std::collections::hash_map::Entry::Occupied(entry) => *entry.get(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    let master = &self.snapshot.master_geometries()[inst.master_id as usize];
                    let mut found = None;
                    for (i, local) in instancing::master_rects(&self.snapshot, master)
                        .iter()
                        .enumerate()
                    {
                        check_current(i, is_current)?;
                        if local.kind != 0 {
                            continue;
                        }
                        let Some(name) = self.snapshot.name_by_id(local.pin_name_id) else {
                            continue;
                        };
                        let matches = if exact {
                            name == pin
                        } else if instance.is_some() {
                            name.starts_with(pin)
                        } else {
                            search.matches(name)
                        };
                        if matches {
                            found = Some((i as u32, name));
                            break;
                        }
                    }
                    *entry.insert(found)
                }
            };
            let Some((local_rect_idx, name)) = hit else {
                return Some(false);
            };
            Some(if instance.is_some() {
                emit(idx, local_rect_idx, &format!("{instance_name}/{name}"))
            } else {
                emit(idx, local_rect_idx, name)
            })
        };
        let lookup = self
            .name_index
            .get()
            .and_then(|index| index.owner_shapes.get());
        if let (Some(name), Some(lookup)) = (instance.filter(|_| exact), lookup) {
            for (i, &id) in lookup
                .by_name
                .get(name)
                .unwrap_or_default()
                .iter()
                .enumerate()
            {
                check_current(i, is_current)?;
                let Some(PrimitiveRef::InstanceBBox(idx)) = v2.ids.find(&self.snapshot, id) else {
                    continue;
                };
                if visit(idx)? {
                    return Some(true);
                }
            }
        } else {
            for i in 0..self.snapshot.instances().len() {
                check_current(i, is_current)?;
                if visit(i as u32)? {
                    return Some(true);
                }
            }
        }
        Some(false)
    }

    /// Searches shapes for a bus and its members. Returns `None` when cancelled.
    pub fn query_bus_name_bounded(
        &self,
        bus_name: &str,
        limit: usize,
        is_current: &(impl Fn() -> bool + Sync),
    ) -> Option<BoundedShapeSearch> {
        let Some(bus) = find_named(self.bus_metadata(), |bus| bus.name == bus_name, is_current)?
        else {
            return Some(BoundedShapeSearch::default());
        };
        let mut names = BTreeSet::new();
        for (index, name) in bus.net_names.iter().chain(&bus.pin_names).enumerate() {
            check_current(index, is_current)?;
            names.extend(name_and_local_name(name).map(Cow::Borrowed));
        }
        let result = self.search_shapes(NameSearch::Exact(&names), None, limit, is_current)?;
        if result.truncated || !result.shape_ids.is_empty() {
            return Some(result);
        }
        let names = BTreeSet::from([Cow::Borrowed(bus_name)]);
        self.search_shapes(NameSearch::Exact(&names), None, limit, is_current)
    }

    /// Searches shapes for a group's instances and region. Returns `None` when cancelled.
    pub fn query_group_name_bounded(
        &self,
        group_name: &str,
        limit: usize,
        is_current: &(impl Fn() -> bool + Sync),
    ) -> Option<BoundedShapeSearch> {
        let Some(group) = find_named(
            self.group_metadata(),
            |group| group.name == group_name,
            is_current,
        )?
        else {
            return Some(BoundedShapeSearch::default());
        };
        let mut names = BTreeSet::from([Cow::Borrowed(group.region_name.as_str())]);
        for (index, name) in group.instance_names.iter().enumerate() {
            check_current(index, is_current)?;
            names.insert(Cow::Borrowed(name.as_str()));
        }
        self.search_shapes(NameSearch::Exact(&names), None, limit, is_current)
    }

    fn search_shapes(
        &self,
        search: NameSearch<'_>,
        owner_types: Option<&[OwnerType]>,
        limit: usize,
        is_current: &impl Fn() -> bool,
    ) -> Option<BoundedShapeSearch> {
        let mut results = SearchResults::new(limit);
        self.visit_named_shapes(search, owner_types, is_current, |id, _| results.insert(id))?;
        results.finish(is_current)
    }

    // Both ID-only and primitive searches share cold mapped scans and warm
    // name rows. Preserve the matched alias rather than re-reading the canonical name.
    fn visit_named_shapes(
        &self,
        search: NameSearch<'_>,
        owner_types: Option<&[OwnerType]>,
        is_current: &impl Fn() -> bool,
        mut emit: impl FnMut(ShapeId, &str) -> bool,
    ) -> Option<bool> {
        let allows_shape =
            |shape_id| owner_types.is_none_or(|types| self.shape_has_owner_type(shape_id, types));
        if let Some(lookup) = self
            .name_index
            .get()
            .and_then(|index| index.owner_shapes.get())
        {
            let mut add_matches = |name: &str, shape_ids: &[ShapeId]| -> Option<bool> {
                for (index, &id) in shape_ids.iter().enumerate() {
                    check_current(index, is_current)?;
                    if allows_shape(id) && emit(id, name) {
                        return Some(true);
                    }
                }
                Some(false)
            };
            match search {
                NameSearch::Pattern(_) | NameSearch::LiteralSubstring(_) => {
                    for (index, (name, shape_ids)) in lookup.by_name.iter().enumerate() {
                        check_current(index, is_current)?;
                        if search.matches(name) && add_matches(name, shape_ids)? {
                            return Some(true);
                        }
                    }
                }
                NameSearch::Exact(names) => {
                    for (index, name) in names.iter().enumerate() {
                        check_current(index, is_current)?;
                        if name.is_empty() {
                            continue;
                        }
                        if let Some(shape_ids) = lookup.by_name.get(name.as_ref()) {
                            if add_matches(name, shape_ids)? {
                                return Some(true);
                            }
                        }
                    }
                }
            }
        } else {
            // Query the mapped data directly while the optional lookup is cold.
            // Its full build sorts and copies live shape IDs, which would delay cancellation.
            let mut matching_owners = HashMap::new();
            for (index, record) in self.snapshot.name_records().iter().enumerate() {
                check_current(index, is_current)?;
                if record.owner_type == OwnerType::None as u8
                    || owner_types
                        .is_some_and(|types| !types.iter().any(|&t| t as u8 == record.owner_type))
                {
                    continue;
                }
                if let Some(name) = self
                    .snapshot
                    .owner_name(record)
                    .filter(|name| search.matches(name))
                {
                    matching_owners
                        .entry((record.owner_type, record.owner_id))
                        .or_insert(name);
                }
            }
            if !matching_owners.is_empty() {
                for (index, shape) in self.snapshot.shapes().iter().enumerate() {
                    check_current(index, is_current)?;
                    if shape.state == ShapeState::Alive as u8
                        && self
                            .owner_for_shape(shape)
                            .and_then(|owner| {
                                matching_owners.get(&(owner.owner_type, owner.owner_id))
                            })
                            .is_some_and(|name| allows_shape(shape.id) && emit(shape.id, name))
                    {
                        return Some(true);
                    }
                }
                let wires = if owner_types.is_none_or(|types| {
                    types.contains(&OwnerType::NetWireSegment)
                        || types.contains(&OwnerType::SpecialWireSegment)
                }) {
                    self.snapshot.wires()
                } else {
                    &[]
                };
                for (index, wire) in wires.iter().enumerate() {
                    check_current(index, is_current)?;
                    let kind = wire.owner_type();
                    if owner_types.is_none_or(|types| types.contains(&kind))
                        && matching_owners
                            .get(&(kind as u8, wire.owner_id))
                            .is_some_and(|name| {
                                emit(self.snapshot.wire_base_shape_id() + index as u64, name)
                            })
                    {
                        return Some(true);
                    }
                }
                let vias = if owner_types.is_none_or(|types| types.contains(&OwnerType::Via)) {
                    self.snapshot.via_instances()
                } else {
                    &[]
                };
                for (index, via) in vias.iter().enumerate() {
                    check_current(index, is_current)?;
                    if matching_owners
                        .get(&(OwnerType::Via as u8, via.owner_id))
                        .is_some_and(|name| {
                            emit(self.snapshot.via_base_shape_id() + index as u64, name)
                        })
                    {
                        return Some(true);
                    }
                }
            }
            if owner_types.is_some_and(|types| {
                !types.contains(&OwnerType::InstanceBBox)
                    && !types.contains(&OwnerType::InstanceHalo)
            }) {
                return Some(false);
            }
            // Local name records are not owner aliases. An instance can be a
            // match even if the owner-name table had no matches at all.
            for (index, inst) in self.snapshot.instances().iter().enumerate() {
                check_current(index, is_current)?;
                let named = self
                    .snapshot
                    .name_by_id(inst.name_id)
                    .filter(|name| search.matches(name));
                for (kind, id) in owner_shapes::instance_shapes(inst) {
                    let name = named
                        .or_else(|| matching_owners.get(&(kind as u8, inst.owner_id)).copied());
                    if owner_types.is_none_or(|types| types.contains(&kind))
                        && name.is_some_and(|name| emit(id, name))
                    {
                        return Some(true);
                    }
                }
            }
        }
        Some(false)
    }
}

enum NameSearch<'a> {
    LiteralSubstring(&'a str),
    Pattern(&'a Regex),
    Exact(&'a BTreeSet<Cow<'a, str>>),
}

impl NameSearch<'_> {
    fn matches(&self, name: &str) -> bool {
        match self {
            Self::LiteralSubstring(query) => name.contains(query),
            Self::Pattern(pattern) => pattern.is_match(name),
            Self::Exact(names) => !name.is_empty() && names.contains(name),
        }
    }
}

fn name_and_local_name(name: &str) -> impl Iterator<Item = &str> {
    std::iter::once(name).chain(name.rsplit_once('/').map(|(_, local)| local))
}

fn check_current(index: usize, is_current: &impl Fn() -> bool) -> Option<()> {
    (!index.is_multiple_of(256) || is_current()).then_some(())
}

fn find_named<'a, T>(
    items: &'a [T],
    matches: impl Fn(&T) -> bool,
    is_current: &impl Fn() -> bool,
) -> Option<Option<&'a T>> {
    for (index, item) in items.iter().enumerate() {
        check_current(index, is_current)?;
        if matches(item) {
            return Some(Some(item));
        }
    }
    is_current().then_some(None)
}

struct SearchResults {
    ids: BTreeSet<ShapeId>,
    limit: usize,
    truncated: bool,
}

impl SearchResults {
    fn new(limit: usize) -> Self {
        Self {
            ids: BTreeSet::new(),
            limit,
            truncated: false,
        }
    }

    fn insert(&mut self, id: ShapeId) -> bool {
        if self.ids.len() < self.limit {
            self.ids.insert(id);
        } else if !self.ids.contains(&id) {
            self.truncated = true;
        }
        self.truncated
    }

    fn finish(self, is_current: &impl Fn() -> bool) -> Option<BoundedShapeSearch> {
        is_current().then(|| BoundedShapeSearch {
            shape_ids: self.ids.into_iter().collect(),
            truncated: self.truncated,
        })
    }
}
