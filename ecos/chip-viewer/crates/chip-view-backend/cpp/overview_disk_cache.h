#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <sstream>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>

#if defined(__unix__) || defined(__APPLE__)
#include <sys/stat.h>
#endif

namespace chip_view_backend::overview_disk_cache {

inline constexpr std::size_t kMaxBytes = 64 * 1024 * 1024;
// Bump when grid rules, categories, projections, or the record layout change.
inline constexpr std::string_view kVersion = "ECOSOV03";

template <typename T>
void write(std::ostream& out, const T& value)
{
  static_assert(std::is_integral_v<T>);
  out.write(reinterpret_cast<const char*>(&value), sizeof(T));
}

template <typename T>
bool read(std::istream& in, T& value)
{
  static_assert(std::is_integral_v<T>);
  return static_cast<bool>(in.read(reinterpret_cast<char*>(&value), sizeof(T)));
}

inline std::filesystem::path directory()
{
  if (const auto* override_dir = std::getenv("ECOS_CHIP_VIEWER_CACHE_DIR")) return override_dir;
  if (const auto* xdg = std::getenv("XDG_CACHE_HOME"); xdg && std::filesystem::path(xdg).is_absolute()) {
    return std::filesystem::path(xdg) / "ecos-chip-viewer";
  }
  if (const auto* home = std::getenv("HOME"); home && *home) {
#if defined(__APPLE__)
    return std::filesystem::path(home) / "Library" / "Caches" / "ecos-chip-viewer";
#else
    return std::filesystem::path(home) / ".cache" / "ecos-chip-viewer";
#endif
  }
  return {};
}

// Cache identity comes from file metadata. The filename hash selects a slot;
// readers compare the entire source identity in the file before using it.
struct Source
{
  std::filesystem::path destination;
  std::vector<std::filesystem::path> paths;
  std::string identity;

  static Source capture(std::vector<std::filesystem::path> paths)
  {
#if defined(__unix__) || defined(__APPLE__)
    try {
      const auto root = directory();
      if (root.empty() || paths.empty()) return {};
      std::ostringstream path_key;
      std::ostringstream key;
      key << kVersion;
      write(key, uint32_t{0x01020304});
      write(key, static_cast<uint32_t>(paths.size()));
      for (auto& path : paths) {
        path = std::filesystem::absolute(path);
        const auto name = std::filesystem::canonical(path).generic_string();
        if (name.size() > 65536) return {};
        struct stat info {};
        if (::stat(path.c_str(), &info) != 0 || !S_ISREG(info.st_mode)) return {};
        for (auto* stream : {&key, &path_key}) {
          write(*stream, static_cast<uint32_t>(name.size()));
          *stream << name;
        }
        write(key, static_cast<uint64_t>(info.st_dev));
        write(key, static_cast<uint64_t>(info.st_ino));
        write(key, static_cast<uint64_t>(info.st_size));
#if defined(__APPLE__)
        const auto modified = info.st_mtimespec;
        const auto changed = info.st_ctimespec;
#else
        const auto modified = info.st_mtim;
        const auto changed = info.st_ctim;
#endif
        for (const auto time : {modified, changed}) {
          write(key, static_cast<int64_t>(time.tv_sec));
          write(key, static_cast<int64_t>(time.tv_nsec));
        }
      }
      auto identity = std::move(key).str();
      if (identity.size() > 1024 * 1024) return {};
      const auto slot = std::hash<std::string>{}(path_key.str());
      return {root / (std::to_string(slot) + ".overview"), std::move(paths), std::move(identity)};
    } catch (const std::exception&) {
      return {};
    }
#else
    (void)paths;
    return {};
#endif
  }

  [[nodiscard]] bool current() const
  {
    return !identity.empty() && identity == capture(paths).identity;
  }

  [[nodiscard]] std::ifstream open() const
  {
    std::error_code error;
    if (std::filesystem::file_size(destination, error) > kMaxBytes || error) return {};
    std::ifstream input(destination, std::ios::binary);
    std::string stored(identity.size(), '\0');
    if (!input.read(stored.data(), stored.size()) || stored != identity) return {};
    return input;
  }

  void publish(const std::string& bytes) const
  {
    if (identity.size() + bytes.size() > kMaxBytes || !current()) return;
    std::filesystem::create_directories(destination.parent_path());
    static std::atomic_uint64_t sequence{0};
    const auto now = std::chrono::steady_clock::now().time_since_epoch().count();
    auto staging = destination;
    staging += ".pending-" + std::to_string(now) + '-' + std::to_string(sequence++);
    if (!std::filesystem::create_directory(staging)) return;
    struct Cleanup
    {
      const std::filesystem::path& path;
      ~Cleanup()
      {
        std::error_code ignored;
        std::filesystem::remove_all(path, ignored);
      }
    } cleanup{staging};
    const auto pending = staging / "overview";
    std::ofstream output(pending, std::ios::binary);
    output.write(identity.data(), identity.size());
    output.write(bytes.data(), bytes.size());
    output.close();
    if (!output || !current()) return;
    std::filesystem::rename(pending, destination);
  }
};

}  // namespace chip_view_backend::overview_disk_cache
