//! Compact sorted shape lists for owner and name queries.
use super::*;
use chipgeom_format::InstanceRecord;

pub(super) fn instance_shapes(inst: &InstanceRecord) -> impl Iterator<Item = (OwnerType, ShapeId)> {
    let halo = inst
        .shape_id
        .checked_add(inst.halo_shape_id_off.into())
        .filter(|_| inst.has_halo != 0)
        .map(|id| (OwnerType::InstanceHalo, id));
    std::iter::once((OwnerType::InstanceBBox, inst.shape_id)).chain(halo)
}

impl ChipViewDb {
    // Preserve lazy name-only lookups. Before calling the slice-based query API,
    // populate the same OnceLock used by the parallel timing prewarm.
    pub(super) fn indexed_names(&self) -> &OwnerNameIndex {
        let names = self.name_index();
        names
            .owner_shapes
            .get_or_init(|| names.index_owner_rows(OwnerRows::from_snapshot(&self.snapshot)));
        names
    }
}

// Keep offsets compact on ordinary snapshots without narrowing large tables or
// alias-expanded name lists that exceed u32::MAX entries.
#[derive(Clone, Debug)]
struct Rows {
    offsets: LayerIndices,
    shapes: Vec<ShapeId>,
}

impl Rows {
    fn new(mut offsets: Vec<usize>, mut shapes: Vec<ShapeId>) -> Self {
        // Sort each row independently and compact duplicates in place.
        let mut end = 0;
        for row in 0..offsets.len() - 1 {
            let range = offsets[row]..offsets[row + 1];
            offsets[row] = end;
            shapes[range.clone()].sort_unstable();
            for i in range {
                if end == offsets[row] || shapes[i] != shapes[end - 1] {
                    shapes[end] = shapes[i];
                    end += 1;
                }
            }
        }
        *offsets.last_mut().unwrap() = end;
        shapes.truncate(end);
        shapes.shrink_to_fit();
        let offsets = if u32::try_from(end).is_ok() {
            LayerIndices::Compact(offsets.into_iter().map(|n| n as u32).collect())
        } else {
            LayerIndices::Wide(offsets.into())
        };
        Self { offsets, shapes }
    }

    fn get(&self, row: usize) -> &[ShapeId] {
        &self.shapes[self.offsets.get(row)..self.offsets.get(row + 1)]
    }

    fn bytes(&self) -> usize {
        self.offsets.bytes() + self.shapes.capacity() * size_of::<ShapeId>()
    }
}

#[derive(Default)]
struct OwnerRuns {
    ids: Vec<u64>,
    starts: Vec<usize>,
    shapes: Vec<ShapeId>,
}

impl OwnerRuns {
    fn push(&mut self, owner: u64, shape: ShapeId) {
        if self.ids.last() != Some(&owner) {
            self.ids.push(owner);
            self.starts.push(self.shapes.len());
        }
        self.shapes.push(shape);
    }

    fn finish(mut self) -> OwnerRows {
        self.starts.push(self.shapes.len());
        // Exporters typically emit each type in owner order. Only regroup
        // interleaved owners when the snapshot actually needs it.
        if !self.ids.is_sorted() {
            let mut order: Vec<_> = (0..self.ids.len()).collect();
            order.sort_unstable_by_key(|&i| self.ids[i]);
            let mut sorted = Self::default();
            sorted.shapes.reserve_exact(self.shapes.len());
            for i in order {
                for &shape in &self.shapes[self.starts[i]..self.starts[i + 1]] {
                    sorted.push(self.ids[i], shape);
                }
            }
            return sorted.finish();
        }
        OwnerRows {
            ids: self.ids,
            rows: Rows::new(self.starts, self.shapes),
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct OwnerRows {
    ids: Vec<u64>,
    rows: Rows,
}

#[derive(Clone, Debug)]
pub(super) struct OwnerShapeLookup {
    pub(super) by_name: NamedRows,
    by_type: Vec<OwnerRows>,
}

#[derive(Clone, Debug)]
pub(super) struct NamedRows {
    sorted: Vec<(Arc<str>, usize)>,
    rows: Rows,
}

impl NamedRows {
    pub(super) fn get(&self, name: &str) -> Option<&[ShapeId]> {
        let i = self
            .sorted
            .binary_search_by(|(key, _)| key.as_ref().cmp(name))
            .ok()?;
        Some(self.rows.get(self.sorted[i].1))
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = (&Arc<str>, &[ShapeId])> {
        self.sorted
            .iter()
            .map(|(name, row)| (name, self.rows.get(*row)))
    }
}

impl OwnerShapeLookup {
    pub(super) fn get(&self, kind: u8, id: u64) -> Option<&[ShapeId]> {
        let table = self.by_type.get(kind as usize)?;
        Some(table.rows.get(table.ids.binary_search(&id).ok()?))
    }

    pub(super) fn bytes(&self) -> usize {
        self.by_name.rows.bytes()
            + self.by_name.sorted.capacity() * size_of::<(Arc<str>, usize)>()
            + self
                .by_type
                .iter()
                .map(|table| table.ids.capacity() * size_of::<u64>() + table.rows.bytes())
                .sum::<usize>()
    }
}

impl OwnerRows {
    pub(super) fn from_snapshot(snapshot: &GeometrySnapshot) -> Vec<Self> {
        Self::build(snapshot.shapes(), snapshot.owners(), Some(snapshot))
    }

    fn build(
        shapes: &[ShapeRecord],
        owners: &[OwnerRef],
        placements: Option<&GeometrySnapshot>,
    ) -> Vec<Self> {
        let mut runs = Vec::new();
        let mut push = |kind: u8, owner_id, shape_id| {
            let kind = kind as usize;
            if kind >= runs.len() {
                runs.resize_with(kind + 1, OwnerRuns::default);
            }
            runs[kind].push(owner_id, shape_id);
        };
        for shape in shapes {
            if shape.state != ShapeState::Alive as u8 {
                continue;
            }
            let Some(owner) = owners.get(shape.owner_index as usize) else {
                continue;
            };
            push(owner.owner_type, owner.owner_id, shape.id);
        }
        if let Some(snapshot) = placements {
            for (i, w) in snapshot.wires().iter().enumerate() {
                push(
                    w.owner_type() as u8,
                    w.owner_id,
                    snapshot.wire_base_shape_id() + i as u64,
                );
            }
            for inst in snapshot.instances() {
                for (kind, id) in instance_shapes(inst) {
                    push(kind as u8, inst.owner_id, id);
                }
            }
            for (index, via) in snapshot.via_instances().iter().enumerate() {
                push(
                    OwnerType::Via as u8,
                    via.owner_id,
                    snapshot.via_base_shape_id() + index as u64,
                );
            }
        }
        runs.into_iter().map(OwnerRuns::finish).collect()
    }
}

impl OwnerNameIndex {
    pub(super) fn build_owner_shapes(
        &self,
        shapes: &[ShapeRecord],
        owners: &[OwnerRef],
    ) -> OwnerShapeLookup {
        self.index_owner_rows(OwnerRows::build(shapes, owners, None))
    }

    pub(super) fn index_owner_rows(&self, by_type: Vec<OwnerRows>) -> OwnerShapeLookup {
        let by_name = self.named_rows(&by_type);
        OwnerShapeLookup { by_type, by_name }
    }

    fn named_rows(&self, tables: &[OwnerRows]) -> NamedRows {
        // Merge sorted owner IDs with all names (including aliases). Count
        // first, then use the prefix sums as write cursors for the flat array.
        let visit = |emit: &mut dyn FnMut(usize, &[ShapeId])| {
            for (table, names) in tables.iter().zip(&self.name_by_type) {
                let mut names = names.iter().peekable();
                for (row, &owner) in table.ids.iter().enumerate() {
                    while let Some(&&(id, name)) = names.peek() {
                        if id > owner {
                            break;
                        }
                        if id == owner {
                            emit(name as usize, table.rows.get(row));
                        }
                        names.next();
                    }
                }
            }
        };
        let mut offsets = vec![0; self.names.len() + 1];
        visit(&mut |name, ids| offsets[name + 1] += ids.len());
        let mut total = 0;
        for offset in offsets.iter_mut().skip(1) {
            let count = *offset;
            *offset = total;
            total += count;
        }
        let mut shapes = vec![0; total];
        visit(&mut |name, ids| {
            let cursor = &mut offsets[name + 1];
            shapes[*cursor..*cursor + ids.len()].copy_from_slice(ids);
            *cursor += ids.len();
        });
        let mut sorted: Vec<_> = offsets
            .windows(2)
            .enumerate()
            .filter(|(_, bounds)| bounds[0] != bounds[1])
            .map(|(i, _)| (Arc::clone(&self.names[i]), i))
            .collect();
        sorted.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        NamedRows {
            sorted,
            rows: Rows::new(offsets, shapes),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interleaved_sparse_owners_share_aliases_in_lexical_search_order() {
        let kind = OwnerType::Via as u8;
        let owners = [u64::MAX, 7, 0].map(|owner_id| OwnerRef {
            owner_type: kind,
            owner_id,
            ..Default::default()
        });
        let shapes =
            [(0, 9), (1, 5), (0, 3), (2, 4), (0, 3), (1, 3)].map(|(owner_index, id)| ShapeRecord {
                id,
                owner_index,
                state: ShapeState::Alive as u8,
                ..Default::default()
            });
        let index = OwnerNameIndex::from_names([
            (kind, u64::MAX, "z"),
            (kind, 7, "a"),
            (kind, u64::MAX, "a"),
            (kind, u64::MAX, "z"),
            (kind, 7, "a"),
            (kind, 8, "unused"),
        ]);
        assert_eq!(index.name_for_owner(kind, u64::MAX), Some("z"));
        assert_eq!(index.query_owner(&shapes, &owners, kind, u64::MAX), [3, 9]);
        assert_eq!(index.query_owner(&shapes, &owners, kind, 0), [4]);
        assert_eq!(index.query(&shapes, &owners, "a"), [3, 5, 9]);
        assert_eq!(
            index.query_pattern(&shapes, &owners, &Regex::new(".*").unwrap()),
            [3, 5, 9, 3, 9]
        );
    }
}
