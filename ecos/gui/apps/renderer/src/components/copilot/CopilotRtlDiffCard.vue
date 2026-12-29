<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref } from 'vue'
import type { CopilotRtlDiffProposal } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
const props = defineProps<{ proposal: CopilotRtlDiffProposal }>()
const store = useCopilotStore()
const working = ref(false)
async function run(action: () => Promise<void>) {
  if (working.value) return
  working.value = true
  try {
    await action()
  } finally {
    working.value = false
  }
}
const rows = computed(() => {
  let old = 0,
    next = 0,
    inHunk = false
  return props.proposal.unifiedDiff
    .replace(/\n$/, '')
    .split('\n')
    .map((text) => {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
      if (h) {
        old = Number(h[1])
        next = Number(h[2])
        inHunk = true
      }
      const first = text[0],
        body = inHunk && !h
      return {
        text,
        old: body && (first === '-' || first === ' ') ? old++ : '',
        next: body && (first === '+' || first === ' ') ? next++ : '',
        kind: h
          ? 'hunk'
          : body && first === '+'
            ? 'added'
            : body && first === '-'
              ? 'removed'
              : '',
      }
    })
})
</script>
<template>
  <section class="proposal">
    <header>
      <strong data-user-content>{{ proposal.path }}</strong>
      <code :title="proposal.baseSha256">{{ proposal.baseSha256.slice(0, 10) }}</code>
    </header>
    <div class="diff" :aria-label="ui('RTL unified diff')">
      <div v-for="(r, i) in rows" :key="i" :class="r.kind">
        <small>{{ r.old }}</small
        ><small>{{ r.next }}</small
        ><span>{{ r.text }}</span>
      </div>
    </div>
    <details v-if="proposal.fastcheck">
      <summary :class="{ ready: proposal.fastcheck.passed }">
        {{ ui('Fastcheck ·') }}
        {{
          proposal.fastcheck.fallbackUsed
            ? ui('工具不可用（fallback）')
            : proposal.fastcheck.passed
              ? ui('通过')
              : ui('发现问题')
        }}
      </summary>
      <p v-for="e in proposal.fastcheck.engines" :key="e.engine">
        {{ e.engine }} ·
        {{ !e.available ? ui('未安装') : e.passed ? ui('通过') : ui('失败') }}
      </p>
      <ul>
        <li v-for="(d, i) in proposal.fastcheck.diagnostics" :key="i">
          {{ d.engine }} · {{ d.path }} {{ d.line }} {{ d.severity }} — {{ d.message }}
        </li>
      </ul>
    </details>
    <p v-if="proposal.status === 'conflict'" role="alert">
      {{ ui('源文件已在磁盘上更改。') }}{{ proposal.conflictMessage }}
    </p>
    <footer>
      <button
        :disabled="working || proposal.status !== 'pending'"
        @click="run(() => store.runFastcheck(proposal))"
      >
        {{ ui('重新预检') }}
      </button>
      <button
        :disabled="working || proposal.status !== 'pending'"
        @click="run(() => store.applyRtlProposal(proposal))"
      >
        {{ proposal.status === 'applied' ? ui('已应用') : ui('确认应用修改') }}
      </button>
      <button
        v-if="proposal.status === 'conflict'"
        :disabled="store.busy"
        @click="
          store.sendMessage(
            ui('请重新读取') +
              ' ' +
              proposal.path +
              ui('，基于最新版重新生成 RTL 修改建议。'),
          )
        "
      >
        {{ ui('基于最新版重新生成') }}
      </button>
    </footer>
  </section>
</template>
<style scoped>
.proposal {
  border: 1px solid #64748b77;
  border-radius: 6px;
  padding: 0.7rem;
  min-width: 0;
}
header,
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
header strong {
  overflow-wrap: anywhere;
}
code {
  border: 1px solid #64748b77;
  padding: 0 0.3rem;
  border-radius: 4px;
}
.diff {
  margin: 0.6rem 0;
  overflow: auto;
  max-height: 18rem;
  font: 12px/1.6 monospace;
  white-space: pre;
}
.diff > div {
  min-width: max-content;
}
.diff small {
  display: inline-block;
  text-align: right;
  width: 3em;
  opacity: 0.7;
  margin-right: 0.4em;
}
.added {
  background: #10b98126;
}
.removed {
  background: #f43f5e29;
}
.hunk {
  background: #638cd42e;
}
summary {
  width: fit-content;
  border: 1px solid var(--border-color, #788999);
  border-radius: 999px;
  padding: 1px 8px;
}
summary.ready {
  background: #10b9811a;
}
summary {
  cursor: pointer;
}
footer {
  margin-top: 0.6rem;
  justify-content: flex-start;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button {
  font: inherit;
  border: 1px solid var(--border-color, #788999);
  border-radius: 4px;
  padding: 3px 7px;
  background: var(--bg-secondary, transparent);
}
button:hover:enabled {
  border-color: var(--accent-color, #688ee8);
}
[role='alert'] {
  color: var(--error-color, #c14c57);
}
</style>
