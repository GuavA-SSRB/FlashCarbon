import { useSyncExternalStore } from "react";

type Language = "zh-Hant" | "en";
const key = "fc-language";
let language: Language = "zh-Hant";
try {
  if (sessionStorage.getItem(key) === "en") language = "en";
} catch {
  // 無法使用分頁儲存時仍可在本頁切換。
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const currentLanguage = () => language;
export const useLanguage = () => useSyncExternalStore(subscribe, currentLanguage);

export function setLanguage(next: Language) {
  language = next;
  try {
    sessionStorage.setItem(key, next);
  } catch {
    // 保留記憶體中的選擇。
  }
  listeners.forEach((notify) => notify());
}

/// 只在介面字串中替換位置參數，保留玩家綽號裡的特殊符號。
export function tr(zh: string, en: string, ...values: (string | bigint | number)[]): string {
  const message = language === "en" ? en : zh;
  return values.length ? message.replace(/\{(\d+)\}/g, (_, index) => String(values[index])) : message;
}

/// 已顯示的錯誤也要能即時切換語言。
export class LocalizedError extends Error {
  readonly translate: () => string;
  constructor(translate: () => string) {
    super(translate());
    this.translate = translate;
  }
}
