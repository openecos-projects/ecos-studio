<a id="parameter.harden.liberty"></a>
## parameter.harden.liberty

**Meaning:** The Liberty-corner inventory reused by Harden.

**Role:** Harden uses each signoff item's Liberty files to derive its timing models.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **config.harden**

<a id="parameter.harden.max_parallel_corners"></a>
## parameter.harden.max_parallel_corners

**Meaning:** The `max_parallel_corners` configuration field for Harden.

**Role:** It is parsed by the underlying stage tool and has effect only when that tool consumes the field.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **config.harden**

<a id="parameter.harden.signoff"></a>
## parameter.harden.signoff

**Meaning:** The STA-to-RCX corner matrix reused by Harden.

**Role:** Harden resolves SDC and SPEF inputs for each item and uses the TYP/TYPICAL max model as the default LIB.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **config.harden**
