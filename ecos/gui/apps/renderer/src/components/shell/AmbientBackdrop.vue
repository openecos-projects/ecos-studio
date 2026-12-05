<template>
  <div class="ambient-backdrop" aria-hidden="true">
    <div class="ambient-light">
      <div class="ambient-orb orbit-one"></div>
      <div class="ambient-orb orbit-two"></div>
      <div class="ambient-orb orbit-three"></div>
    </div>
    <div class="wafer-grid"></div>
    <svg class="ambient-grain" width="100%" height="100%" focusable="false">
      <filter :id="grainId">
        <feTurbulence
          type="fractalNoise"
          baseFrequency=".82"
          numOctaves="3"
          stitchTiles="stitch"
        />
      </filter>
      <rect width="100%" height="100%" :filter="`url(#${grainId})`" />
    </svg>
  </div>
</template>

<script setup lang="ts">
import { useId } from 'vue'

const grainId = useId()
</script>

<style scoped>
.ambient-backdrop {
  position: absolute;
  z-index: 0;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.ambient-orb {
  position: absolute;
  aspect-ratio: 1;
  border-radius: 50%;
  background: radial-gradient(
    ellipse,
    color-mix(in srgb, var(--orb-color) var(--aurora-core-opacity, 100%), transparent),
    transparent 69%
  );
  filter: blur(clamp(30px, 4vw, 76px));
}

.orbit-one {
  --orb-color: var(--aurora-1);
  --orbit-x: 13vw;
  --orbit-y: 10vh;
  --orbit-duration: 19s;
  --orbit-delay: -5s;
  width: max(54vw, 480px);
  top: -16%;
  left: -6%;
}

.orbit-two {
  --orb-color: var(--aurora-2);
  --orbit-x: -10vw;
  --orbit-y: 13vh;
  --orbit-duration: 25s;
  --orbit-delay: -11s;
  width: max(56vw, 500px);
  top: 16%;
  right: -10%;
}

.orbit-three {
  --orb-color: var(--aurora-3);
  --orbit-x: -12vw;
  --orbit-y: -18vh;
  --orbit-duration: 33s;
  --orbit-delay: -19s;
  width: max(58vw, 520px);
  bottom: -24%;
  left: 16%;
}

.ambient-light {
  opacity: var(--aurora-opacity);
}

.ambient-light,
.wafer-grid,
.ambient-grain {
  position: absolute;
  inset: 0;
}

.wafer-grid {
  background:
    linear-gradient(to right, var(--wafer-grid-color) 1px, transparent 1px),
    linear-gradient(to bottom, var(--wafer-grid-color) 1px, transparent 1px);
  background-size: 40px 40px;
  mask-image: radial-gradient(ellipse at 54% 35%, rgb(0 0 0 / 75%), transparent 74%);
}

.ambient-grain {
  opacity: 0.025;
}
</style>
