import { afterEach, expect, it } from "vitest";
import { BILLS, POOLS, SKILLS, SPECS, TILES } from "./board";
import { setLanguage, tr } from "./i18n";

afterEach(() => setLanguage("zh-Hant"));

it("切換語言會更新既有棋格與規則資料，保留棋格編號和價格", () => {
  const tiles = TILES.map(({ id, name, price }) => ({ id, name, price }));
  setLanguage("en");
  expect(TILES[1].name).toBe("Mangrove 1");
  expect(TILES[12].name).toBe("Forest Council");
  for (const item of [...TILES, ...POOLS, ...SKILLS, ...SPECS, ...BILLS]) {
    expect(item.name).not.toMatch(/\p{Script=Han}/u);
    if ("desc" in item) expect(item.desc).not.toMatch(/\p{Script=Han}/u);
  }
  setLanguage("zh-Hant");
  expect(TILES.map(({ id, name, price }) => ({ id, name, price }))).toEqual(tiles);
});

it("依語言調整參數順序，不把綽號裡的符號當成翻譯參數", () => {
  const message = () => tr("{0} 得到 {1} 松果", "{1} pinecones for {0}", "小安{1}$&", 123n);
  expect(message()).toBe("小安{1}$& 得到 123 松果");
  setLanguage("en");
  expect(message()).toBe("123 pinecones for 小安{1}$&");
});
