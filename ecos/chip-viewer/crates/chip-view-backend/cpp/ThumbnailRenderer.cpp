// SPDX-License-Identifier: MulanPSL-2.0
#include "ThumbnailRenderer.h"

#include <zlib.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string_view>

namespace chip_view_backend {
namespace {

using Bounds = ThumbnailRenderer::Bounds;
using Color = ThumbnailRenderer::Color;
using Bytes = std::vector<uint8_t>;

static_assert(sizeof(Color) == 4);

Color blend(Color source, Color destination)
{
  if (destination.alpha == 255) {
    const auto channel = [&](uint8_t front, uint8_t back) {
      return static_cast<uint8_t>((front * source.alpha + back * (255u - source.alpha) + 127u) / 255u);
    };
    return {channel(source.red, destination.red), channel(source.green, destination.green), channel(source.blue, destination.blue), 255};
  }
  const unsigned int source_weight = source.alpha * 255u;
  const unsigned int destination_weight = destination.alpha * (255u - source.alpha);
  const unsigned int alpha = source_weight + destination_weight;
  const auto channel = [&](uint8_t front, uint8_t back) {
    return static_cast<uint8_t>((front * source_weight + back * destination_weight + alpha / 2) / alpha);
  };
  return {channel(source.red, destination.red), channel(source.green, destination.green), channel(source.blue, destination.blue),
          static_cast<uint8_t>((alpha + 127) / 255)};
}

void drawLayout(std::span<Color> pixels, Bounds die, std::optional<Bounds> core, std::span<const ThumbnailRenderer::Rectangle> layers,
                const ThumbnailRenderer::Options& options)
{
  const double die_width = static_cast<double>(die.right) - die.left;
  const double die_height = static_cast<double>(die.top) - die.bottom;
  if (die_width <= 0 || die_height <= 0) {
    return;
  }

  const double scale = std::min(options.width / die_width, options.height / die_height);
  const double offset_x = (options.width - die_width * scale) / 2;
  const double offset_y = (options.height - die_height * scale) / 2;

  const auto draw = [&](Bounds bounds, Color color) {
    bounds.left = std::max(bounds.left, die.left);
    bounds.right = std::min(bounds.right, die.right);
    bounds.bottom = std::max(bounds.bottom, die.bottom);
    bounds.top = std::min(bounds.top, die.top);
    if (bounds.left >= bounds.right || bounds.bottom >= bounds.top || color.alpha == 0) {
      return;
    }
    const auto edge
        = [&](double value, uint32_t extent) { return static_cast<uint32_t>(std::clamp(value, 0.0, static_cast<double>(extent))); };
    const auto x0 = edge(std::floor(offset_x + (static_cast<double>(bounds.left) - die.left) * scale), options.width);
    const auto x1 = edge(std::ceil(offset_x + (static_cast<double>(bounds.right) - die.left) * scale), options.width);
    const auto y0 = edge(std::floor(offset_y + (static_cast<double>(die.top) - bounds.top) * scale), options.height);
    const auto y1 = edge(std::ceil(offset_y + (static_cast<double>(die.top) - bounds.bottom) * scale), options.height);
    for (auto y = y0; y < y1; ++y) {
      auto row = pixels.subspan(static_cast<size_t>(y) * options.width + x0, x1 - x0);
      if (color.alpha == 255) {
        std::fill(row.begin(), row.end(), color);
      } else {
        for (auto& pixel : row) {
          pixel = blend(color, pixel);
        }
      }
    }
  };

  draw(die, options.die);
  if (core) {
    draw(*core, options.core);
  }
  for (const auto& layer : layers) {
    draw(layer.bounds, layer.color);
  }
}

void appendUint32(Bytes& bytes, uint32_t value)
{
  for (int shift = 24; shift >= 0; shift -= 8) {
    bytes.push_back(static_cast<uint8_t>(value >> shift));
  }
}

void appendChunk(Bytes& png, std::string_view type, std::span<const uint8_t> payload = {})
{
  appendUint32(png, payload.size());
  const auto crc_offset = png.size();
  png.insert(png.end(), type.begin(), type.end());
  if (!payload.empty()) {
    png.insert(png.end(), payload.begin(), payload.end());
  }
  appendUint32(png, crc32_z(0, png.data() + crc_offset, png.size() - crc_offset));
}

Bytes encodePng(std::span<const Color> pixels, uint32_t width, uint32_t height)
{
  const size_t row_size = static_cast<size_t>(width) * sizeof(Color);
  const size_t stride = row_size + 1;
  const size_t scanline_size = stride * height;
  auto scanlines = std::make_unique_for_overwrite<uint8_t[]>(scanline_size);
  const auto* rgba = reinterpret_cast<const unsigned char*>(pixels.data());
  for (uint32_t y = 0; y < height; ++y) {
    const auto* row = rgba + y * row_size;
    auto* scanline = scanlines.get() + y * stride;
    // PNG Sub filter: store the bytewise differences from the preceding
    // pixel. Flat horizontal runs turn into consecutive zero bytes.
    scanline[0] = 1;
    std::memcpy(scanline + 1, row, sizeof(Color));
    for (size_t x = sizeof(Color); x < row_size; ++x) {
      scanline[x + 1] = static_cast<uint8_t>(row[x] - row[x - sizeof(Color)]);
    }
  }

  // Flat colors produce long runs in thumbnail scanlines. Z_RLE avoids the
  // longer match searches of the general-purpose strategy.
  z_stream stream{};
  if (deflateInit2(&stream, Z_BEST_SPEED, Z_DEFLATED, MAX_WBITS, 8, Z_RLE) != Z_OK) {
    throw std::runtime_error("Could not initialize thumbnail PNG compression");
  }
  struct DeflateGuard
  {
    z_stream& stream;
    ~DeflateGuard() { deflateEnd(&stream); }
  } guard{stream};

  const auto compressed_bound = deflateBound(&stream, scanline_size);
  auto compressed = std::make_unique_for_overwrite<uint8_t[]>(compressed_bound);
  stream.next_in = scanlines.get();
  stream.avail_in = scanline_size;
  stream.next_out = compressed.get();
  stream.avail_out = compressed_bound;
  if (deflate(&stream, Z_FINISH) != Z_STREAM_END) {
    throw std::runtime_error("Could not compress thumbnail PNG");
  }
  const std::span<const uint8_t> idat(compressed.get(), stream.total_out);

  Bytes png{137, 80, 78, 71, 13, 10, 26, 10};
  Bytes header;
  header.reserve(13);
  appendUint32(header, width);
  appendUint32(header, height);
  const std::array<uint8_t, 5> format{8, 6, 0, 0, 0};  // 8-bit RGBA, non-interlaced.
  header.insert(header.end(), format.begin(), format.end());
  appendChunk(png, "IHDR", header);
  constexpr size_t kIdatSize = 1u << 30;
  for (size_t pos = 0; pos < idat.size(); pos += kIdatSize) {
    appendChunk(png, "IDAT", idat.subspan(pos, std::min(kIdatSize, idat.size() - pos)));
  }
  appendChunk(png, "IEND");
  return png;
}

}  // namespace

std::vector<uint8_t> ThumbnailRenderer::render(Bounds die, std::optional<Bounds> core, std::span<const Rectangle> layers,
                                               const Options& options)
{
  constexpr uint64_t kMaxScanlineBytes = 0x7fffffff;
  const uint64_t stride = 1 + static_cast<uint64_t>(options.width) * sizeof(Color);
  if (options.width == 0 || options.height == 0 || options.height > kMaxScanlineBytes / stride) {
    throw std::invalid_argument("Invalid thumbnail image size");
  }
  std::vector<Color> pixels(static_cast<size_t>(options.width) * options.height, options.background);
  drawLayout(pixels, die, core, layers, options);
  return encodePng(pixels, options.width, options.height);
}

}  // namespace chip_view_backend
