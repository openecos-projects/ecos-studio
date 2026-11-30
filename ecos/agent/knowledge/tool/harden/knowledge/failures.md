<a id="failure.harden.preconditions"></a>
## failure.harden.preconditions

**Failure mode:** Harden requires a loaded database, a TYP/TYPICAL signoff item, a workspace STA config path, and a PDK GDS layer map. Missing timing models or export failures prevent successful delivery.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.engine"></a>
## failure.harden.engine

**Failure mode:** Without an ECC module, abstract LEF, timing-model LIB, and hardened GDS are not generated.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.signoff_config"></a>
## failure.harden.signoff_config

**Failure mode:** Harden requires a TYP/TYPICAL signoff item and the workspace STA config path before exporting delivery artifacts.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.lef"></a>
## failure.harden.lef

**Failure mode:** An exception from the EccDB abstract LEF exporter stops Harden before the run is marked successful.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.lib"></a>
## failure.harden.lib

**Failure mode:** A missing or empty max or min Liberty model stops Harden before export of the physical views.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.gds"></a>
## failure.harden.gds

**Failure mode:** A missing PDK layer map or a GDS export exception stops Harden before completion.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.delivery"></a>
## failure.harden.delivery

**Failure mode:** The final missing-artifact metric counts absent GDS, LEF, or LIB. It is a package-completeness gate, not a substitute for checking their contents.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**

<a id="failure.harden.terminal_evidence"></a>
## failure.harden.terminal_evidence

**Failure mode:** A successful subflow checkpoint records progress, not a terminal claim. Verify the stage return state together with its declared artifacts, feature records, QoR payloads, and log before reporting completion.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**, **eccdb.gds**, **ista.interface**
