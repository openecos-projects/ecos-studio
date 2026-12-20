/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { createRendererViteConfig, rendererVueOptions } from '../rendererViteConfig'

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) =>
  createRendererViteConfig({
    command,
    mode,
    plugins: [vue(rendererVueOptions), tailwindcss()],
    aliasTarget: fileURLToPath(new URL('./src', import.meta.url)),
    fsAllow: ['../../..'],
    includeTestConfig: true,
  }),
)
