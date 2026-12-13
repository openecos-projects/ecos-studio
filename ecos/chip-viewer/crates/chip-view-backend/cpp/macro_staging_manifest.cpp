#include "macro_staging_manifest.h"

#include "chip-view-backend/src/bridge.rs.h"

#include <cstdint>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

#include "json.hpp"

namespace chip_view_backend {
namespace {

using Json = nlohmann::json;
namespace fs = std::filesystem;

constexpr uint64_t kMaxManifestBytes = 64ULL * 1024 * 1024;

void require(bool valid, const char* message)
{
  if (!valid) throw std::runtime_error(message);
}

std::string string_or_default(const Json& object, const char* key, std::string fallback = {})
{
  const auto value = object.find(key);
  if (value == object.end()) return fallback;
  require(value->is_string(), "Macro staging field must be a string");
  return value->get<std::string>();
}

int64_t integer_or_default(const Json& object, const char* key, int64_t fallback = 0)
{
  const auto value = object.find(key);
  if (value == object.end()) return fallback;
  require(value->is_number_integer(), "Macro staging field must be an integer");
  if (value->is_number_unsigned()) {
    const auto number = value->get<uint64_t>();
    require(number <= static_cast<uint64_t>(std::numeric_limits<int64_t>::max()),
            "Macro staging integer exceeds signed 64-bit range");
    return static_cast<int64_t>(number);
  }
  return value->get<int64_t>();
}

bool bool_or_default(const Json& object, const char* key, bool fallback = false)
{
  const auto value = object.find(key);
  if (value == object.end()) return fallback;
  require(value->is_boolean(), "Macro staging field must be a boolean");
  return value->get<bool>();
}

double number_or_default(const Json& object, const char* key)
{
  const auto value = object.find(key);
  require(value != object.end() && value->is_number(), "Macro staging coordinate must be numeric");
  const auto number = value->get<double>();
  require(std::isfinite(number), "Macro staging coordinate must be finite");
  return number;
}

int32_t coordinate(const Json& object, const char* key)
{
  const auto value = integer_or_default(object, key, std::numeric_limits<int64_t>::min());
  require(value >= std::numeric_limits<int32_t>::min() && value <= std::numeric_limits<int32_t>::max(),
          "Macro staging coordinate exceeds signed 32-bit range");
  return static_cast<int32_t>(value);
}

MacroStagingManifest read_document(const fs::path& path)
{
  require(fs::is_regular_file(path), "Macro staging manifest must be a regular file");
  const auto size = fs::file_size(path);
  require(size <= kMaxManifestBytes && size <= static_cast<uint64_t>(std::numeric_limits<std::streamsize>::max()),
          "Macro staging manifest exceeds the 64 MiB size limit");

  std::vector<char> bytes(static_cast<std::size_t>(size));
  std::ifstream stream(path, std::ios::binary);
  require(stream.is_open(), "Cannot open macro staging manifest");
  stream.read(bytes.data(), static_cast<std::streamsize>(bytes.size()));
  require(stream.good() || (stream.eof() && stream.gcount() == static_cast<std::streamsize>(bytes.size())),
          "Truncated macro staging manifest");

  const auto document = Json::parse(bytes.begin(), bytes.end());
  require(document.is_object(), "Macro staging manifest must be a JSON object");
  const auto schema = integer_or_default(document, "schema");
  require(schema == 1, "Unsupported macro staging manifest schema");

  MacroStagingManifest result{};
  result.schema = 1;

  const auto dbu = document.find("dbuPerMicron");
  if (dbu != document.end() && !dbu->is_null()) {
    require(dbu->is_number_unsigned() || (dbu->is_number_integer() && dbu->get<int64_t>() >= 0),
            "Macro staging DBU scale must be a non-negative integer");
    const auto value = dbu->get<uint64_t>();
    require(value <= std::numeric_limits<uint32_t>::max(), "Macro staging DBU scale exceeds 32-bit range");
    result.has_dbu_per_micron = true;
    result.dbu_per_micron = static_cast<uint32_t>(value);
  }

  const auto die = document.find("dieArea");
  if (die != document.end() && !die->is_null()) {
    require(die->is_object(), "Macro staging dieArea must be an object");
    result.has_die_area = true;
    result.die_area = {coordinate(*die, "lx"), coordinate(*die, "ly"), coordinate(*die, "hx"),
                       coordinate(*die, "hy")};
  }

  const auto macros = document.find("macros");
  if (macros != document.end()) {
    require(macros->is_array(), "Macro staging macros must be an array");
    result.macros.reserve(macros->size());
    for (const auto& entry : *macros) {
      require(entry.is_object(), "Macro staging entry must be an object");
      const auto name = entry.find("name");
      require(name != entry.end() && name->is_string(), "Macro staging entry requires a name");
      MacroStagingEntry parsed{};
      parsed.name = name->get<std::string>();
      parsed.master = string_or_default(entry, "master");
      parsed.width_dbu = integer_or_default(entry, "widthDbu");
      parsed.height_dbu = integer_or_default(entry, "heightDbu");
      parsed.placed = bool_or_default(entry, "placed");

      const auto orientation = entry.find("orient");
      if (orientation != entry.end() && !orientation->is_null()) {
        require(orientation->is_string(), "Macro staging orientation must be a string");
        parsed.has_orient = true;
        parsed.orient = orientation->get<std::string>();
      }

      const auto saved = entry.find("savedPlacement");
      if (saved != entry.end() && !saved->is_null()) {
        require(saved->is_object(), "Saved macro placement must be an object");
        parsed.has_saved_placement = true;
        parsed.saved_x_dbu = coordinate(*saved, "xDbu");
        parsed.saved_y_dbu = coordinate(*saved, "yDbu");
      }
      result.macros.push_back(std::move(parsed));
    }
  }

  const auto saved_microns = document.find("savedMacrosMicrons");
  if (saved_microns != document.end()) {
    require(saved_microns->is_array(), "savedMacrosMicrons must be an array");
    result.saved_macros_microns.reserve(saved_microns->size());
    for (const auto& entry : *saved_microns) {
      require(entry.is_object(), "Saved macro origin must be an object");
      const auto instance = entry.find("instance");
      const auto orientation = entry.find("orientation");
      require(instance != entry.end() && instance->is_string(), "Saved macro origin requires an instance");
      require(orientation != entry.end() && orientation->is_string(), "Saved macro origin requires an orientation");
      SavedMacroMicronEntry parsed{};
      parsed.instance = instance->get<std::string>();
      parsed.orientation = orientation->get<std::string>();
      parsed.x = number_or_default(entry, "x");
      parsed.y = number_or_default(entry, "y");
      result.saved_macros_microns.push_back(std::move(parsed));
    }
  }

  const auto stdcell = document.find("stdcellStaging");
  if (stdcell != document.end() && !stdcell->is_null()) {
    require(stdcell->is_object(), "stdcellStaging must be an object");
    const auto count = stdcell->find("count");
    require(count == stdcell->end() || count->is_number_unsigned(),
            "Standard-cell staging count must be a non-negative integer");
    result.has_stdcell_staging = true;
    if (count != stdcell->end()) result.stdcell_count = count->get<uint64_t>();
    result.stdcell_area_dbu = integer_or_default(*stdcell, "areaDbu");
  }
  return result;
}

}  // namespace

MacroStagingManifest read_macro_staging_manifest(rust::Slice<const uint8_t> path)
{
  require(!path.empty(), "Macro staging manifest path is empty");
  return read_document(fs::path{std::string(reinterpret_cast<const char*>(path.data()), path.size())});
}

}  // namespace chip_view_backend
