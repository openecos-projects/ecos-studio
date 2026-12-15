#include "chip-view-backend/src/replay_drc.rs.h"

#include <algorithm>
#include <cstring>
#include <filesystem>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

#include "binary/v3/BinaryV3Reader.h"
#include "binary/v3/ChunkData.h"

namespace chip_view_backend {
namespace {

using namespace eccdb::binary_v3;

template <typename Record>
class Records
{
 public:
  Records(const detail::ChunkView& chunk, PodTable table) : table_(table)
  {
    if (table.stride < sizeof(Record) || table.stride % alignof(Record) != 0) {
      throw std::runtime_error("invalid Binary v3 replay DRC table stride");
    }
    data_ = chunk.slice({table.offset, uint64_t{table.count} * table.stride});
  }

  [[nodiscard]] uint32_t size() const noexcept { return table_.count; }

  [[nodiscard]] Record at(uint32_t index) const
  {
    if (index >= table_.count) throw std::runtime_error("invalid Binary v3 replay DRC table index");
    Record result;
    std::memcpy(&result, data_.data() + uint64_t{index} * table_.stride, sizeof(Record));
    return result;
  }

 private:
  PodTable table_;
  std::span<const char> data_;
};

class Symbols
{
 public:
  explicit Symbols(const BinaryV3Chunk& chunk)
      : view_(chunk.bytes), header_(view_.at<SymbolTableHeader>()), ranges_(view_, header_.ranges),
        arena_(view_.slice(header_.arena))
  {
  }

  [[nodiscard]] std::string_view at(uint32_t index) const
  {
    if (index == 0) return {};
    const auto range = ranges_.at(index);
    if (range.offset > arena_.size() || range.length > arena_.size() - range.offset) {
      throw std::runtime_error("invalid Binary v3 replay DRC symbol range");
    }
    return {arena_.data() + range.offset, range.length};
  }

 private:
  detail::ChunkView view_;
  SymbolTableHeader header_;
  Records<SymbolRange> ranges_;
  std::span<const char> arena_;
};

::rust::String rust_string(std::string_view text)
{
  return text.empty() ? ::rust::String{} : ::rust::String{text.data(), text.size()};
}

BinaryV3Reader open_bundle(::rust::Str path)
{
  BinaryV3Reader reader(std::filesystem::path(std::string(path.data(), path.size())));
  if (reader.header().domain_kind != static_cast<uint16_t>(BinaryDomainKind::kBundle)) {
    throw std::runtime_error("Replay DRC requires a self-contained Binary v3 bundle");
  }
  return reader;
}

}  // namespace

int64_t replay_drc_count(::rust::Str path)
{
  auto reader = open_bundle(path);
  if (!reader.find(BinaryV3ChunkType::kPackDrcPod)) return -1;
  const auto chunk = reader.read(BinaryV3ChunkType::kPackDrcPod);
  const detail::ChunkView drc(chunk.bytes);
  const auto header = drc.at<DrcHeader>();
  return Records<DrcViolationPod>(drc, header.violations).size();
}

ReplayDrcData read_replay_drc(::rust::Str path)
{
  auto reader = open_bundle(path);
  ReplayDrcData result{};
  if (!reader.find(BinaryV3ChunkType::kPackDrcPod)) return result;
  const auto drc_chunk = reader.read(BinaryV3ChunkType::kPackDrcPod);
  const detail::ChunkView drc(drc_chunk.bytes);
  const auto header = drc.at<DrcHeader>();
  const Records<DrcViolationPod> violations(drc, header.violations);
  const Records<int32_t> net_indices(drc, header.net_indices);
  const auto symbols_chunk = reader.read(BinaryV3ChunkType::kSymbolTable);
  const Symbols symbols(symbols_chunk);
  BinaryV3Chunk netlist_chunk;
  PodTable net_table{};
  if (reader.find(BinaryV3ChunkType::kDesignNetlistCsrPod)) {
    netlist_chunk = reader.read(BinaryV3ChunkType::kDesignNetlistCsrPod);
    net_table = detail::ChunkView(netlist_chunk.bytes).at<NetlistCsrHeader>().nets;
  } else {
    net_table.stride = sizeof(NetPod);
  }
  const Records<NetPod> nets(detail::ChunkView(netlist_chunk.bytes), net_table);
  result.present = true;
  result.violations.reserve(violations.size());
  for (uint32_t index = 0; index < violations.size(); ++index) {
    const auto violation = violations.at(index);
    if (violation.net_first > net_indices.size()
        || violation.net_count > net_indices.size() - violation.net_first) {
      throw std::runtime_error("invalid Binary v3 replay DRC net range");
    }
    std::string layer(symbols.at(violation.layer_sym));
    std::transform(layer.begin(), layer.end(), layer.begin(), [](unsigned char c) {
      return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : static_cast<char>(c);
    });
    ReplayDrcViolation row{
        .kind = rust_string(symbols.at(violation.type_sym)),
        .layer = ::rust::String(layer),
        .bounds = {violation.bbox.xl, violation.bbox.yl, violation.bbox.xh, violation.bbox.yh},
        .nets = {},
        .required_size = violation.required_size,
    };
    for (uint32_t offset = 0; offset < violation.net_count; ++offset) {
      const auto net_index = net_indices.at(violation.net_first + offset);
      if (net_index < 0 || static_cast<uint32_t>(net_index) >= nets.size()) continue;
      row.nets.push_back(rust_string(symbols.at(nets.at(static_cast<uint32_t>(net_index)).name_sym)));
    }
    result.violations.push_back(std::move(row));
  }
  return result;
}

}  // namespace chip_view_backend
