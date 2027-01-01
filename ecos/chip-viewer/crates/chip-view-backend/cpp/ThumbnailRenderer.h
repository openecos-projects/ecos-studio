// SPDX-License-Identifier: MulanPSL-2.0
#pragma once

#include <cstdint>
#include <optional>
#include <span>
#include <vector>

namespace chip_view_backend {

class ThumbnailRenderer
{
 public:
  struct Bounds
  {
    int32_t left;
    int32_t bottom;
    int32_t right;
    int32_t top;
  };

  struct Color
  {
    uint8_t red;
    uint8_t green;
    uint8_t blue;
    uint8_t alpha = 255;
  };

  struct Rectangle
  {
    Bounds bounds;
    Color color;
  };

  struct Options
  {
    uint32_t width = 1024;
    uint32_t height = 1024;
    Color background{0, 0, 0, 0};
    Color die{31, 37, 45};
    Color core{48, 57, 68};
  };

  // Fits the die to the image while preserving its aspect ratio and clips
  // geometry to the die. Draws die, core, then layers in input order using
  // source-over blending. A degenerate die produces only the background.
  // Returns a complete PNG. Invalid image sizes throw std::invalid_argument.
  static std::vector<uint8_t> render(Bounds die, std::optional<Bounds> core, std::span<const Rectangle> layers, const Options& options);
};

}  // namespace chip_view_backend
