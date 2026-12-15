#include "bus_catalog.h"

#include <algorithm>
#include <charconv>
#include <cstdint>
#include <fstream>
#include <iterator>
#include <limits>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string_view>

#include "json.hpp"

namespace chip_view_backend::bus_detail {
namespace {
using Json = nlohmann::json;
constexpr uint64_t kMaxFileBytes = 256ULL * 1024 * 1024;
constexpr uint64_t kMaxMetadataBytes = 1024 * 1024;
constexpr uint64_t kMaxRecordBytes = 64 * 1024 * 1024;

void require(bool condition, const char* reason)
{
  if (!condition) throw std::runtime_error(reason);
}

std::string trim(std::string_view value)
{
  const auto begin = value.find_first_not_of(" \t\r\n");
  return begin == value.npos ? "" : std::string(value.substr(begin, value.find_last_not_of(" \t\r\n") - begin + 1));
}

std::vector<std::string> split(std::string_view value, char delimiter)
{
  std::vector<std::string> result;
  for (std::size_t first = 0;;) {
    const auto last = value.find(delimiter, first);
    result.push_back(trim(value.substr(first, last == value.npos ? last : last - first)));
    if (last == value.npos) return result;
    first = last + 1;
  }
}

int32_t integer(std::string_view value)
{
  int32_t result{};
  const auto [end, error] = std::from_chars(value.data(), value.data() + value.size(), result);
  require(error == std::errc{} && end == value.data() + value.size(), "Invalid Bus metadata integer");
  return result;
}

void count(std::string_view value)
{
  uint32_t result{};
  const auto [end, error] = std::from_chars(value.data(), value.data() + value.size(), result);
  require(error == std::errc{} && end == value.data() + value.size(), "Invalid Bus metadata count");
}

int32_t bound(const Json& row, const char* key)
{
  const auto& value = row.at(key);
  require(value.is_number_integer(), "Bus bound must be an integer");
  if (value.is_number_unsigned()) {
    const auto number = value.get<uint64_t>();
    require(number <= static_cast<uint64_t>(INT32_MAX), "Bus bound exceeds signed 32 bits");
    return static_cast<int32_t>(number);
  }
  const auto number = value.get<int64_t>();
  require(number >= INT32_MIN && number <= INT32_MAX, "Bus bound exceeds signed 32 bits");
  return static_cast<int32_t>(number);
}

template <typename T>
T little_endian(const std::vector<uint8_t>& bytes, uint64_t offset)
{
  require(offset <= bytes.size() && sizeof(T) <= bytes.size() - offset, "Truncated Bus display integer");
  T value{};
  for (std::size_t i = 0; i < sizeof(T); ++i) value |= T{bytes[offset + i]} << (8 * i);
  return value;
}

BusEntry from_json(const Json& row)
{
  require(row.is_object(), "Bus metadata record must be an object");
  return {
      .name = row.at("name").get<std::string>(),
      .left = bound(row, "left"),
      .right = bound(row, "right"),
      .net_names = row.value("net_names", std::vector<std::string>{}),
      .pin_names = row.value("pin_names", std::vector<std::string>{}),
  };
}

std::vector<BusEntry> from_display(const std::vector<uint8_t>& bytes)
{
  require(bytes.size() >= 40 && std::equal(bytes.begin(), bytes.begin() + 8, "ECOSDSP1")
              && little_endian<uint32_t>(bytes, 8) == 1 && little_endian<uint32_t>(bytes, 12) == 2
              && little_endian<uint32_t>(bytes, 20) == 0,
          "Unsupported Bus display header");
  const auto metadata_size = little_endian<uint32_t>(bytes, 16);
  const auto count = little_endian<uint64_t>(bytes, 24);
  const auto index = little_endian<uint64_t>(bytes, 32);
  const auto data = 40ULL + metadata_size;
  require(metadata_size <= kMaxMetadataBytes && data <= bytes.size() && index >= data && index <= bytes.size()
              && count < UINT64_MAX / 8 && (count + 1) * 8 == bytes.size() - index,
          "Invalid Bus display index");
  const auto metadata = Json::parse(reinterpret_cast<const char*>(bytes.data() + 40),
                                    reinterpret_cast<const char*>(bytes.data() + data));
  require(metadata.is_object() && metadata.value("kind", "") == "bus"
              && !metadata.value("key", "").empty() && !metadata.value("label", "").empty()
              && little_endian<uint64_t>(bytes, index) == 0
              && little_endian<uint64_t>(bytes, index + count * 8) == index - data,
          "Invalid Bus display metadata");
  std::vector<BusEntry> result;
  result.reserve(static_cast<std::size_t>(count));
  for (uint64_t i = 0; i < count; ++i) {
    const auto first = little_endian<uint64_t>(bytes, index + i * 8);
    const auto last = little_endian<uint64_t>(bytes, index + (i + 1) * 8);
    require(first < last && last <= index - data && last - first <= kMaxRecordBytes, "Invalid Bus display record range");
    result.push_back(from_json(Json::from_msgpack(reinterpret_cast<const char*>(bytes.data() + data + first),
                                                  reinterpret_cast<const char*>(bytes.data() + data + last))));
  }
  return result;
}

}  // namespace

std::vector<BusEntry> read_bus_metadata(const std::filesystem::path& path)
{
  require(std::filesystem::is_regular_file(path), "Bus metadata must be a regular file");
  const auto size = std::filesystem::file_size(path);
  require(size <= kMaxFileBytes && size <= static_cast<uint64_t>(std::numeric_limits<std::streamsize>::max()),
          "Bus metadata exceeds size limit");
  std::vector<uint8_t> bytes(static_cast<std::size_t>(size));
  std::ifstream input(path, std::ios::binary);
  input.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(size));
  require(input.is_open() && input.gcount() == static_cast<std::streamsize>(size), "Cannot read complete Bus metadata");
  std::vector<BusEntry> result;
  if (path.extension() == ".gdisplay") {
    result = from_display(bytes);
  } else if (path.extension() == ".json") {
    const auto document = Json::parse(reinterpret_cast<const char*>(bytes.data()),
                                      reinterpret_cast<const char*>(bytes.data() + bytes.size()));
    const auto& rows = document.is_array() ? document : document.at("buses");
    require(rows.is_array(), "Bus metadata must contain an array");
    for (const auto& row : rows) result.push_back(from_json(row));
  } else {
    std::istringstream stream(std::string(bytes.begin(), bytes.end()));
    for (std::string line; std::getline(stream, line);) {
      const auto content = trim(line);
      if (content.empty() || content.starts_with('#')) continue;
      const auto fields = split(line, '\t');
      if (fields.front() == "name") continue;
      require(fields.size() >= 6, "Invalid Bus metadata row");
      count(fields[4]);
      count(fields[5]);
      BusEntry entry{.name = fields[0], .left = integer(fields[2]), .right = integer(fields[3]), .net_names = {}, .pin_names = {}};
      const auto append = [&](std::size_t index, auto& names) {
        if (fields.size() <= index) return;
        for (auto& name : split(fields[index], ',')) if (!name.empty()) names.push_back(std::move(name));
      };
      append(6, entry.net_names);
      append(7, entry.pin_names);
      result.push_back(std::move(entry));
    }
  }
  std::set<std::string> names;
  for (auto& entry : result) {
    entry.name = trim(entry.name);
    require(!entry.name.empty() && names.insert(entry.name).second, "Empty or duplicate Bus metadata name");
  }
  return result;
}

void write_bus_metadata(const std::filesystem::path& path, const std::vector<BusEntry>& entries)
{
  std::ofstream output(path, std::ios::binary);
  output << '[';
  for (std::size_t index = 0; index < entries.size(); ++index) {
    const auto& entry = entries[index];
    if (index != 0) output << ',';
    output << Json{{"name", entry.name}, {"left", entry.left}, {"right", entry.right},
                   {"net_names", entry.net_names}, {"pin_names", entry.pin_names}};
    require(output && static_cast<uint64_t>(output.tellp()) < kMaxFileBytes, "Cannot write Bus metadata or size limit exceeded");
  }
  output << "]\n";
  require(output && static_cast<uint64_t>(output.tellp()) <= kMaxFileBytes, "Cannot write Bus metadata or size limit exceeded");
  output.close();
  require(static_cast<bool>(output), "Cannot finish writing Bus metadata");
}

std::filesystem::path saved_bus_metadata_path(std::filesystem::path design)
{
  return design += ".viewer-buses.json";
}

}  // namespace chip_view_backend::bus_detail
