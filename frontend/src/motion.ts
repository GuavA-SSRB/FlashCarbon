// 棋盤上僅有的兩個動畫：骰子滾動、棋子一格一格走。
// 鏈上狀態每秒輪詢一次，位置會直接跳到新格子；這裡只負責把「跳」補成「走」，不影響任何遊戲判斷。
import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./ui";

const STEP_MS = 140;
const ROLL_FRAMES = 9;
const ROLL_FRAME_MS = 70;
const DICE_MS = ROLL_FRAMES * ROLL_FRAME_MS; // 骰子滾完才開始走
const BOARD_SIZE = 24;

/// 棋子顯示的位置：往前走 1～12 格時逐格移動；倒退或跳很遠（例如被送到黑煙工廠）就直接到位
export function useWalkingPositions(targets: number[]): number[] {
  const [shown, setShown] = useState(targets);
  const key = targets.join(",");

  useEffect(() => {
    const walkable = (from: number | undefined, to: number) => {
      if (from === undefined) return false;
      const d = (to - from + BOARD_SIZE) % BOARD_SIZE;
      return d > 0 && d <= 12;
    };
    if (prefersReducedMotion()) {
      setShown(targets);
      return;
    }
    // 先把不需要走的棋子放到定位，等骰子停下來再開始走
    setShown((prev) => targets.map((t, i) => (walkable(prev[i], t) ? prev[i] : t)));
    let id: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      id = setInterval(() => {
        setShown((prev) => {
          const next = targets.map((t, i) => (walkable(prev[i], t) ? (prev[i] + 1) % BOARD_SIZE : t));
          if (next.every((v, i) => v === targets[i])) clearInterval(id);
          return next;
        });
      }, STEP_MS);
    }, DICE_MS);
    return () => {
      clearTimeout(start);
      clearInterval(id);
    };
  }, [key]); // targets 的內容由 key 代表

  return shown;
}

/// 骰子點數：key 換了（新的擲骰）時先亂跳一下再停在結果；key 用來分辨「別人剛好擲出一樣的點數」。
/// ready 是「遊戲紀錄已經載入」：剛打開頁面、紀錄第一次載入時的變化只是補上舊資料，直接顯示不播動畫
export function useRollingDice(
  d1: number,
  d2: number,
  rollKey: string,
  ready: boolean,
): { faces: [number, number]; rolling: boolean } {
  const [faces, setFaces] = useState<[number, number]>([d1, d2]);
  const [rolling, setRolling] = useState(false);
  const last = useRef(`${rollKey}|${d1},${d2}`);
  const wasReady = useRef(ready);

  useEffect(() => {
    const loading = !wasReady.current;
    wasReady.current = ready;
    const k = `${rollKey}|${d1},${d2}`;
    if (k === last.current) return;
    last.current = k;
    if (!d1 || loading || prefersReducedMotion()) {
      setFaces([d1, d2]);
      return;
    }
    setRolling(true);
    let n = 0;
    const roll = () => 1 + Math.floor(Math.random() * 6);
    const id = setInterval(() => {
      if (++n >= ROLL_FRAMES) {
        clearInterval(id);
        setFaces([d1, d2]);
        setRolling(false);
      } else {
        setFaces([roll(), roll()]);
      }
    }, ROLL_FRAME_MS);
    return () => {
      clearInterval(id);
      setFaces([d1, d2]);
      setRolling(false);
    };
  }, [d1, d2, rollKey, ready]);

  return { faces, rolling };
}
