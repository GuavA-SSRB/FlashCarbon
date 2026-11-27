// 執行 Foundry 指令（forge / anvil），並優先使用 ~/.foundry/bin 裡的執行檔。
// 原因：Windows 上如果裝了 Laravel Herd，PATH 裡的 `forge` 會指到 Laravel Forge CLI，而不是 Foundry。
// 用法：node scripts/foundry.mjs <forge|anvil> [參數...]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [tool, ...args] = process.argv.slice(2);
const exe = process.platform === "win32" ? `${tool}.exe` : tool;
const local = join(homedir(), ".foundry", "bin", exe);
const bin = existsSync(local) ? local : tool;

const cwd = tool === "forge" ? join(root, "contracts") : root;
const r = spawnSync(bin, args, { cwd, stdio: "inherit" });
process.exit(r.status ?? 1);
