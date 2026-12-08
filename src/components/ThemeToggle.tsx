import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

type SchemePreference = 'light dark' | 'light' | 'dark';

function readStoredScheme(): SchemePreference {
  try {
    const val = localStorage.getItem('color-scheme');
    if (val === 'light' || val === 'dark') return val;
  } catch {
    // ignore storage errors
  }
  return 'light dark';
}

function getSystemIsDark(): boolean {
  if (typeof window === 'undefined') return true;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyScheme(pref: SchemePreference) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute('content', pref);
  }
  const resolvedDark = pref === 'dark' || (pref === 'light dark' && getSystemIsDark());
  document.documentElement.dataset.theme = resolvedDark ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', resolvedDark);
}

export function ThemeToggle() {
  const [pref, setPref] = useState<SchemePreference>(() => readStoredScheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemIsDark());

  useEffect(() => {
    applyScheme(pref);
  }, [pref, systemDark]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        setPref(readStoredScheme());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      mq.removeEventListener('change', onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const isCurrentlyDark = pref === 'dark' || (pref === 'light dark' && systemDark);

  const toggle = () => {
    const target = isCurrentlyDark ? 'light' : 'dark';
    const matchesSystem = (target === 'dark') === systemDark;
    try {
      if (matchesSystem) {
        localStorage.removeItem('color-scheme');
        setPref('light dark');
      } else {
        localStorage.setItem('color-scheme', target);
        setPref(target);
      }
    } catch {
      setPref(target);
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isCurrentlyDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={
        pref === 'light dark'
          ? `Theme: System (${systemDark ? 'Dark' : 'Light'}) — click to override`
          : `Theme: ${pref === 'dark' ? 'Dark' : 'Light'} — click to toggle`
      }
      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
    >
      {pref === 'light dark' ? (
        <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
      ) : isCurrentlyDark ? (
        <Moon className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Sun className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">
        {pref === 'light dark' ? 'Auto' : isCurrentlyDark ? 'Dark' : 'Light'}
      </span>
    </button>
  );
}
