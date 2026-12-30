import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import './styles/theme.css'
import './styles/global.css'
import './styles/draft.css'
import { restoreSession } from './runtime/sessionController'
import { loadCustomMapsIntoEngine } from './runtime/customMaps'
import { watchErrors } from './runtime/feedback'
import App from './App'

watchErrors()
loadCustomMapsIntoEngine()
restoreSession()

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
)
