import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import './styles/theme.css'
import './styles/global.css'
import './styles/draft.css'
import { restoreSession } from './runtime/sessionController'
import { loadCustomMapsIntoEngine } from './runtime/customMaps'
import App from './App'

loadCustomMapsIntoEngine()
restoreSession()

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
)
