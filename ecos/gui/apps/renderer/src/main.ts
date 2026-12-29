import { installDomTranslator } from './i18n/dom'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import { definePreset } from '@primevue/themes'
import Aura from '@primevue/themes/aura'
import router from './router'
import App from './App.vue'
import '@fontsource-variable/inter'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/500.css'
import '@fontsource/noto-sans-sc/600.css'
import '@fontsource/noto-sans-sc/700.css'
import './styles/index.css'
import '@ecos/ai-ui/styles/tokens.css'
import { installScrollbarReveal } from './styles/scrollbarReveal'
import 'remixicon/fonts/remixicon.css'
import { DEFAULT_THEME_PRESET, getThemePreset } from './styles/themePresets'
import { installRendererRecovery } from './utils/rendererRecovery'

const recovery = installRendererRecovery()
installScrollbarReveal()

const app = createApp(App)
const pinia = createPinia()

const EcosPreset = definePreset(Aura, {
  semantic: {
    primary: getThemePreset(DEFAULT_THEME_PRESET).primePrimary,
    colorScheme: {
      light: {
        surface: {
          0: 'var(--bg-secondary)',
          50: 'var(--bg-primary)',
          100: 'var(--bg-sidebar)',
          200: 'var(--bg-tertiary)',
          300: '#d5dae2',
          400: '#adb5c2',
          500: '#687484',
          600: '#525c6c',
          700: '#38414e',
          800: '#262b34',
          900: '#181c24',
          950: '#101217',
        },
        primary: {
          color: 'var(--accent-action)',
          contrastColor: 'var(--accent-text)',
          hoverColor: 'var(--accent-action-hover)',
          activeColor: 'var(--accent-action-hover)',
        },
      },
      dark: {
        primary: {
          color: 'var(--accent-ink)',
          contrastColor: 'var(--bg-primary)',
          hoverColor: 'var(--accent-ink)',
          activeColor: 'var(--accent-ink)',
        },
        surface: {
          0: '#ffffff',
          50: '#f4f5f7',
          100: '#e4e8ee',
          200: '#d5dae2',
          300: '#adb5c2',
          400: '#687484',
          500: '#525c6c',
          600: '#38414e',
          700: 'var(--hover-bg)',
          800: 'var(--bg-tertiary)',
          900: 'var(--bg-secondary)',
          950: 'var(--bg-primary)',
        },
      },
    },
  },
})

app.use(PrimeVue, {
  theme: {
    preset: EcosPreset,
    options: {
      darkModeSelector: '.dark',
    },
  },
})
app.use(ToastService)

app.config.errorHandler = (err, _instance, info) => {
  const summary = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  console.error('[ECOS Studio UI Error]', { info, summary })
  recovery.show(false)
}

router.onError((err, to) => {
  const summary = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  console.error('[ECOS Studio Router Error]', { path: to?.fullPath ?? null, summary })
  recovery.show(true)
})

app.use(pinia)
app.use(router)

app.onUnmount(recovery.dispose)
app.mount('#app')
const stopTranslation = installDomTranslator()
app.onUnmount(stopTranslation)
