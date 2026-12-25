import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { hydrateToken } from './api'
import { validateClientEnv } from './env'
import { registerServiceWorker } from './lib/pwa'

// Throws on a misconfigured build — keep it synchronous and first, so the
// failure is an error in the console rather than an unhandled rejection.
validateClientEnv()

/**
 * The session token lives in durable storage, which is async on native, so it
 * has to be read before the first render: App decides on mount whether there
 * is a session to load, and a token that arrives after that point would leave
 * a signed-in member looking signed out until they reload.
 */
async function bootstrap(): Promise<void> {
  await hydrateToken()
  registerServiceWorker()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void bootstrap()
