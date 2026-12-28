import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { ThemeProvider } from './components/ThemeProvider'
import { MotionConfig } from 'framer-motion'
import './index.css'
import './motion.css'
import { installApiAuthentication } from './lib/authFetch'

installApiAuthentication()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrowserRouter>
        <MotionConfig reducedMotion="user" transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}>
          <App />
        </MotionConfig>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>,
)
