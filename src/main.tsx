import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AppUpdateNotice } from './components/shell/AppUpdateNotice'
import { useChatStore } from './store/chat'
import { primeTheme } from './store/theme'

primeTheme()

if (import.meta.env.DEV) {
  // @ts-expect-error dev inspection hook
  window.__chatStore = useChatStore
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {import.meta.env.PROD && <AppUpdateNotice />}
  </StrictMode>,
)
