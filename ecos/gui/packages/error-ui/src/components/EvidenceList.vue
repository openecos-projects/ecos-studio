<script setup lang="ts">
import type {
  DiagnosticEvidence,
  LayoutMarkerEvidence,
  LogEvidence,
  SourceEvidence,
  StructuredReportEvidence,
} from '@ecos/error-core'
import type { EvidenceRendererMap } from '../registries.js'
import { resolveEvidenceRenderer } from '../registries.js'
import SafeEvidenceFallback from './SafeEvidenceFallback.vue'

const props = defineProps<{
  evidence: readonly DiagnosticEvidence[]
  renderers?: EvidenceRendererMap
}>()

const STRUCTURED_TYPES = new Set([
  'report',
  'metric',
  'checklist',
  'config',
  'telemetry',
  'artifact',
])

function asLog(item: DiagnosticEvidence): LogEvidence | null {
  return item.type === 'log' &&
    typeof item.artifact_ref === 'string' &&
    typeof item.line === 'number'
    ? (item as LogEvidence)
    : null
}

function asSource(item: DiagnosticEvidence): SourceEvidence | null {
  return item.type === 'source' &&
    typeof item.artifact_ref === 'string' &&
    typeof item.start_line === 'number'
    ? (item as SourceEvidence)
    : null
}

function asLayoutMarker(item: DiagnosticEvidence): LayoutMarkerEvidence | null {
  return item.type === 'layout_marker' &&
    typeof item.generation_id === 'string' &&
    Array.isArray(item.bbox) &&
    item.bbox.length === 4
    ? (item as LayoutMarkerEvidence)
    : null
}

function asStructured(item: DiagnosticEvidence): StructuredReportEvidence | null {
  return STRUCTURED_TYPES.has(item.type) && typeof item.artifact_ref === 'string'
    ? (item as StructuredReportEvidence)
    : null
}

function customRenderer(item: DiagnosticEvidence) {
  if (!props.renderers || !props.renderers.has(item.type)) return null
  return resolveEvidenceRenderer(props.renderers, item, SafeEvidenceFallback)
}
</script>

<template>
  <ul
    v-if="evidence.length > 0"
    class="ecos-evidence-list"
    data-testid="ecos-evidence-list"
  >
    <li
      v-for="(item, index) in evidence"
      :key="`${item.type}-${index}`"
      class="ecos-evidence-item"
    >
      <component
        :is="customRenderer(item)"
        v-if="customRenderer(item)"
        :evidence="item"
      />
      <div v-else-if="asLog(item)" class="ecos-evidence-log" data-testid="evidence-log">
        <div class="ecos-evidence-meta">
          <strong>LOG</strong> · {{ asLog(item)!.artifact_ref }}:{{ asLog(item)!.line }}
        </div>
        <pre v-if="asLog(item)!.text" class="ecos-evidence-pre">{{
          asLog(item)!.text
        }}</pre>
      </div>
      <div
        v-else-if="asSource(item)"
        class="ecos-evidence-source"
        data-testid="evidence-source"
      >
        <div class="ecos-evidence-meta">
          <strong>RTL</strong> · {{ asSource(item)!.artifact_ref }}:{{
            asSource(item)!.start_line
          }}
        </div>
        <pre v-if="asSource(item)!.excerpt" class="ecos-evidence-pre">{{
          asSource(item)!.excerpt
        }}</pre>
      </div>
      <div
        v-else-if="asLayoutMarker(item)"
        class="ecos-evidence-layout"
        data-testid="evidence-layout-marker"
      >
        <div class="ecos-evidence-meta">
          <strong>LAYOUT</strong> · {{ asLayoutMarker(item)!.layer }} ·
          {{ asLayoutMarker(item)!.rule }} (gen {{ asLayoutMarker(item)!.generation_id }})
        </div>
        <div class="ecos-evidence-coords">
          DBU bbox: [{{ asLayoutMarker(item)!.bbox.join(', ') }}] ({{
            asLayoutMarker(item)!.dbu_per_micron
          }}
          dbu/µm)
        </div>
      </div>
      <div
        v-else-if="asStructured(item)"
        class="ecos-evidence-structured"
        data-testid="evidence-structured"
      >
        <div class="ecos-evidence-meta">
          <strong>{{ asStructured(item)!.type.toUpperCase() }}</strong> ·
          {{ asStructured(item)!.artifact_ref }}
        </div>
        <div
          v-if="
            asStructured(item)!.metric_key || asStructured(item)!.observed !== undefined
          "
        >
          {{ asStructured(item)!.metric_key ?? '' }}: {{ asStructured(item)!.observed }}
          <span
            v-if="
              asStructured(item)!.limit !== undefined &&
              asStructured(item)!.limit !== null
            "
          >
            (limit {{ asStructured(item)!.limit }})</span
          >
          <span v-if="asStructured(item)!.unit"> {{ asStructured(item)!.unit }}</span>
        </div>
        <p v-if="asStructured(item)!.text">{{ asStructured(item)!.text }}</p>
      </div>
      <SafeEvidenceFallback v-else :evidence="item" />
    </li>
  </ul>
</template>
