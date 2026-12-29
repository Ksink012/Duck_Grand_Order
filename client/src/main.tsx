import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import './styles/theme.css'
import './styles/global.css'
import { restoreSession } from './runtime/sessionController'
import App from './App'

restoreSession()

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
)
