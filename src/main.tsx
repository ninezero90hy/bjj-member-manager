import { StrictMode } from 'react'
import { ThemeProvider } from '@montage-ui/core'
import '@montage-ui/core/theme.css'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider disableDefaultGlobalStyle>
      <App />
    </ThemeProvider>
  </StrictMode>,
)
