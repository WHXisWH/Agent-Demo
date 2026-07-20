export type WorkbenchTheme = 'az' | 'indigo'

export const WORKBENCH_THEME_STORAGE_KEY = 'er-agent.theme'

export function readStoredWorkbenchTheme(): WorkbenchTheme {
  if (typeof window === 'undefined') return 'az'
  try {
    return window.localStorage.getItem(WORKBENCH_THEME_STORAGE_KEY) === 'indigo'
      ? 'indigo'
      : 'az'
  } catch {
    return 'az'
  }
}

export function persistWorkbenchTheme(theme: WorkbenchTheme): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WORKBENCH_THEME_STORAGE_KEY, theme)
  } catch {
    // Theme persistence is optional; the workbench remains usable without it.
  }
}

export function applyDocumentTheme(theme: WorkbenchTheme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
}
