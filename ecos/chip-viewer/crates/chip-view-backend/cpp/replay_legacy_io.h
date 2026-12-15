#pragma once

#include <algorithm>
#include <bit>
#include <charconv>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <limits>
#include <map>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "json.hpp"
#include "replay_legacy_schema.h"
#include "rust/cxx.h"

namespace chip_view_backend::legacy_replay_io {
using Json = nlohmann::json;

inline const char* as_chars(const uint8_t* ptr) noexcept
{
  return reinterpret_cast<const char*>(ptr);
}
using namespace legacy_replay;
namespace fs = std::filesystem;
static_assert(std::endian::native == std::endian::little, "Legacy ecgeom records require little endian");

inline void require(bool valid, std::string_view reason)
{
  if (!valid) throw std::runtime_error(std::string(reason));
}

inline std::string trim(std::string_view text)
{
  const auto begin = text.find_first_not_of(" \t\r\n");
  return begin == text.npos ? "" : std::string(text.substr(begin, text.find_last_not_of(" \t\r\n") - begin + 1));
}

inline std::vector<std::string> fields(std::string_view text, char separator)
{
  std::vector<std::string> result;
  for (std::size_t start = 0;;) {
    const auto end = text.find(separator, start);
    result.push_back(trim(text.substr(start, end == text.npos ? end : end - start)));
    if (end == text.npos) return result;
    start = end + 1;
  }
}

inline uint64_t number(std::string_view value)
{
  uint64_t result{};
  const auto [end, error] = std::from_chars(value.data(), value.data() + value.size(), result);
  require(error == std::errc{} && end == value.data() + value.size(), "Invalid legacy geometry number");
  return result;
}

inline std::vector<uint8_t> read_file(const fs::path& path, uint64_t limit = UINT64_MAX)
{
  require(fs::is_regular_file(path), "Legacy geometry input must be a regular file");
  const auto size = fs::file_size(path);
  require(size <= limit && size <= static_cast<uint64_t>(std::numeric_limits<std::streamsize>::max()),
          "Legacy geometry file exceeds its size limit");
  std::vector<uint8_t> bytes(size);
  std::ifstream stream(path, std::ios::binary);
  require(stream.is_open(), "Cannot open legacy geometry file");
  stream.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
  require(stream.good() || (stream.eof() && stream.gcount() == static_cast<std::streamsize>(bytes.size())),
          "Truncated legacy geometry file");
  return bytes;
}

template <typename T>
T pod(const std::vector<uint8_t>& bytes, uint64_t offset)
{
  require(offset <= bytes.size() && sizeof(T) <= bytes.size() - offset, "Legacy geometry record is out of range");
  T result;
  std::memcpy(&result, bytes.data() + offset, sizeof(T));
  return result;
}

struct Table
{
  std::vector<uint8_t> bytes;
  Header header;

  Table(const fs::path& path, uint16_t kind, uint32_t size) : bytes(read_file(path)), header(pod<Header>(bytes, 0))
  {
    require(header.magic == 0x454347454f4d3031ULL && header.schema_version == 1
                && header.header_size == sizeof(Header) && header.file_kind == kind && header.record_size == size,
            "Unsupported legacy geometry record header");
    require(header.record_count <= UINT64_MAX / size && header.record_count * size == header.payload_size
                && header.payload_size == bytes.size() - sizeof(Header),
            "Legacy geometry record count/size mismatch");
  }

  template <typename T>
  T at(uint64_t index) const
  {
    require(sizeof(T) == header.record_size && index < header.record_count, "Legacy geometry index is out of range");
    return pod<T>(bytes, sizeof(Header) + index * sizeof(T));
  }
};

inline constexpr std::size_t kDisplayHeaderBytes = 40;
inline constexpr std::size_t kDisplayCellBytes = 32;
inline constexpr uint32_t kDisplayCells = 1;
inline constexpr uint32_t kDisplayRecords = 2;

struct DisplayHeader
{
  Json metadata;
  std::size_t data;
  std::size_t index;
  uint64_t count;
  uint32_t encoding;
};

template <typename T>
T display_field(rust::Slice<const uint8_t> bytes, std::size_t offset)
{
  require(offset <= bytes.size() && sizeof(T) <= bytes.size() - offset, "Display field is out of range");
  T value;
  std::memcpy(&value, bytes.data() + offset, sizeof(value));
  return value;
}

inline DisplayHeader display_header(rust::Slice<const uint8_t> bytes)
{
  require(bytes.size() >= kDisplayHeaderBytes && std::memcmp(bytes.data(), "ECOSDSP1", 8) == 0
              && display_field<uint32_t>(bytes, 8) == 1,
          "Unsupported display header");
  const auto encoding = display_field<uint32_t>(bytes, 12);
  const auto metadata_size = display_field<uint32_t>(bytes, 16);
  const auto record_size = display_field<uint32_t>(bytes, 20);
  const auto count = display_field<uint64_t>(bytes, 24);
  const auto index = display_field<uint64_t>(bytes, 32);
  const auto data = kDisplayHeaderBytes + metadata_size;
  require(metadata_size <= 1024 * 1024 && data <= bytes.size(), "Invalid display metadata size");
  if (encoding == kDisplayCells) {
    require(record_size == kDisplayCellBytes && index == 0 &&
                (bytes.size() - data) % kDisplayCellBytes == 0 && (bytes.size() - data) / kDisplayCellBytes == count,
            "Display cell count/size mismatch");
  } else {
    require(encoding == kDisplayRecords && record_size == 0 && index >= data && index <= bytes.size()
                && count < UINT64_MAX / 8 && (count + 1) * 8 == bytes.size() - index,
            "Invalid display index");
    require(display_field<uint64_t>(bytes, index) == 0
                && display_field<uint64_t>(bytes, bytes.size() - 8) == index - data,
            "Invalid display record offsets");
  }
  auto metadata = Json::parse(as_chars(bytes.data() + kDisplayHeaderBytes), as_chars(bytes.data() + data));
  require(metadata.is_object(), "Display metadata must be an object");
  const auto non_empty = [&](const char* field) {
    const auto item = metadata.find(field);
    return item != metadata.end() && item->is_string() && !item->get_ref<const std::string&>().empty();
  };
  require(non_empty("key"), "Missing geometry dataset key");
  require(non_empty("kind"), "Missing display kind");
  require(non_empty("label"), "Missing display label");
  return {std::move(metadata), data, static_cast<std::size_t>(index), count, encoding};
}

template <typename Visit>
Json decode_display_rows(rust::Slice<const uint8_t> bytes, std::string_view kind, Visit visit,
                         uint64_t max_records = UINT64_MAX, uint64_t selected = UINT64_MAX)
{
  auto [metadata, data, index, count, encoding] = display_header(bytes);
  require(encoding == kDisplayRecords && metadata.at("kind") == kind, "Wrong display record kind");
  require(count <= max_records, "Display exceeds its record count limit");
  for (uint64_t i = 0; i < std::min(count, selected); ++i) {
    const auto begin = display_field<uint64_t>(bytes, index + i * 8);
    const auto end = display_field<uint64_t>(bytes, index + (i + 1) * 8);
    require(begin < end && end <= index - data && end - begin <= 64 * 1024 * 1024,
            "Invalid display record");
    visit(Json::from_msgpack(as_chars(bytes.data() + data + begin), as_chars(bytes.data() + data + end)));
  }
  return metadata;
}

template <typename Visit>
Json read_display_rows(const fs::path& file, std::string_view kind, Visit visit,
                       uint64_t max_records = UINT64_MAX)
{
  const auto bytes = read_file(file);
  return decode_display_rows(rust::Slice<const uint8_t>(bytes.data(), bytes.size()), kind, visit, max_records);
}

class Snapshot
{
 public:
  explicit Snapshot(const fs::path& path) : root_(fs::canonical(path).parent_path())
  {
    const auto bytes = read_file(path, 64 * 1024 * 1024);
    std::istringstream stream(std::string(bytes.begin(), bytes.end()));
    for (std::string line; std::getline(stream, line);) {
      if (const auto at = line.find('='); at != line.npos) {
        require(values_.emplace(trim(line.substr(0, at)), trim(line.substr(at + 1))).second,
                "Duplicate legacy geometry manifest key");
      }
    }
    require(number(value("schema_version")) == 1, "Unsupported legacy geometry schema");
  }

  const std::string& value(const std::string& key) const
  {
    const auto found = values_.find(key);
    require(found != values_.end(), "Missing legacy geometry manifest key: " + key);
    return found->second;
  }

  std::optional<std::string> optional_value(const std::string& key) const
  {
    const auto found = values_.find(key);
    if (found == values_.end()) return {};
    return found->second;
  }

  std::optional<fs::path> path(const std::string& key) const
  {
    const auto found = values_.find(key);
    if (found == values_.end()) return {};
    const fs::path relative(found->second);
    require(!relative.empty() && !relative.is_absolute(), "Unsafe legacy geometry side-file path");
    for (const auto& part : relative) require(part != "." && part != "..", "Unsafe legacy geometry side-file path");
    const auto resolved = fs::canonical(root_ / relative);
    auto root = root_.begin();
    auto item = resolved.begin();
    for (; root != root_.end() && item != resolved.end() && *root == *item; ++root, ++item) {}
    require(root == root_.end(), "Legacy geometry side file escapes its root");
    return resolved;
  }

  Table table(const std::string& key, uint16_t kind, uint32_t size) const
  {
    return Table(path(key).value_or(fs::path{}), kind, size);
  }

  template <typename Visit>
  void text_rows(const std::string& key, Visit visit) const
  {
    const auto file = path(key);
    if (!file) return;
    const auto bytes = read_file(*file);
    std::istringstream stream(std::string(bytes.begin(), bytes.end()));
    for (std::string line; std::getline(stream, line);) {
      const auto content = trim(line);
      if (!content.empty() && content[0] != '#') visit(fields(line, '\t'));
    }
  }

  template <typename Visit>
  void display_rows(const std::string& key, const std::string& kind, Visit visit) const
  {
    const auto file = path(key);
    if (!file) return;
    read_display_rows(*file, kind, visit);
  }

  template <typename Visit>
  void connectivity(Visit visit) const
  {
    const auto file = path("connectivity");
    if (!file) return;
    if (file->extension() == ".gdisplay") {
      display_rows("connectivity", "connectivity", [&](const auto& row) {
        visit(row.at("net_name").template get<std::string>(), row.at("instance_name").template get<std::string>(),
              row.at("pin_name").template get<std::string>());
      });
    } else {
      text_rows("connectivity", [&](const auto& row) {
        if (row[0] == "net") return;
        require(row.size() >= 6, "Invalid legacy connectivity metadata");
        visit(row[0], row[3], row[4]);
      });
    }
  }

  template <typename Visit>
  void net_names(Visit visit) const
  {
    const auto file = path("nets");
    if (!file) return;
    if (file->extension() == ".gdisplay") {
      display_rows("nets", "net", [&](const auto& row) { visit(row.at("name").template get<std::string>()); });
    } else {
      text_rows("nets", [&](const auto& row) {
        if (row[0] == "name") return;
        require(row.size() >= 2, "Invalid legacy Net metadata");
        visit(row[0]);
      });
    }
  }

 private:
  fs::path root_;
  std::map<std::string, std::string> values_;
};

struct Tables
{
  explicit Tables(const Snapshot& snapshot)
      : shapes(snapshot.table("shapes", 2, sizeof(Shape))), owners(snapshot.table("owners", 4, sizeof(Owner))),
        payload(snapshot.table("payload", 3, 1)), names(snapshot.table("names", 5, 1)),
        name_index(snapshot.table("name_index", 6, sizeof(Name)))
  {
    const auto meta = snapshot.table("meta", 1, sizeof(Meta));
    const auto sidmap = snapshot.table("sidmap", 10, 48);
    const auto view = snapshot.table("view", 9, 36);
    if (const auto delta = snapshot.path("delta")) (void) Table(*delta, 11, 72);
    require(meta.header.record_count == 1, "Legacy geometry requires one metadata record");
    const auto counts = meta.at<Meta>(0);
    require(number(snapshot.value("shape_count")) == shapes.header.record_count
                && number(snapshot.value("owner_count")) == owners.header.record_count
                && number(snapshot.value("payload_size")) == payload.header.record_count
                && counts.shapes == shapes.header.record_count && counts.owners == owners.header.record_count
                && counts.payload == payload.header.record_count && counts.names == name_index.header.record_count
                && counts.name_bytes == names.header.record_count && sidmap.header.record_count == shapes.header.record_count
                && (shapes.header.record_count == 0 || view.header.record_count != 0),
            "Legacy geometry manifest/metadata counts do not match files");

    for (uint64_t i = 0; i < name_index.header.record_count; ++i) {
      const auto name = name_index.at<Name>(i);
      const auto valid = name.offset <= names.header.payload_size && name.size <= names.header.payload_size - name.offset;
      std::string text;
      if (valid) text.assign(reinterpret_cast<const char*>(names.bytes.data() + sizeof(Header) + name.offset), name.size);
      local_names.push_back(text);
      if (valid) {
        owner_names[{name.type, name.id}] = text;
        owner_aliases[{name.type, name.id}].push_back(text);
      }
    }
  }
  Table shapes, owners, payload, names, name_index;
  std::vector<std::string> local_names;
  std::map<std::pair<uint8_t, uint64_t>, std::string> owner_names;
  std::map<std::pair<uint8_t, uint64_t>, std::vector<std::string>> owner_aliases;
};

}  // namespace chip_view_backend::legacy_replay_io
