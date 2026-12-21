import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/familjen-grotesk/index.css'
import '@fontsource-variable/familjen-grotesk/wght-italic.css'
import '@fontsource/fira-mono/400.css'
import '@fontsource/shantell-sans/500.css'
import '@xyflow/react/dist/style.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
