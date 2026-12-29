<template>
  <div class="workspace-workbench">
    <div class="workspace-workbench-left workspace-workbench-full">
      <slot name="left" />
    </div>
  </div>
</template>

<style scoped>
.workspace-workbench {
  display: flex;
  height: 100%;
  min-height: 0;
  min-width: 0;
  width: 100%;
}

.workspace-workbench-left {
  align-items: stretch;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  width: 100%;
}

.workspace-workbench-left > * {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.workspace-workbench-full {
  flex: 1;
}
</style>
