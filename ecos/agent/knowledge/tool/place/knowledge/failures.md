<a id="failure.place.dreamplace_import"></a>
## failure.place.dreamplace_import

`is_eda_exist()` catches a DreamPlace import exception, records `dreamplace: import failed`, and makes the step return `False`. Check the runtime `dreamplace` module and its compiled dependencies.

**Source evidence:** **dreamplace.utility**, **dreamplace.runner**

<a id="failure.place.missing_ecc_module"></a>
## failure.place.missing_ecc_module

The ECC backend requires `get_eda_instance()` to return a database module before placement. The OpenROAD placement backend skips this lookup.

**Source evidence:** **dreamplace.runner**

<a id="failure.place.overflow_or_nonfinite_objective"></a>
## failure.place.overflow_or_nonfinite_objective

For standalone placement, the overflow gate compares final overflow against `stop_overflow` plus the nonnegative `placement_overflow_tolerance`. Excess overflow or a non-finite objective makes `NonLinearPlace` skip legalization and detailed placement and return infinite HPWL.

**Source evidence:** **dreamplace.nonlinear**

<a id="failure.place.infinite_hpwl"></a>
## failure.place.infinite_hpwl

`DreamplaceModule` accepts the result statuses `ok`, `success`, and `completed`. Without a status, it rejects missing or non-finite HPWL.

**Source evidence:** **dreamplace.module**

<a id="failure.place.missing_feature_map"></a>
## failure.place.missing_feature_map

The runner requests `feature_placement_map(json_path=step.feature.map)`. When the expected map is missing, it must not claim that QoR metrics were generated.

**Source evidence:** **dreamplace.runner**, **ecc.builder**

<a id="failure.place.missing_external_detailed_placer"></a>
## failure.place.missing_external_detailed_placer

When `detailed_place_engine` is configured but its path does not exist, `PlacementEngine` records only a warning. The shipped configuration leaves the engine path empty, so no external detailed placer is invoked; in-process detailed placement is controlled separately by `detailed_place_flag`.

**Source evidence:** **dreamplace.placer**, **dreamplace.config**

<a id="failure.place.misleading_subflow_success"></a>
## failure.place.misleading_subflow_success

The runner marks the placement subflow incomplete if DreamPlace fails. A successful subflow can still precede a failed `save_data` call, so check the terminal result and saved artifacts.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**
