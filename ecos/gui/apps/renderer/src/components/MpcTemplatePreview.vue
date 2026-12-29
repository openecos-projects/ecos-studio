<template>
  <section class="mpc-preview" :aria-label="t('mpcPreviewResources')">
    <header class="mpc-preview__heading">
      <div>
        <p class="mpc-preview__eyebrow">{{ t('mpcPreviewSelectedDesign') }}</p>
        <h3 data-user-content>{{ design.designName }}</h3>
      </div>
      <p v-if="design.directory" class="mpc-preview__directory">
        {{ design.directory }}
      </p>
    </header>

    <section class="mpc-preview__band" aria-labelledby="mpc-resources-heading">
      <div class="mpc-preview__band-heading">
        <p class="mpc-preview__eyebrow">{{ t('mpcResourcesTitle') }}</p>
        <h4 id="mpc-resources-heading">{{ t('mpcPreviewTopLevel') }}</h4>
      </div>

      <div class="mpc-preview__grid mpc-preview__grid--resources">
        <section class="mpc-preview-section">
          <h5>{{ t('mpcPreviewDesign') }}</h5>
          <dl class="mpc-preview-details">
            <dt>{{ t('mpcPreviewName') }}</dt>
            <dd data-user-content>{{ design.designName }}</dd>
            <dt>{{ t('mpcPreviewDirectory') }}</dt>
            <dd>{{ formatValue(design.directory) }}</dd>
            <dt>DBU</dt>
            <dd>{{ formatValue(design.dbu) }}</dd>
            <dt>{{ t('mpcPreviewPinCount') }}</dt>
            <dd>{{ pinCount }}</dd>
          </dl>
        </section>

        <section
          v-if="hasDieGeometry"
          class="mpc-preview-section mpc-preview-section--geometry"
        >
          <h5>{{ t('mpcPreviewDieGeometry') }}</h5>
          <dl class="mpc-preview-details">
            <template v-for="[key, value] in geometryEntries(design.die)" :key="key">
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section
          v-if="hasCoreGeometry"
          class="mpc-preview-section mpc-preview-section--geometry"
        >
          <h5>{{ t('mpcPreviewCoreGeometry') }}</h5>
          <dl class="mpc-preview-details">
            <template v-for="[key, value] in geometryEntries(design.core)" :key="key">
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="!hasDieGeometry && !hasCoreGeometry" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewSummary') }}</h5>
          <dl class="mpc-preview-details">
            <dt>{{ t('mpcPreviewPinCount') }}</dt>
            <dd>{{ pinCount }}</dd>
            <dt>{{ t('mpcPreviewPorts') }}</dt>
            <dd>{{ templatePreview.ports.length }}</dd>
            <dt>{{ t('mpcPreviewParameters') }}</dt>
            <dd>{{ templatePreview.parameters.length }}</dd>
            <template v-for="[key, label] in areaBounds" :key="key">
              <dt>{{ t(label) }}</dt>
              <dd>{{ formatValue(templatePreview.limits[key]) }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="hasEntries(design.other)" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewOtherResources') }}</h5>
          <dl class="mpc-preview-details">
            <template v-for="[key, value] in objectEntries(design.other)" :key="key">
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="hasEntries(design.ioPins.other)" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewIoMetadata') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(design.ioPins.other)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section
          v-if="design.ioPins.list.length"
          class="mpc-preview-section mpc-preview-section--wide"
        >
          <div class="mpc-preview-section__heading">
            <h5>{{ t('mpcPreviewPins') }}</h5>
            <span>{{ pinCount }}</span>
          </div>
          <div class="mpc-preview-table-wrap mpc-preview-table-wrap--pins">
            <table class="mpc-preview-table">
              <thead>
                <tr>
                  <th v-for="column in pinColumns" :key="column">
                    {{ labelFor(column) }}
                  </th>
                  <th v-if="hasPinBoundingBoxes">{{ t('mpcPreviewBoundingBox') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(pin, index) in design.ioPins.list" :key="rowKey(pin, index)">
                  <td v-for="column in pinColumns" :key="column">
                    {{ formatValue(pin[column]) }}
                  </td>
                  <td v-if="hasPinBoundingBoxes">
                    {{ formatBoundingBox(pin.bounding_box) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </section>

    <section class="mpc-preview__band" aria-labelledby="core-template-heading">
      <div class="mpc-preview__band-heading">
        <p class="mpc-preview__eyebrow">{{ t('mpcPreviewCoreTemplate') }}</p>
        <h4 id="core-template-heading">{{ t('mpcPreviewConstraintsInterface') }}</h4>
      </div>

      <div class="mpc-preview__grid">
        <section v-if="hasEntries(templatePreview.template)" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewTemplate') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(templatePreview.template)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section v-if="hasEntries(templatePreview.limits)" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewDesignLimits') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(templatePreview.limits)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section
          v-if="templatePreview.parameters.length"
          class="mpc-preview-section mpc-preview-section--wide"
        >
          <h5>{{ t('mpcPreviewParameters') }}</h5>
          <div class="mpc-preview-table-wrap">
            <table class="mpc-preview-table">
              <thead>
                <tr>
                  <th v-for="column in parameterColumns" :key="column">
                    {{ labelFor(column) }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(parameter, index) in templatePreview.parameters"
                  :key="rowKey(parameter, index)"
                >
                  <td v-for="column in parameterColumns" :key="column">
                    {{ formatValue(parameter[column]) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section
          v-if="templatePreview.ports.length"
          class="mpc-preview-section mpc-preview-section--wide"
        >
          <h5>{{ t('mpcPreviewPorts') }}</h5>
          <div class="mpc-preview-table-wrap">
            <table class="mpc-preview-table">
              <thead>
                <tr>
                  <th v-for="column in portColumns" :key="column">
                    {{ labelFor(column) }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(port, index) in templatePreview.ports"
                  :key="rowKey(port, index)"
                >
                  <td v-for="column in portColumns" :key="column">
                    {{ formatValue(port[column]) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="hasEntries(templatePreview.frameIo)" class="mpc-preview-section">
          <h5>{{ t('mpcPreviewFrameIo') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(templatePreview.frameIo)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section
          v-if="hasEntries(templatePreview.templateBehavior)"
          class="mpc-preview-section"
        >
          <h5>{{ t('mpcPreviewBehavior') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(templatePreview.templateBehavior)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>

        <section
          v-if="hasEntries(templatePreview.other)"
          class="mpc-preview-section mpc-preview-section--wide"
        >
          <h5>{{ t('mpcPreviewOtherConstraints') }}</h5>
          <dl class="mpc-preview-details">
            <template
              v-for="[key, value] in objectEntries(templatePreview.other)"
              :key="key"
            >
              <dt>{{ labelFor(key) }}</dt>
              <dd>{{ formatValue(value) }}</dd>
            </template>
          </dl>
        </section>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '@/i18n'
import { previewMpcCoreTemplate, type MpcSpecDesign } from '@/utils/mpcSpec'

const props = defineProps<{
  design: MpcSpecDesign
}>()

const { t } = useI18n()
const hasDieGeometry = computed(() => hasNonEmptyGeometry(props.design.die))
const hasCoreGeometry = computed(() => hasNonEmptyGeometry(props.design.core))
const templatePreview = computed(() => previewMpcCoreTemplate(props.design.coreTemplate))
const areaBounds = computed(() =>
  (
    [
      ['minimum_area', 'mpcPreviewMinimumArea'],
      ['maximum_area', 'mpcPreviewMaximumArea'],
    ] as const
  ).filter(([key]) => isPresent(templatePreview.value.limits[key])),
)
const parameterColumns = computed(() => columnsFor(templatePreview.value.parameters))
const portColumns = computed(() => columnsFor(templatePreview.value.ports))
const pinColumns = computed(() =>
  columnsFor(props.design.ioPins.list, ['name', 'info'], new Set(['bounding_box'])),
)
const hasPinBoundingBoxes = computed(() =>
  props.design.ioPins.list.some((pin) => hasPinBoundingBoxValue(pin.bounding_box)),
)
const pinCount = computed(
  () => props.design.ioPins.declaredCount ?? props.design.ioPins.list.length,
)

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null && value !== ''
}

function hasNonEmptyGeometry(value: Record<string, unknown>): boolean {
  return Object.values(value).some(isPresent)
}

function hasEntries(value: Record<string, unknown>): boolean {
  return Object.keys(value).length > 0
}

function objectEntries(value: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(value)
}

function geometryEntries(value: Record<string, unknown>): Array<[string, unknown]> {
  const fields = ['llx', 'lly', 'urx', 'ury', 'width', 'height', 'area']
  const extraFields = Object.keys(value).filter((field) => !fields.includes(field))
  const entries = [...fields, ...extraFields].map(
    (field) => [field, value[field]] as [string, unknown],
  )
  return entries.some(([, fieldValue]) => fieldValue !== undefined)
    ? entries
    : [['status', null]]
}

function columnsFor(
  rows: Record<string, unknown>[],
  preferred: string[] = [],
  excluded: ReadonlySet<string> = new Set(),
): string[] {
  const available = new Set(rows.flatMap((row) => Object.keys(row)))
  return [
    ...preferred.filter((column) => available.has(column) && !excluded.has(column)),
    ...Array.from(available).filter(
      (column) => !preferred.includes(column) && !excluded.has(column),
    ),
  ]
}

function rowKey(value: Record<string, unknown>, index: number): string {
  const name = value.name
  return typeof name === 'string' && name ? name : String(index)
}

function labelFor(key: string): string {
  return key.replace(/_/g, ' ')
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-'
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value)
  }
  return JSON.stringify(value)
}

function hasPinBoundingBoxValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (value !== null && typeof value === 'object') {
    return hasNonEmptyGeometry(value as Record<string, unknown>)
  }
  return isPresent(value)
}

function formatBoundingBox(value: unknown): string {
  if (!hasPinBoundingBoxValue(value)) return '-'
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return formatValue(value)
  }
  const entries = geometryEntries(value as Record<string, unknown>)
  return entries
    .filter(([, fieldValue]) => isPresent(fieldValue))
    .map(([key, fieldValue]) => `${labelFor(key)}: ${formatValue(fieldValue)}`)
    .join(', ')
}
</script>

<style scoped>
.mpc-preview {
  display: grid;
  gap: 18px;
  margin-top: 20px;
}

.mpc-preview__heading,
.mpc-preview-section__heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.mpc-preview__heading h3,
.mpc-preview__band-heading h4,
.mpc-preview-section h5,
.mpc-preview__eyebrow,
.mpc-preview__directory,
.mpc-preview-details,
.mpc-preview-section__heading span {
  margin: 0;
}

.mpc-preview__heading h3 {
  font-size: 18px;
  letter-spacing: -0.02em;
}

.mpc-preview__eyebrow {
  color: var(--accent-color);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.mpc-preview__directory {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  text-align: right;
}

.mpc-preview__band {
  min-width: 0;
  padding: 18px;
  border: 1px solid color-mix(in srgb, var(--border-color) 88%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--bg-secondary) 38%, var(--bg-primary));
}

.mpc-preview__band-heading {
  margin-bottom: 10px;
}

.mpc-preview__band-heading h4 {
  margin-top: 2px;
  font-size: 14px;
  letter-spacing: -0.01em;
}

.mpc-preview__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.mpc-preview-section {
  min-width: 0;
  padding: 13px;
  border: 1px solid color-mix(in srgb, var(--border-color) 80%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-primary) 76%, transparent);
}

.mpc-preview-section--wide {
  grid-column: 1 / -1;
}

.mpc-preview__grid--resources .mpc-preview-section--geometry {
  grid-column: auto;
}

.mpc-preview-section h5 {
  margin-bottom: 8px;
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.mpc-preview-section__heading span {
  color: var(--text-secondary);
  font-size: 11px;
}

.mpc-preview-details {
  display: grid;
  grid-template-columns: minmax(88px, 0.38fr) minmax(0, 1fr);
  gap: 6px 12px;
  line-height: 1.4;
  font-size: 11px;
}

.mpc-preview-details dt {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.mpc-preview-details dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--text-primary);
}

.mpc-preview-table-wrap {
  border: 1px solid color-mix(in srgb, var(--border-color) 78%, transparent);
  border-radius: 8px;
  overflow-x: auto;
}

.mpc-preview-table-wrap--pins {
  max-height: 240px;
  overflow-y: auto;
}

.mpc-preview-table {
  width: 100%;
  min-width: max-content;
  border-collapse: collapse;
  font-size: 11px;
}

.mpc-preview-table th,
.mpc-preview-table td {
  max-width: 360px;
  padding: 8px 9px;
  border-top: 1px solid color-mix(in srgb, var(--border-color) 72%, transparent);
  overflow-wrap: anywhere;
  text-align: left;
  vertical-align: top;
}

.mpc-preview-table tr:first-child th,
.mpc-preview-table tr:first-child td {
  border-top: 0;
}

.mpc-preview-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  color: var(--text-secondary);
  background: var(--bg-primary);
  font-weight: 700;
}

@media (max-width: 640px) {
  .mpc-preview__heading,
  .mpc-preview__grid {
    display: grid;
    grid-template-columns: 1fr;
  }

  .mpc-preview__directory {
    text-align: left;
  }

  .mpc-preview-section--wide {
    grid-column: auto;
  }

  .mpc-preview__grid--resources .mpc-preview-section--geometry {
    grid-column: auto;
  }
}
</style>
