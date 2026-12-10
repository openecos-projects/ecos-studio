#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouteStatus {
    Unknown = 0,
    Routed = 1,
    Fixed = 2,
    Cover = 3,
    NoShield = 4,
}

impl RouteStatus {
    pub const fn from_flags(flags: u16) -> Self {
        match flags & 0x0007 {
            1 => Self::Routed,
            2 => Self::Fixed,
            3 => Self::Cover,
            4 => Self::NoShield,
            _ => Self::Unknown,
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialShapeKind {
    None = 0,
    Ring = 1,
    PadRing = 2,
    BlockRing = 3,
    Stripe = 4,
    FollowPin = 5,
    IoWire = 6,
    CoreWire = 7,
    BlockWire = 8,
    BlockageWire = 9,
    FillWire = 10,
}

impl SpecialShapeKind {
    pub const fn from_flags(flags: u16) -> Self {
        match (flags & 0x0078) >> 3 {
            1 => Self::Ring,
            2 => Self::PadRing,
            3 => Self::BlockRing,
            4 => Self::Stripe,
            5 => Self::FollowPin,
            6 => Self::IoWire,
            7 => Self::CoreWire,
            8 => Self::BlockWire,
            9 => Self::BlockageWire,
            10 => Self::FillWire,
            _ => Self::None,
        }
    }
}

pub const fn is_manual_edit(flags: u16) -> bool {
    flags & 0x0080 != 0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fields_are_independent_and_ignore_reserved_bits() {
        for status in 0..8_u16 {
            for kind in 0..16_u16 {
                for manual in [false, true] {
                    let flags = 0xff00 | (u16::from(manual) << 7) | (kind << 3) | status;
                    assert_eq!(
                        RouteStatus::from_flags(flags) as u16,
                        if status < 5 { status } else { 0 }
                    );
                    assert_eq!(
                        SpecialShapeKind::from_flags(flags) as u16,
                        if kind < 11 { kind } else { 0 }
                    );
                    assert_eq!(is_manual_edit(flags), manual);
                }
            }
        }
    }
}
