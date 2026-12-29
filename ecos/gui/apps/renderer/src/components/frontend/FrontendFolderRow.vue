<script setup lang="ts">
defineProps<{ path: string; label: string; open: boolean; reveal?: boolean }>()
defineEmits<{ toggle: []; reveal: [] }>()
</script>
<template>
  <div class="directory">
    <button :aria-expanded="open" :title="path" @click="$emit('toggle')">
      <i
        aria-hidden="true"
        :class="open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'"
      ></i>
      <i
        aria-hidden="true"
        class="folder-icon"
        :class="open ? 'ri-folder-open-fill' : 'ri-folder-fill'"
      ></i>
      <span>{{ label }}</span>
      <slot />
    </button>
    <button
      v-if="reveal"
      class="reveal"
      :aria-label="'Open folder ' + label"
      title="Show in file manager"
      @click="$emit('reveal')"
    >
      <i aria-hidden="true" class="ri-external-link-line"></i>
    </button>
  </div>
</template>
<style scoped>
.directory,
button {
  display: flex;
  align-items: center;
  min-width: 0;
  border-radius: 4px;
}
button {
  flex: 1;
  text-align: left;
  gap: 6px;
  padding: 5px 6px;
  cursor: pointer;
  line-height: 19px;
}
.root {
  font-weight: 600;
}
span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
i {
  font-size: 14px;
  color: var(--text-secondary);
}
.folder-icon {
  font-size: 16px;
}
.root .folder-icon {
  color: var(--accent-color);
}
[data-folder-kind='sources'] .folder-icon {
  color: light-dark(#52812b, #a0d675);
}
[data-folder-kind='workspace'] .folder-icon {
  color: light-dark(#8851b5, #c7a0ef);
}
.directory:hover {
  background: var(--bg-tertiary);
}
.reveal {
  flex: none;
  opacity: 0;
}
.reveal:hover {
  background: var(--accent-soft);
  color: var(--accent-color);
}
.directory:hover .reveal,
.reveal:focus-visible {
  opacity: 1;
}
</style>
