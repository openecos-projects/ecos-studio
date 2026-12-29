# ICS55 9T GCD clock tree

This is the C++ producer's CTS output for the 100 MHz ECC GCD example.
The Rust reader and the desktop fixture share these five binary files.
The desktop layout has different physical owners, so the desktop fixture
clears the optional owner links in its own copy.

## Regenerate

Use ECC `10417ea960368e86b74cf16ac10ab309541d117e` with the
`ics55-9t-standard` profile. Run in a fresh directory. The clock is named
`clk` to match the desktop workspace.

```sh
ecc init gcd --example gcd
sed 's/-name CLK_clk /-name clk /' gcd/timing_constraints_template.tcl > clock.tcl
mv clock.tcl gcd/timing_constraints_template.tcl
ecc run --project gcd --from synthesis --to cts \
  --set geometry.snapshot=true --set geometry.clock_tree=true
```

Read the five `clock_tree_*` paths for meta, nodes, edges, timing and strings
from `gcd/default/08_cts_ecc/output/geometry/geometry.manifest`. Resolve them
relative to that manifest and copy all five files together. Keep the original
`owner_count` in the Rust test manifest and check the desktop CTS metrics
against `08_cts_ecc/feature/cts.step.json`.

The graph has one input port, 34 flip-flops, four buffers and two clock gates.
Buffers and gates each contribute two nodes. The 47 nodes have 46 edges and
188 timing records.
