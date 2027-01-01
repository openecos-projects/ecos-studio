#pragma once

#include "rust/cxx.h"

#include <array>
#include <memory>

namespace chip_view_backend {
struct IrSample;
struct IrGrids;
struct IrDocument;
struct IrRevealCell;
struct IrRevealBatch;

class IrReveal
{
 public:
  explicit IrReveal(rust::Slice<const IrRevealCell> cells);
  ~IrReveal();
  [[nodiscard]] IrRevealBatch query(const std::array<int64_t, 4>& bounds, float progress) const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

IrGrids aggregate_ir(rust::Slice<const IrSample> samples);
IrDocument parse_ir_document(rust::Slice<const uint8_t> bytes);
std::unique_ptr<IrReveal> build_ir_reveal(rust::Slice<const IrRevealCell> cells);
}
