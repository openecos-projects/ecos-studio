"""Regenerate the v3 analysis fixtures with ECCDB's Python binding."""

from pathlib import Path
from tempfile import TemporaryDirectory

from ecc_tools_bin.ecc_py import eccdb


def main():
    output = Path(__file__).resolve().parent
    lef = output.parents[4] / "crates/chip-view-backend/tests/fixtures/placed_pin.lef"
    with TemporaryDirectory() as directory:
        definition = Path(directory) / "analysis.def"
        for name, clock_x, finding in (
            ("spacing", 120, "spacing"),
            ("top", 360, "top"),
            ("empty", 120, None),
        ):
            definition.write_text(
                f"""VERSION 5.8 ;
DIVIDERCHAR "/" ;
BUSBITCHARS "[]" ;
DESIGN analysis ;
UNITS DISTANCE MICRONS 1000 ;
DIEAREA ( 0 0 ) ( 5000 5000 ) ;
COMPONENTS 1 ;
  - U0 CELL + PLACED ( 1000 1000 ) N ;
END COMPONENTS
PINS 1 ;
  - CLK + NET clk + DIRECTION INPUT + USE CLOCK
    + LAYER M1 ( -10 -10 ) ( 10 10 ) + PLACED ( {clock_x} 300 ) N ;
END PINS
NETS 1 ;
  - clk ( PIN CLK ) ( U0 A ) + USE CLOCK ;
END NETS
END DESIGN
""",
                encoding="utf-8",
            )
            db = eccdb.Database.open_lef_def([lef], definition)
            if finding is None:
                db.packs.clear_drc_violations()
            else:
                db.packs.add_drc_violation(eccdb.Rect(20, 30, 60, 90), finding, "M1", [0], 20)
            db.packs.capture_clock_tree_topology()
            assert db.packs.clock_tree_summary()["nodes"] == 2
            db.write_binary(output / f"{name}.edb", codec="none")


if __name__ == "__main__":
    main()
