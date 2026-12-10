use super::{ChipViewDb, HashSet, NetMetadata, OwnerType};

impl ChipViewDb {
    /// Includes special nets exported only through the owner-name table.
    pub fn editable_net_metadata(&self) -> &[NetMetadata] {
        self.editable_nets.get_or_init(|| {
            let declared = self.net_metadata();
            let mut nets = declared.to_vec();
            let mut seen: HashSet<&str> = declared.iter().map(|net| net.name.as_str()).collect();
            for name in self
                .snapshot
                .name_records()
                .iter()
                .filter(|r| r.owner_type == OwnerType::SpecialWireSegment as u8)
                .filter_map(|r| self.snapshot.owner_name(r))
                .filter(|name| !name.is_empty() && seen.insert(name))
            {
                let lower = name.to_ascii_lowercase();
                let ground = ["vss", "gnd", "ground"].iter().any(|s| lower.contains(s));
                nets.push(NetMetadata {
                    name: name.into(),
                    kind: if ground { "ground" } else { "power" }.into(),
                });
            }
            nets[declared.len()..].sort_unstable_by(|a, b| a.name.cmp(&b.name));
            nets
        })
    }

    pub fn editable_net_kind_for_name(&self, net_name: &str) -> Option<&str> {
        self.net_kind_for_name(net_name).or_else(|| {
            let special = &self.editable_net_metadata()[self.net_metadata().len()..];
            let index = special
                .binary_search_by(|net| net.name.as_str().cmp(net_name))
                .ok()?;
            Some(special[index].kind.as_str())
        })
    }
}
