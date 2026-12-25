import { createContext, useCallback, useContext, useEffect, useState } from 'react'

export type Theme = 'light' | 'dark' | 'sepia'

interface ThemeContextValue {
  theme: Theme
  setTheme: (theme: Theme) => void
  cycleTheme: () => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

const STORAGE_KEY = 'admin_theme'
const THEMES: Theme[] = ['light', 'dark', 'sepia']

export const THEME_META_COLORS: Record<Theme, string> = {
  light: '#f9f8fc',
  dark: '#171923',
  sepia: '#f4efe6',
}

/**
 * 隐私模式 / 受限存储环境下安全的 Storage 读写封装，防止 SecurityError / QuotaExceededError 导致白屏。
 */
export const safeStorage = {
  getItem(key: string, area: 'local' | 'session' = 'local'): string | null {
    try {
      const store = area === 'session' ? window.sessionStorage : window.localStorage
      return store?.getItem(key) ?? null
    } catch {
      return null
    }
  },
  setItem(key: string, value: string, area: 'local' | 'session' = 'local'): boolean {
    try {
      const store = area === 'session' ? window.sessionStorage : window.localStorage
      store?.setItem(key, value)
      return true
    } catch {
      return false
    }
  },
  removeItem(key: string, area: 'local' | 'session' = 'local'): boolean {
    try {
      const store = area === 'session' ? window.sessionStorage : window.localStorage
      store?.removeItem(key)
      return true
    } catch {
      return false
    }
  },
}

function normalizeTheme(raw: string | null): Theme {
  if (raw === 'dark') return 'dark'
  if (raw === 'sepia' || raw === 'eyecare') return 'sepia'
  return 'light'
}

function getStoredTheme(): Theme {
  return normalizeTheme(safeStorage.getItem(STORAGE_KEY, 'local'))
}

function syncThemeColorMeta(theme: Theme) {
  if (typeof document === 'undefined' || !document.head) return
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
  }
  meta.setAttribute('content', THEME_META_COLORS[theme])
}

function applyThemeClass(theme: Theme) {
  if (typeof document === 'undefined') return
  const targets = [document.documentElement, document.body].filter(Boolean)
  for (const el of targets) {
    el.classList.remove('dark', 'sepia')
    if (theme !== 'light') {
      el.classList.add(theme)
    }
  }
  document.documentElement.dataset.theme = theme
  syncThemeColorMeta(theme)
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(getStoredTheme)

  useEffect(() => {
    applyThemeClass(theme)
  }, [theme])

  const setTheme = useCallback((newTheme: Theme) => {
    const normalized = normalizeTheme(newTheme)
    setThemeState(normalized)
    safeStorage.setItem(STORAGE_KEY, normalized, 'local')
    applyThemeClass(normalized)
  }, [])

  const cycleTheme = useCallback(() => {
    setThemeState((prev) => {
      const idx = THEMES.indexOf(prev)
      const next = THEMES[(idx + 1) % THEMES.length]
      safeStorage.setItem(STORAGE_KEY, next, 'local')
      applyThemeClass(next)
      return next
    })
  }, [])

  return (
    <ThemeContext.Provider value={{ theme, setTheme, cycleTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider')
  return ctx
}
