import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

const KEY = "hi-ai-theme";

function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#111214" : "#FAF8F4");
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => storedTheme() ?? (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
  const [manual, setManual] = useState(() => storedTheme() !== null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (manual) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setTheme(media.matches ? "dark" : "light");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [manual]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode */
    }
    setManual(true);
    setTheme(next);
  }

  return { theme, toggleTheme, systemTheme };
}
