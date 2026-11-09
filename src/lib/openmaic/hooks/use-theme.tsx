'use client';

import { createContext, useContext, useEffect, useState, ReactNode } from 'react';

type Theme = 'light' | 'dark' | 'system';

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  resolvedTheme: 'light' | 'dark';
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

// Resource players may overlap. Restore the remaining player's theme (or the
// host page's original theme) when one closes, rather than leaking .dark into
// the light project workspace after client-side navigation.
const activeDocumentThemes = new Map<symbol, 'light' | 'dark'>();
let originalDocumentDark = false;

export function ThemeProvider({ children, fixedTheme }: { children: ReactNode; fixedTheme?: 'light' | 'dark' }) {
  const inherited = useContext(ThemeContext);
  // Student players share their classroom preference. Teacher surfaces own a
  // fixed theme without reading or changing the student's saved preference.
  return inherited && !fixedTheme
    ? children : <ThemeOwner fixedTheme={fixedTheme}>{children}</ThemeOwner>;
}

function ThemeOwner({ children, fixedTheme }: { children: ReactNode; fixedTheme?: 'light' | 'dark' }) {
  const [theme, setThemeState] = useState<Theme>('system');
  const [systemTheme, setSystemTheme] = useState<'light' | 'dark'>('light');

  const resolvedTheme = fixedTheme ?? (theme === 'system' ? systemTheme : theme);

  // Hydrate from localStorage after mount (avoids SSR mismatch)
  /* eslint-disable react-hooks/set-state-in-effect -- Hydration from localStorage must happen in effect */
  useEffect(() => {
    if (fixedTheme) return;
    try {
      const stored = localStorage.getItem('theme') as Theme | null;
      if (stored && ['light', 'dark', 'system'].includes(stored)) {
        setThemeState(stored);
      }
    } catch { /* Browser privacy settings can disable optional preference storage. */ }
    setSystemTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }, [fixedTheme]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Apply theme to document
  useEffect(() => {
    const root = document.documentElement;
    const owner = Symbol('openmaic-theme');
    if (!activeDocumentThemes.size) originalDocumentDark = root.classList.contains('dark');
    activeDocumentThemes.set(owner, resolvedTheme);
    root.classList.toggle('dark', resolvedTheme === 'dark');

    return () => {
      activeDocumentThemes.delete(owner);
      const remainingTheme = [...activeDocumentThemes.values()].at(-1);
      root.classList.toggle('dark', remainingTheme ? remainingTheme === 'dark' : originalDocumentDark);
    };
  }, [resolvedTheme]);

  // Listen to system theme changes
  useEffect(() => {
    if (fixedTheme) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      setSystemTheme(mediaQuery.matches ? 'dark' : 'light');
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, [fixedTheme]);

  // Save theme to localStorage
  const handleSetTheme = (newTheme: Theme) => {
    if (fixedTheme) return;
    setThemeState(newTheme);
    try { localStorage.setItem('theme', newTheme); } catch { /* The in-memory choice still applies. */ }
  };

  return (
    <ThemeContext.Provider value={{ theme: fixedTheme ?? theme, setTheme: handleSetTheme, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
}

export function useOptionalTheme() {
  return useContext(ThemeContext);
}
