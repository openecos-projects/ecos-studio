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
          300: '#d2cfd9',
          400: '#aaa5b3',
          500: '#706b79',
          600: '#514c58',
          700: '#393540',
          800: '#2a2731',
          900: '#1b1924',
          950: '#0a090e',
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
          50: '#f5f4fa',
          100: '#e2dfe8',
          200: '#d2cfd9',
          300: '#aaa5b3',
          400: '#706b79',
          500: '#514c58',
          600: '#393540',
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
