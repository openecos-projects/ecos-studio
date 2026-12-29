<template>
  <table v-for="(corner, index) in corners" :key="index" class="corner">
    <caption>
      <span class="library">
        <strong>{{ ui('Corner') }} {{ index + 1 }}</strong>
        <span data-user-content :title="corner.library">{{
          corner.library.split(/[\\/]/).pop()
        }}</span>
        <span v-if="corner.period">{{ ui('Period') }} {{ corner.period }}</span>
      </span>
    </caption>
    <thead>
      <tr>
        <th scope="col">{{ ui('Check') }}</th>
        <th scope="col">{{ ui('Worst slack') }}</th>
        <th scope="col">{{ ui('Startpoint → Endpoint') }}</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="path in corner.paths" :key="path.kind">
        <th scope="row">{{ path.kind }}</th>
        <td :class="{ bad: path.negative }">{{ path.slack }}</td>
        <td>
          <code v-if="path.start || path.end"
            >{{ path.start || '—' }} → {{ path.end || '—' }}</code
          >
          <template v-else>—</template>
        </td>
      </tr>
    </tbody>
  </table>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'
import type { TimingCorner } from './reviewMeasurements'

defineProps<{ corners: TimingCorner[] }>()
</script>

<style scoped>
table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  margin-bottom: 14px;
  text-align: left;
}
caption {
  padding-bottom: 8px;
  text-align: left;
}
.library {
  display: flex;
  gap: 12px;
  align-items: baseline;
  flex-wrap: wrap;
}
.library span:first-of-type {
  flex: 1 1 12em;
  color: var(--text-secondary);
}
th,
td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-subtle);
}
thead {
  background: var(--bg-primary);
  color: var(--text-secondary);
}
th {
  font-weight: 550;
}
thead th:first-child {
  width: 18%;
}
thead th:nth-child(2) {
  width: 25%;
}
tbody th {
  text-transform: capitalize;
}
td:first-of-type {
  font-weight: 600;
}
.bad {
  color: var(--danger-color);
}
code {
  font-family: var(--font-mono);
}
</style>
