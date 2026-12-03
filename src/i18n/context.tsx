import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import type { Copy, Lang } from "./copy";
import { EN } from "./en";
import { ZH } from "./zh";

const KEY = "hi-ai-lang";

type LanguageValue = {
  lang: Lang;
  copy: Copy;
  setLang: (lang: Lang) => void;
};

const LanguageContext = createContext<LanguageValue | null>(null);

function storedLang(): Lang | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === "en" || value === "zh" ? value : null;
  } catch {
    return null;
  }
}

export function detectLang(urlLang: string | null): Lang {
  if (urlLang === "en" || urlLang === "zh") return urlLang;
  const saved = storedLang();
  if (saved) return saved;
  if (typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "")) return "zh";
  return "en";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const lang = detectLang(params.get("lang"));
  const copy = lang === "en" ? EN : ZH;

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-Hans" : "en";
    try {
      localStorage.setItem(KEY, lang);
    } catch {
      /* private mode */
    }
    if (params.get("lang") === lang) return;
    const next = new URLSearchParams(params);
    next.set("lang", lang);
    setParams(next, { replace: true });
  }, [lang, params, setParams]);

  const value = useMemo<LanguageValue>(
    () => ({
      lang,
      copy,
      setLang(nextLang) {
        try {
          localStorage.setItem(KEY, nextLang);
        } catch {
          /* private mode */
        }
        const next = new URLSearchParams(params);
        next.set("lang", nextLang);
        setParams(next, { replace: true });
      },
    }),
    [lang, copy, params, setParams],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useI18n(): LanguageValue {
  const value = useContext(LanguageContext);
  if (!value) throw new Error("LanguageProvider missing");
  return value;
}

const VERTICAL_IDS: Record<string, Copy["verticals"][number]["id"]> = {
  AI: "AI",
  "AI 前沿": "AI",
  "AI Frontier": "AI",
  科技: "科技",
  "科技与产品": "科技",
  Tech: "科技",
  "Tech & Product": "科技",
  金融: "金融",
  "金融与宏观": "金融",
  Finance: "金融",
  "Finance & Macro": "金融",
  军事: "军事",
  "军事与地缘": "军事",
  "Defense & Geopolitics": "军事",
};

export function verticalLabel(copy: Copy, category: string): string {
  const id = VERTICAL_IDS[category];
  return copy.verticals.find((item) => item.id === id)?.label ?? category;
}
