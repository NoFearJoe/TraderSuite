import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AppEnvironment } from './features/AppEnvironment'
import { LocalStorageKeyValueStore } from './persistence/KeyValueStore'
import { TraderSuiteDatabase } from './persistence/TraderSuiteDatabase'
import { isCrawler } from './seo/site'

// Apply the saved theme before the first paint (the hook keeps it in sync afterwards).
const savedTheme = localStorage.getItem('web.theme')
document.documentElement.dataset.theme =
  savedTheme === 'light' || savedTheme === 'dark'
    ? savedTheme
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'

const environment = new AppEnvironment({
  database: new TraderSuiteDatabase(),
  registry: AppEnvironment.makeDefaultRegistry(),
  preferences: new LocalStorageKeyValueStore(),
  // A crawler indexes the Russian site, so it gets the Russian default exchange (MOEX) too.
  languageTag: isCrawler(navigator.userAgent) ? 'ru-RU' : navigator.language,
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App environment={environment} />
  </StrictMode>,
)
