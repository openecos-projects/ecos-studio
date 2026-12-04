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
import { installScrollbarReveal } from './styles/scrollbarReveal'
import 'remixicon/fonts/remixicon.css'
import { DEFAULT_THEME_PRESET, getThemePreset } from './styles/themePresets'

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
          300: '#cbd5e1',
          400: '#94a3b8',
          500: '#64748b',
          600: '#475569',
          700: '#334155',
          800: '#1e293b',
          900: '#0f172a',
          950: '#020617',
        },
        primary: {
          color: '{primary.700}',
          hoverColor: '{primary.800}',
          activeColor: '{primary.900}',
        },
      },
      dark: {
        surface: {
          0: '#ffffff',
          50: '#f1f5f9',
          100: '#e2e8f0',
          200: '#cbd5e1',
          300: '#94a3b8',
          400: '#64748b',
          500: '#475569',
          600: '#334155',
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

app.use(pinia)
app.use(router)

app.mount('#app')
