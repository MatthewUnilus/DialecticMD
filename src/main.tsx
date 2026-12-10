import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AppwriteProvider } from '@appwrite.io/react'
import { Theme } from '@astryxdesign/core/theme'
import { appwriteConfig } from './lib/appwrite'
import '@astryxdesign/core/reset.css'
import '@astryxdesign/core/astryx.css'
import './admin-focus.css'
import App from './App.tsx'
import { defaultThemeSlug, themes } from './astryx-themes'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppwriteProvider
      endpoint={appwriteConfig.endpoint}
      projectId={appwriteConfig.projectId}
    >
      <Theme theme={themes[defaultThemeSlug]} mode="light">
        <App />
      </Theme>
    </AppwriteProvider>
  </StrictMode>,
)
