// 介面用的 SVG 圖示：同一套線條粗細（24×24、1.8 線寬、圓角），顏色跟著 currentColor，
// 取代原本大小風格不一的 emoji。半透明填色用 fill-opacity 做出雙色調。
import type { ReactNode } from "react";

const PATHS: Record<string, ReactNode> = {
  // ── 資源 ──
  chips: (
    // 松果：鱗片疊起來的卵形
    <>
      <path d="M12 3c3.6 0 6 3.6 6 8.2C18 16.6 15.4 21 12 21s-6-4.4-6-9.8C6 6.6 8.4 3 12 3Z" fill="currentColor" fillOpacity=".22" />
      <path d="M7 9.5c3 1.6 7 1.6 10 0M6.4 13.4c3.4 1.8 7.8 1.8 11.2 0M7.6 17.2c2.8 1.4 6 1.4 8.8 0M12 3v18" />
    </>
  ),
  carbon: (
    // 碳權葉片
    <>
      <path d="M5 19C5 10 10 5 20 4c-.4 9.6-5.4 15-15 15Z" fill="currentColor" fillOpacity=".22" />
      <path d="M5 19 14 10" />
    </>
  ),
  retired: (
    // 淨零進度：發芽
    <>
      <path d="M12 21v-9" />
      <path d="M12 12C12 8 9.5 5.5 5 5.5c0 4.2 2.6 6.5 7 6.5Z" fill="currentColor" fillOpacity=".22" />
      <path d="M12 14.5c0-3.6 2.4-6 7-6 0 3.9-2.6 6-7 6Z" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  smoke: (
    <>
      <path d="M7 18a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 17 8.6 4.2 4.2 0 0 1 17 18Z" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  clean: (
    <>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity=".18" />
      <path d="m8.3 12.3 2.5 2.5 5-5.3" />
    </>
  ),
  yield: (
    // 保護區產出：往下收進籃子
    <>
      <path d="M12 3v9m-3.5-3.5L12 12l3.5-3.5" />
      <path d="M4 14h16l-2 6H6Z" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  levy: (
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z" fill="currentColor" fillOpacity=".18" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  bot: (
    <>
      <rect x="5" y="8" width="14" height="11" rx="3" fill="currentColor" fillOpacity=".18" />
      <path d="M12 4v4M9.5 13h.01M14.5 13h.01" />
    </>
  ),
  crown: <path d="m4 8 4 4 4-7 4 7 4-4-2 11H6Z" fill="currentColor" fillOpacity=".22" />,
  bolt: <path d="M13 3 5 14h6l-1 7 8-11h-6Z" fill="currentColor" fillOpacity=".22" />,
  drop: <path d="M12 3c3.5 4.4 6 7.8 6 11a6 6 0 0 1-12 0c0-3.2 2.5-6.6 6-11Z" fill="currentColor" fillOpacity=".22" />,
  swap: <path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" />,
  dice: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="4" fill="currentColor" fillOpacity=".18" />
      <path d="M9 9h.01M15 15h.01M15 9h.01M9 15h.01" strokeWidth="2.6" />
    </>
  ),
  pause: <path d="M9 5v14M15 5v14" />,
  play: <path d="M7 4.5v15L19 12Z" fill="currentColor" fillOpacity=".22" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" fillOpacity=".22" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  timer: (
    <>
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 9v4l2.5 2M10 3h4" />
    </>
  ),
  // ── 遊戲紀錄 ──
  join: (
    <>
      <circle cx="10" cy="8" r="3.5" fill="currentColor" fillOpacity=".22" />
      <path d="M3.5 20c.6-3.6 3.2-5.6 6.5-5.6 1.4 0 2.6.3 3.6.9M18 14v6m-3-3h6" />
    </>
  ),
  land: (
    <>
      <path d="M6 21V4" />
      <path d="M6 4h11l-2.5 3.5L17 11H6Z" fill="currentColor" fillOpacity=".25" />
      <path d="M3 21h10" />
    </>
  ),
  takeover: (
    <>
      <path d="M4 20V10l6-5 6 5v10Z" fill="currentColor" fillOpacity=".2" />
      <path d="M14 15h7m-2.5-2.5L21 15l-2.5 2.5" />
    </>
  ),
  upgrade: (
    <>
      <path d="M12 20V6m-5 5 5-5 5 5" />
      <path d="M5 20h14" />
    </>
  ),
  away: <path d="M19 14.5A7.5 7.5 0 1 1 9.5 5a6 6 0 0 0 9.5 9.5Z" fill="currentColor" fillOpacity=".22" />,
  back: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </>
  ),
  done: <path d="m5 12.5 4.5 4.5L19 7" />,
  trophy: (
    <>
      <path d="M7 4h10v5a5 5 0 0 1-10 0Z" fill="currentColor" fillOpacity=".22" />
      <path d="M7 6H4c0 3 1.4 4.6 3.4 4.9M17 6h3c0 3-1.4 4.6-3.4 4.9M12 14v3m-4 3h8m-6-3h4" />
    </>
  ),
  flag: (
    <>
      <path d="M5 21V4" />
      <path d="M5 4h13v9H5" fill="currentColor" fillOpacity=".18" />
      <path d="M9.5 4v9M14 4v9M5 8.5h13" />
    </>
  ),
  skill: (
    <>
      <path d="m12 3 2.2 5.6L20 9.5l-4.4 3.8L17 19l-5-3-5 3 1.4-5.7L4 9.5l5.8-.9Z" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  rewind: (
    <>
      <path d="M11 6 4 12l7 6Z" fill="currentColor" fillOpacity=".22" />
      <path d="M20 6l-7 6 7 6Z" fill="currentColor" fillOpacity=".22" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" fillOpacity=".3" />
    </>
  ),
  eco: (
    <>
      <path d="M5 19C5 10 10 5 20 4c-.4 9.6-5.4 15-15 15Z" fill="currentColor" fillOpacity=".3" />
    </>
  ),
  commerce: (
    <>
      <path d="M5 20V9l7-5 7 5v11Z" fill="currentColor" fillOpacity=".3" />
      <path d="M10 20v-5h4v5" />
    </>
  ),

  // ── 地產色系 ──
  mangrove: (
    <>
      <path d="M12 4c3.3 0 6 2 6 4.6S15.3 12 12 12s-6-.8-6-3.4S8.7 4 12 4Z" fill="currentColor" fillOpacity=".25" />
      <path d="M12 12v4m0 0c-2 0-4 1.6-5 4m5-4c2 0 4 1.6 5 4m-5-4v4M3 20h18" />
    </>
  ),
  bamboo: (
    <>
      <path d="M8 3v18M15 3v18M8 8h.5M8 14h.5M15 6h.5M15 12h.5M15 18h.5" />
      <path d="M15 9c2-1.6 3.6-2 5-2-.6 1.6-2.4 2.6-5 2ZM8 11c-1.8-1.4-3.4-1.8-5-1.6.8 1.4 2.6 2 5 1.6Z" fill="currentColor" fillOpacity=".3" />
    </>
  ),
  wetland: (
    <>
      <path d="M8 16V7m4 9V4m4 12V8" />
      <path d="M12 4c-1 1.6-1 3.4 0 5 1-1.6 1-3.4 0-5Z" fill="currentColor" fillOpacity=".3" />
      <path d="M3 18c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0 3 1 4.5 0" />
    </>
  ),
  coral: (
    <>
      <path d="M12 21v-7m0 0-4-4V6m4 8 4-4V5m-8 5L5 8m11 2 3-2M8 6 6.5 4M16 5l1.5-2" />
      <path d="M7 21h10" />
    </>
  ),
  alpine: (
    <>
      <path d="m2 19 7-11 4 6 3-4 6 9Z" fill="currentColor" fillOpacity=".25" />
      <path d="m7.2 11 1.8 1.4 1.6-1.6" />
    </>
  ),
  rainforest: (
    <>
      <path d="M12 21V11" />
      <path d="M12 11c-5 0-8-2.2-8-6 4 0 8 1.8 8 6Zm0 0c5 0 8-2.2 8-6-4 0-8 1.8-8 6Z" fill="currentColor" fillOpacity=".25" />
      <path d="M7 14.5c0 1-.7 1.7-1.5 1.7S4 15.5 4 14.5c0-1 1.5-2.7 1.5-2.7S7 13.5 7 14.5Z" />
    </>
  ),

  // ── 特殊格 ──
  start: (
    <>
      <path d="M4 12h14m-5-5 5 5-5 5" />
      <path d="M20 5v14" />
    </>
  ),
  chance: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="3" fill="currentColor" fillOpacity=".18" />
      <path d="M9.6 9.4a2.4 2.4 0 1 1 3.4 2.2c-.6.3-1 .8-1 1.5v.4M12 17h.01" />
    </>
  ),
  factory: (
    <>
      <path d="M3 20V11l5 3v-3l5 3V5h4v15Z" fill="currentColor" fillOpacity=".22" />
      <path d="M17 5c0-1.2.9-2 2-2s2 .8 2 2" />
    </>
  ),
  council: (
    <>
      <path d="M3 9 12 4l9 5Z" fill="currentColor" fillOpacity=".25" />
      <path d="M5 9v8m4.7-8v8m4.6-8v8M19 9v8M3 20h18" />
    </>
  ),
  carbonTax: (
    <>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity=".18" />
      <path d="M14.8 9.2a3.6 3.6 0 1 0 0 5.6" />
    </>
  ),
};

export type IconName = keyof typeof PATHS;

/// 地產色系的圖示，順序和 board.ts 的 GROUPS 一致
export const GROUP_ICONS = ["mangrove", "bamboo", "wetland", "coral", "alpine", "rainforest"] as const;

export function Icon({ name, size = 18, className, title }: { name: IconName; size?: number; className?: string; title?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {title && <title>{title}</title>}
      {PATHS[name]}
    </svg>
  );
}
