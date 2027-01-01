#pragma once

#include "rust/cxx.h"

namespace chip_view_backend {

struct MacroStagingManifest;

MacroStagingManifest read_macro_staging_manifest(rust::Slice<const uint8_t> path);

}  // namespace chip_view_backend
