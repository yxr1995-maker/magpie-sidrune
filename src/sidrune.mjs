// Sidrune AI (cn.sidrune.ai) provider + welfare check-in.
//
// Credential model: inference API key is the account key; the web refresh
// token lives in auth metadata and is only sent to cn.sidrune.ai panel APIs.
// Rotated refresh tokens are kept in memory for the process lifetime; if the
// site rotates on every refresh, re-paste a fresh token when check-in starts
// failing with 登录已失效.
//
// UNVERIFIED ENDPOINTS: welfare paths are inferred from Sub2API panel
// conventions (same family as apikey.casa / keyruo). The account balance was
// $0 and check-in requires one successful API call first, so they have not
// been exercised live. Fallbacks are only tried on an explicit 404, so a
// POST that may have committed is never replayed. Verify against the browser
// network log once credit lands and trim PATHS to the real paths.
import { object, amount, pick, pickAmount, pickBool, requestJSON, modelRows, fetchModels } from "./util.mjs";

export const SIDRUNE = {
  id: "sidrune",
  name: "Sidrune AI",
  panel: "https://cn.sidrune.ai/",
  apiBase: "https://cn.sidrune.ai/v1",
  npm: "@ai-sdk/openai", // Responses protocol
  bootstrapModels: ["gpt-6.3-astra", "gpt-6.1-sol"],
};
export const PATHS = {
  refresh: ["api/v1/auth/refresh"],
  status: ["api/v1/welfare/status", "api/v1/welfare", "api/v1/user/welfare"],
  checkin: ["api/v1/welfare/checkin", "api/v1/redeem/checkin", "api/v1/user/checkin"],
  draw: ["api/v1/welfare/lottery/draw", "api/v1/welfare/draw", "api/v1/lottery/draw"],
  exchange: ["api/v1/welfare/exchange", "api/v1/welfare/redeem"],
  limitedList: ["api/v1/welfare/limited-lottery", "api/v1/welfare/events", "api/v1/welfare/limited"],
};
const limitedJoin = (id) => [
  `api/v1/welfare/limited-lottery/${encodeURIComponent(id)}/join`,
  `api/v1/welfare/limited-lottery/${encodeURIComponent(id)}/draw`,
  `api/v1/welfare/events/${encodeURIComponent(id)}/join`,
];
const MAX_DRAWS = 20;
const EXCHANGE_MIN_SPEND = 20; // welfare -> balance needs cumulative spend > 20 CNY

function flatten(data) {
  const merged = { ...data };
  for (const key of ["welfare", "checkin", "status", "user", "account"])
    if (object(data[key])) for (const [k, v] of Object.entries(data[key])) merged[k] ??= v;
  return merged;
}

function failure(stage, res) {
  if (res.status === 401 || res.status === 403)
    return { outcome: "failed", message: "Sidrune 登录已失效或无权限，请更新网页 refresh token" };
  const msg = typeof res.payload?.message === "string" ? res.payload.message : "";
  if (/已签到|already/i.test(msg)) return { outcome: "done", message: "今日已完成签到" };
  if (/API\s*调用|先.*调用/.test(msg))
    return { outcome: "ineligible", message: "Sidrune 签到前需先在本站成功发起一次 API 调用（余额需大于 0）" };
  return { outcome: "failed", message: `Sidrune ${stage}失败，请检查站点状态或稍后重试` };
}

// session: { refreshToken, accessToken } mutated in place on rotation.
export async function sidruneCheckin({ session, fetchImpl = globalThis.fetch } = {}) {
  if (!session?.refreshToken)
    return { outcome: "ineligible", message: "请在登录凭证里填写 Sidrune 网页 refresh token" };
  let refreshAttempted = false;

  const request = async (path, method = "GET", body, authenticate = true) => {
    const headers = {};
    if (authenticate && session.accessToken) headers.authorization = `Bearer ${session.accessToken}`;
    const res = await requestJSON(fetchImpl, new URL(path, SIDRUNE.panel), { method, body, headers });
    const raw = object(res.payload?.data) ? res.payload.data
      : object(res.payload) && res.payload.code === undefined ? res.payload : undefined;
    const codeOk = object(res.payload)
      && (res.payload.code === undefined || res.payload.code === 0 || res.payload.code === "0" || res.payload.code === "OK");
    return { status: res.status, ok: res.ok && codeOk, data: raw ? flatten(raw) : {}, payload: res.payload };
  };
  const refresh = async () => {
    refreshAttempted = true;
    const res = await request(PATHS.refresh[0], "POST", { refresh_token: session.refreshToken }, false);
    if (!res.ok || typeof res.data.access_token !== "string" || !res.data.access_token.trim()) return false;
    session.accessToken = res.data.access_token.trim();
    if (typeof res.data.refresh_token === "string" && res.data.refresh_token.trim())
      session.refreshToken = res.data.refresh_token.trim();
    return true;
  };
  const call = async (paths, method = "GET", body) => {
    let res = await request(paths[0], method, body);
    if (res.status === 401 && !refreshAttempted && await refresh())
      res = await request(paths[0], method, body);
    for (let i = 1; i < paths.length && res.status === 404; i++)
      res = await request(paths[i], method, body);
    return res;
  };

  if (!session.accessToken && !await refresh())
    return { outcome: "failed", message: "Sidrune refresh token 换取 access token 失败，请检查 refresh token" };

  const statusRes = await call(PATHS.status);
  if (!statusRes.ok) return failure("读取福利状态", statusRes);
  const status = statusRes.data;
  const checkedIn = pickBool(status, "checked_in", "checkedIn", "claimed_today", "today_checked_in", "signed_today");
  const canCheckin = pickBool(status, "can_checkin", "canCheckin", "checkin_available");
  let streak = pickAmount(status, "streak", "continuous_days", "consecutive_days", "checkin_streak", "total_count");
  let welfareBalance = pickAmount(status, "welfare_balance", "welfareBalance", "points", "welfare_points") ?? 0;
  let chances = pickAmount(status, "lottery_chances", "draw_chances", "remaining_draws", "chances", "available_tickets") ?? 0;
  const totalSpend = pickAmount(status, "total_consumed", "total_spent", "cumulative_consumption", "total_consume", "consumed_total");
  const canExchange = pickBool(status, "can_exchange", "exchangeable", "canExchange");

  const notes = [];
  let credit = 0, claimed = false, problem;

  if (checkedIn === true || (canCheckin === false && checkedIn !== false)) {
    notes.push("今日已完成签到");
  } else {
    const claim = await call(PATHS.checkin, "POST", {});
    if (!claim.ok) {
      const result = failure("签到", claim);
      if (result.outcome !== "done") return result;
      notes.push(result.message);
    } else {
      claimed = true;
      const reward = pickAmount(claim.data, "reward", "amount", "credit", "welfare_amount", "points") ?? 0;
      credit += reward;
      welfareBalance = pickAmount(claim.data, "welfare_balance", "welfareBalance") ?? welfareBalance + reward;
      chances = pickAmount(claim.data, "lottery_chances", "draw_chances", "remaining_draws", "chances") ?? chances;
      streak = pickAmount(claim.data, "streak", "continuous_days", "consecutive_days", "checkin_streak")
        ?? (streak !== undefined ? streak + 1 : undefined);
      notes.push(reward > 0 ? `签到成功，获得 $${reward.toFixed(2)} 福利余额` : "签到成功");
    }
  }

  let draws = 0;
  while (chances > 0 && draws < MAX_DRAWS) {
    const draw = await call(PATHS.draw, "POST", {});
    if (!draw.ok) { problem ??= failure("抽奖", draw); break; }
    draws++; claimed = true;
    const prize = pickAmount(draw.data, "prize_amount", "prize", "amount", "reward", "credit") ?? 0;
    credit += prize;
    welfareBalance = pickAmount(draw.data, "welfare_balance", "welfareBalance") ?? welfareBalance + prize;
    chances = pickAmount(draw.data, "lottery_chances", "draw_chances", "remaining_draws", "chances", "remaining") ?? chances - 1;
  }
  if (draws) notes.push(`免费抽奖 ${draws} 次`);
  if (chances > 0 && draws >= MAX_DRAWS)
    problem ??= { outcome: "failed", message: `达到单次 ${MAX_DRAWS} 次抽奖上限，剩余次数请稍后重试` };

  const list = await call(PATHS.limitedList);
  if (list.ok) {
    const activities = pick(list.data, "activities", "list", "items", "events");
    if (Array.isArray(activities)) {
      let joined = 0;
      for (const entry of activities) {
        if (!object(entry)) continue;
        const id = pick(entry, "id", "activity_id", "event_id");
        const free = pickBool(entry, "free", "free_join", "can_join_free") === true
          || (pickAmount(entry, "free_chances", "remaining_free", "free_remaining") ?? 0) > 0;
        const joinedAlready = pickBool(entry, "joined", "participated", "claimed") === true;
        const active = pickBool(entry, "active", "ongoing", "enabled") !== false;
        if ((typeof id !== "string" && typeof id !== "number") || !free || joinedAlready || !active) continue;
        const join = await call(limitedJoin(String(id)), "POST", {});
        if (!join.ok) { problem ??= failure("限时抽奖参与", join); break; }
        joined++; claimed = true;
        const prize = pickAmount(join.data, "prize_amount", "prize", "amount", "reward", "credit") ?? 0;
        credit += prize;
        welfareBalance = pickAmount(join.data, "welfare_balance", "welfareBalance") ?? welfareBalance + prize;
      }
      if (joined) notes.push(`限时抽奖参与 ${joined} 个`);
    }
  }

  const exchangeEligible = canExchange === true
    || (canExchange === undefined && totalSpend !== undefined && totalSpend > EXCHANGE_MIN_SPEND);
  if (welfareBalance > 0 && exchangeEligible) {
    const exchange = await call(PATHS.exchange, "POST", { amount: welfareBalance, type: "balance" });
    if (!exchange.ok) problem ??= failure("福利兑换", exchange);
    else {
      claimed = true;
      const exchanged = pickAmount(exchange.data, "exchanged_amount", "amount", "credit") ?? welfareBalance;
      notes.push(`福利余额 $${exchanged.toFixed(2)} 已兑换为账户余额`);
      welfareBalance = pickAmount(exchange.data, "welfare_balance", "welfareBalance") ?? 0;
    }
  } else if (welfareBalance > 0) {
    notes.push(`福利余额 $${welfareBalance.toFixed(2)} 待累计消费超过 ${EXCHANGE_MIN_SPEND} 元后兑换`);
  }

  if (problem) notes.push(problem.message);
  return {
    outcome: problem?.outcome ?? (claimed ? "claimed" : "done"),
    ...(credit > 0 ? { credit } : {}),
    ...(streak !== undefined ? { streak } : {}),
    message: `Sidrune：${notes.join("；")}。`,
  };
}

export function createSidrunePlugin({ fetchImpl = globalThis.fetch } = {}) {
  // Rotated panel session, keyed by the originally pasted refresh token.
  const sessions = new Map();
  const sessionFor = (refreshToken) => {
    if (!sessions.has(refreshToken)) sessions.set(refreshToken, { refreshToken, accessToken: "" });
    return sessions.get(refreshToken);
  };
  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[SIDRUNE.id] ??= {
        name: SIDRUNE.name, npm: SIDRUNE.npm, api: SIDRUNE.apiBase,
        models: modelRows(SIDRUNE.bootstrapModels.map((id) => ({ id })), { url: SIDRUNE.apiBase, npm: SIDRUNE.npm }),
      };
    },
    auth: {
      provider: SIDRUNE.id,
      methods: [{
        type: "api",
        label: "API key + 网页 refresh token",
        prompts: [
          { type: "password", key: "apiKey", message: "Sidrune API 密钥（sk-…，任一分组）", validate: (v) => (v?.trim() ? undefined : "必填") },
          { type: "password", key: "refreshToken", message: "网页 refresh token（登录后控制台 localStorage 的 refresh_token，签到/抽奖用）", validate: (v) => (v?.trim() ? undefined : "必填") },
        ],
        async authorize(inputs) {
          const apiKey = String(inputs?.apiKey ?? "").trim();
          const refreshToken = String(inputs?.refreshToken ?? "").trim();
          if (!apiKey || !refreshToken) return { type: "failed", error: "API key 和 refresh token 都必填" };
          const session = sessionFor(refreshToken);
          const probe = await requestJSON(fetchImpl, new URL(PATHS.refresh[0], SIDRUNE.panel), {
            method: "POST", body: { refresh_token: refreshToken },
          });
          const data = object(probe.payload?.data) ? probe.payload.data : probe.payload;
          if (!probe.ok || typeof data?.access_token !== "string")
            return { type: "failed", error: "refresh token 无效或已过期，请重新登录 cn.sidrune.ai 后再取" };
          session.accessToken = data.access_token;
          if (typeof data.refresh_token === "string" && data.refresh_token.trim())
            session.refreshToken = data.refresh_token.trim();
          return { type: "success", key: apiKey, metadata: { refreshToken } };
        },
      }],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth?.key) return {};
        return { baseURL: SIDRUNE.apiBase, apiKey: auth.key };
      },
      async checkin(getAuth) {
        const auth = await getAuth();
        const refreshToken = auth?.metadata?.refreshToken;
        if (!refreshToken) return { outcome: "ineligible", message: "请先登录 Sidrune（填 API key + 网页 refresh token）" };
        return sidruneCheckin({ session: sessionFor(refreshToken), fetchImpl });
      },
    },
    provider: {
      id: SIDRUNE.id,
      async models(provider, { auth } = {}) {
        if (!auth?.key) return provider.models;
        const { ok, list, status } = await fetchModels(fetchImpl, SIDRUNE.apiBase, auth.key);
        if (status === 401 || status === 403)
          throw Object.assign(new Error("Sidrune 拒绝了这份 API key，请重新登录"), { signIn: "expired" });
        if (!ok || !list?.length) return provider.models;
        return modelRows(list, { url: SIDRUNE.apiBase, npm: SIDRUNE.npm });
      },
    },
  };
}
