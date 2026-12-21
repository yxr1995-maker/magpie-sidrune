#!/usr/bin/env node
/*
 * Sidrune AI 全分组建 key + 生成分组 key 清单（JSON）。
 *
 * 用法（在你自己的电脑上运行）：
 *   SIDRUNE_REFRESH_TOKEN=<cn.sidrune.ai 网页 refresh_token> node create-group-keys.mjs
 * 可选环境变量：
 *   SIDRUNE_BASE   面板地址，默认 https://cn.sidrune.ai（备用 https://cn2.sidrune.ai）
 *   SIDRUNE_OUT    输出文件，默认 ./sidrune-providers.json
 *   SIDRUNE_PREFIX key 名称前缀，默认 magpie-
 *
 * 行为：用 refresh token 换 access token → 拉全部分组 → 逐组建 key
 * （同名 key 已存在则跳过，复用已有 key 值）→ 输出分组 key 清单
 * 「JSON 源码」的 providers 配置。签到预设只挂第一个供应商，避免重复签到。
 *
 * 注意：分组/建 key 接口路径按 Sub2API 惯例推断，未经实测（账户余额
 * $0、$3 赠额未到账时写的）。脚本对每个动作依次尝试候选路径，只在
 * 404 时换下一条；全部失败会报出尝试过的路径，方便对照浏览器网络日志修正。
 * 输出文件含全部 key 和 refresh token，权限设为 600，不要外发、不要提交 git。
 */
import { writeFileSync, chmodSync } from "node:fs";

const BASE = (process.env.SIDRUNE_BASE || "https://cn.sidrune.ai").replace(/\/+$/, "");
const OUT = process.env.SIDRUNE_OUT || "./sidrune-providers.json";
const PREFIX = process.env.SIDRUNE_PREFIX || "magpie-";
const refreshToken = process.env.SIDRUNE_REFRESH_TOKEN;
if (!refreshToken) {
  console.error("缺少 SIDRUNE_REFRESH_TOKEN。登录 cn.sidrune.ai 后，在浏览器控制台运行 copy(localStorage.getItem('refresh_token')) 复制，再作为环境变量传入。不要把 token 发到聊天里。");
  process.exit(1);
}

// UNVERIFIED candidate paths (Sub2API conventions), tried in order on 404.
const PATHS = {
  refresh: ["/api/v1/auth/refresh"],
  groups: ["/api/v1/groups", "/api/v1/user/groups", "/api/v1/keys/groups", "/api/v1/group/list"],
  keys: ["/api/v1/keys", "/api/v1/api-keys", "/api/v1/user/keys"],
};
const mask = (value) => typeof value === "string" && value.length > 10 ? `${value.slice(0, 6)}…${value.slice(-4)}` : "…";
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const listOf = (data) => Array.isArray(data) ? data
  : object(data) ? (data.list ?? data.items ?? data.groups ?? data.keys ?? data.records ?? []) : [];

let accessToken = "";
async function raw(path, method = "GET", body) {
  const headers = { accept: "application/json" };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let parsed;
  try { parsed = await res.json(); } catch { /* ignore non-JSON */ }
  const data = object(parsed) && "data" in parsed ? parsed.data : parsed;
  const ok = res.ok && object(parsed) && (parsed.code === undefined || parsed.code === 0 || parsed.code === "0" || parsed.code === "OK");
  return { status: res.status, ok, data, message: object(parsed) && typeof parsed.message === "string" ? parsed.message : "" };
}
async function call(paths, method = "GET", body) {
  let res = await raw(paths[0], method, body);
  for (let i = 1; i < paths.length && res.status === 404; i++) res = await raw(paths[i], method, body);
  if (!res.ok) throw new Error(`${method} ${paths.join(" | ")} 失败（HTTP ${res.status}${res.message ? `：${res.message}` : ""}）。接口路径未经实测，请对照浏览器网络日志修正脚本顶部 PATHS。`);
  return res.data;
}

// 1. Refresh token -> access token.
const session = await call(PATHS.refresh, "POST", { refresh_token: refreshToken });
accessToken = session?.access_token;
if (!accessToken) { console.error("refresh token 换取 access token 失败，请重新登录 cn.sidrune.ai 后更新 SIDRUNE_REFRESH_TOKEN。"); process.exit(1); }
const rotatedRefresh = session.refresh_token || refreshToken;
if (session.refresh_token && session.refresh_token !== refreshToken)
  console.log("提示：refresh token 已轮换，新 token 已写入输出文件的第一个供应商 cred，旧环境变量下次可能失效。");

// 2. Groups + existing keys.
const groups = listOf(await call(PATHS.groups)).filter(object);
if (!groups.length) { console.error("未拉到任何分组，接口路径可能不对，见上方报错提示修正 PATHS.groups。"); process.exit(1); }
const existing = listOf(await call(PATHS.keys)).filter(object);
const existingByName = new Map(existing.map((k) => [k.name, k]));
console.log(`分组 ${groups.length} 个，已有 key ${existing.length} 把。`);

// 3. One key per group; skip same-name keys.
const slug = (name, i) => `sidrune-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || i}`;
const providers = {};
let first = true;
for (const [i, group] of groups.entries()) {
  const groupId = group.id ?? group.group_id;
  const groupName = group.name ?? group.group_name ?? `group-${i}`;
  const platform = String(group.platform ?? group.type ?? "").toLowerCase();
  const keyName = `${PREFIX}${groupName}`;
  let keyValue = existingByName.get(keyName)?.key ?? existingByName.get(keyName)?.api_key;
  if (keyValue) {
    console.log(`跳过 ${groupName}：同名 key 已存在（${mask(keyValue)}）`);
  } else {
    const created = await call(PATHS.keys, "POST", { name: keyName, group_id: groupId });
    keyValue = created?.key ?? created?.api_key ?? created?.token;
    if (!keyValue) { console.error(`分组 ${groupName} 建 key 成功但响应里没找到 key 值，字段名可能不同，请对照网络日志修正。`); process.exit(1); }
    console.log(`已建 ${groupName}（倍率 ${group.rate ?? group.ratio ?? "?"}x）：${mask(keyValue)}`);
  }
  const anthropic = /claude|anthropic/.test(platform) || /claude/i.test(groupName);
  const id = slug(groupName, i);
  providers[providers[id] ? `${id}-${i}` : id] = {
    name: `Sidrune ${groupName}`,
    protocol: anthropic ? "anthropic" : "responses",
    baseURL: anthropic ? BASE : `${BASE}/v1`,
    balance: "sub2api",
    key: first ? { key: keyValue, cred: rotatedRefresh } : keyValue,
    ...(first ? { checkin: { type: "preset", preset: "sidrune", timeoutMs: 30000 }, checkinCron: "5 0,12 * * *" } : {}),
  };
  first = false;
}

// 4. Write paste-ready config; secrets only in the file, masked on stdout.
writeFileSync(OUT, `${JSON.stringify({ providers }, null, 2)}\n`, { mode: 0o600 });
try { chmodSync(OUT, 0o600); } catch { /* Windows 等平台忽略 */ }
console.log(`\n完成：${Object.keys(providers).length} 个供应商已写入 ${OUT}（含密钥，勿外发）。`);
console.log("任选一个分组的 key 填进 magpie-gongyi 插件的 Sidrune 登录即可；其余 key 留作备用/分组切换。");
console.log("提醒：签到前需先用任意一个 key 成功调用一次（余额需大于 0）。");
