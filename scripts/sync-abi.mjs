// 把 Foundry 編譯出來的 ABI 複製到前端，變成有型別的 TypeScript 常數
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const contracts = [
  ["MonopolyCore", "monopolyAbi"],
  ["CarbonToken", "carbonAbi"],
  ["GreenDAO", "daoAbi"],
];

let out = "// 此檔由 scripts/sync-abi.mjs 自動產生，請勿手動修改\n\n";
for (const [name, varName] of contracts) {
  const artifact = JSON.parse(readFileSync(join(root, "contracts", "out", `${name}.sol`, `${name}.json`), "utf8"));
  out += `export const ${varName} = ${JSON.stringify(artifact.abi, null, 2)} as const;\n\n`;
}
writeFileSync(join(root, "frontend", "src", "contracts", "abis.ts"), out);
console.log("ABI 已同步到 frontend/src/contracts/abis.ts");
