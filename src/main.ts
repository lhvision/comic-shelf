import { createApp, vaporInteropPlugin } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { registerPwa } from './pwa'
import { installChunkErrorRecovery } from './utils/chunkRecovery'
import './styles/main.css'

installChunkErrorRecovery()

const app = createApp(App)
app.use(vaporInteropPlugin)
app.use(createPinia())
app.use(router)
app.mount('#app')

registerPwa()
