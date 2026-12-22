// Sidrune AI (cn.sidrune.ai) provider + welfare check-in.
//
// Credential model: inference API key is the account key; the web refresh
// token lives in auth metadata and is only sent to cn.sidrune.ai panel APIs.
// Rotated refresh tokens are kept in memory for the process lifetime; if the
// site rotates on every refresh, re-paste a fresh token when check-in starts
// failing with 登录已失效.
//
// Welfare/lottery paths verified 2026-12-23 against the cn.sidrune.ai
// frontend bundle (welfare chunk) source: /welfare/profile|checkin|draw|
// packages, /welfare/exchange/balance|package|unlock, /welfare/records,
// /lottery/activities|next|history|rounds/{id}[/register]. All under
// /api/v1 with Authorization: Bearer. Response fields still parsed
// tolerantly (bundle confirms paths, not every field name).
import { object, amount, pick, pickAmount, pickBool, requestJSON, modelRows, fetchModels } from "./util.mjs";

import { SIDRUNE } from "./sidrune-const.mjs";
import { ensureGroupKeys, groupModels } from "./groups.mjs";
export { SIDRUNE };
export const PATHS = {
  refresh: ["api/v1/auth/refresh"],
  me: ["api/v1/auth/me"],
  status: ["api/v1/welfare/profile"],
  checkin: ["api/v1/welfare/checkin"],
  draw: ["api/v1/welfare/draw"],
  packages: ["api/v1/welfare/packages"],
  exchange: ["api/v1/welfare/exchange/balance"],
  exchangePackage: ["api/v1/welfare/exchange/package"],
  exchangeUnlock: ["api/v1/welfare/exchange/unlock"],
  records: ["api/v1/welfare/records"],
  lotteryActivities: ["api/v1/lottery/activities"],
  lotteryNext: ["api/v1/lottery/next"],
  lotteryHistory: ["api/v1/lottery/history"],
};
const lotteryRound = (id) => [`api/v1/lottery/rounds/${encodeURIComponent(id)}`];
const lotteryRegister = (id) => [`api/v1/lottery/rounds/${encodeURIComponent(id)}/register`];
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
export function panelClient({ session, fetchImpl = globalThis.fetch } = {}) {
  let refreshAttempted = false;
  const request = async (path, method = "GET", body, authenticate = true) => {
    const headers = {};
    if (authenticate && session.accessToken) headers.authorization = `Bearer ${session.accessToken}`;
    const res = await requestJSON(fetchImpl, new URL(path, SIDRUNE.panel), { method, body, headers });
    const raw = object(res.payload?.data) ? res.payload.data
      : Array.isArray(res.payload?.data) ? { activities: res.payload.data }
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
    if (!session.accessToken && !refreshAttempted) await refresh();
    let res = await request(paths[0], method, body);
    if (res.status === 401 && !refreshAttempted && await refresh())
      res = await request(paths[0], method, body);
    for (let i = 1; i < paths.length && res.status === 404; i++)
      res = await request(paths[i], method, body);
    return res;
  };
  return { call, refresh };
}

export async function sidruneUsage({ session, fetchImpl = globalThis.fetch } = {}) {
  if (!session?.refreshToken)
    return { error: "请重新登录 Sidrune 并填写网页 refresh token，才能显示余额并自动签到", windows: [] };
  const { call } = panelClient({ session, fetchImpl });
  const [me, welfare] = await Promise.all([call(PATHS.me), call(PATHS.status)]);
  const windows = [], errors = [];
  let user = "";
  if (me.ok) {
    user = String(pick(me.data, "username", "name", "email") ?? "").trim();
    const balance = pickAmount(me.data, "balance", "available_balance", "credit", "quota", "amount");
    if (balance !== undefined) windows.push({
      name: "账户余额", balance, unit: "USD", aside: false,
      balanceText: `$${balance.toFixed(2)}`,
      display: `账户余额 $${balance.toFixed(2)}`,
    }); else errors.push("账户信息里没有余额字段");
  } else errors.push(failure("读取账户余额", me).message);
  if (welfare.ok) {
    const wb = pickAmount(welfare.data, "welfare_balance", "welfareBalance", "points", "welfare_points");
    const chances = pickAmount(welfare.data, "lottery_chances", "chances");
    if (wb !== undefined) windows.push({
      name: "福利余额", balance: wb, unit: "USD", aside: true,
      balanceText: `$${wb.toFixed(2)}`,
      display: `福利余额 $${wb.toFixed(2)}${chances !== undefined ? `；抽奖次数 ${chances}` : ""}`,
    });
  } else errors.push(failure("读取福利余额", welfare).message);
  if (!windows.length)
    return { error: errors.join("；") || "额度读取失败，请稍后重试", windows: [],
      ...(errors.some((e) => /失效|无权限/.test(e)) ? { signIn: "expired" } : {}) };
  return { plan: "Sidrune", ...(user ? { user } : {}),
    balance: windows[0].balanceText, windows };
}

export async function sidruneCheckin({ session, fetchImpl = globalThis.fetch } = {}) {
  if (!session?.refreshToken)
    return { outcome: "ineligible", message: "请重新登录 Sidrune 并填写网页 refresh token，才能自动签到" };
  const { call } = panelClient({ session, fetchImpl });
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
    const claim = await call(PATHS.checkin, "POST");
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
    const draw = await call(PATHS.draw, "POST");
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

  const list = await call(PATHS.lotteryActivities);
  if (list.ok) {
    const activities = pick(list.data, "activities", "list", "items", "events", "rounds");
    if (Array.isArray(activities)) {
      // Activities may nest rounds, or be rounds themselves.
      const rounds = activities.flatMap((entry) =>
        object(entry) && Array.isArray(entry.rounds) ? entry.rounds : [entry]);
      let joined = 0;
      for (const entry of rounds) {
        if (!object(entry)) continue;
        const id = pick(entry, "id", "round_id", "activity_id", "event_id");
        const state = String(pick(entry, "status", "state", "phase") ?? "").toLowerCase();
        const registering = state === "registering"
          || pickBool(entry, "registering", "can_register", "registration_open") === true;
        const registered = pickBool(entry, "registered", "is_registered", "has_registered", "joined") === true;
        if ((typeof id !== "string" && typeof id !== "number") || !registering || registered) continue;
        const join = await call(lotteryRegister(String(id)), "POST");
        if (!join.ok) { problem ??= failure("限时抽奖报名", join); break; }
        joined++; claimed = true;
        const prize = pickAmount(join.data, "prize_amount", "prize", "amount", "reward", "credit") ?? 0;
        credit += prize;
        welfareBalance = pickAmount(join.data, "welfare_balance", "welfareBalance") ?? welfareBalance + prize;
      }
      if (joined) notes.push(`限时抽奖报名 ${joined} 个`);
    }
  }

  const exchangeEligible = canExchange === true
    || (canExchange === undefined && totalSpend !== undefined && totalSpend > EXCHANGE_MIN_SPEND);
  if (welfareBalance > 0 && exchangeEligible) {
    const exchange = await call(PATHS.exchange, "POST", { amount: welfareBalance });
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
        label: "网页 refresh token（自动获取全部分组）",
        prompts: [
          { type: "password", key: "apiKey", message: "Sidrune API 密钥（sk-…，任一分组，可选；不填则登录后自动建全分组 key）" },
          { type: "password", key: "refreshToken", message: "网页 refresh token（登录后控制台 localStorage 的 refresh_token，签到/抽奖用）", validate: (v) => (v?.trim() ? undefined : "必填") },
        ],
        async authorize(inputs) {
          const apiKey = String(inputs?.apiKey ?? "").trim();
          const refreshToken = String(inputs?.refreshToken ?? "").trim();
          if (!refreshToken) return { type: "failed", error: "refresh token 必填" };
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
          const ensured = await ensureGroupKeys({ session, fetchImpl }).catch(() => ({ groups: [] }));
          const groupKeys = (ensured.groups ?? []).filter((g) => g.key)
            .map(({ id, name, rate, platform, slug, key }) => ({ id, name, rate, platform, slug, key }));
          const primary = apiKey || groupKeys.find((g) => /gpt/i.test(g.name))?.key || groupKeys[0]?.key;
          if (!primary) return { type: "failed", error: "登录成功但未能获取任何分组 key，请手动填一个 API key 重试" };
          return { type: "success", key: primary, metadata: { refreshToken, groupKeys } };
        },
      }],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth?.key) return {};
        return { baseURL: SIDRUNE.apiBase, apiKey: auth.key };
      },
      async usage(getAuth) {
        const auth = await getAuth();
        const refreshToken = auth?.metadata?.refreshToken;
        if (!refreshToken)
          return { error: "当前登录没有网页 refresh token（旧版手动填 key 登录）；移除供应商后重新登录、填 refresh token，即可显示余额并自动签到", windows: [] };
        return sidruneUsage({ session: sessionFor(refreshToken), fetchImpl });
      },
      async checkin(getAuth) {
        const auth = await getAuth();
        const refreshToken = auth?.metadata?.refreshToken;
        if (!refreshToken) return { outcome: "ineligible", message: "当前登录没有网页 refresh token（旧版手动填 key 登录）；移除供应商后重新登录、填 refresh token，即可自动签到" };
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
        const rows = ok && list?.length ? modelRows(list, { url: SIDRUNE.apiBase, npm: SIDRUNE.npm }) : { ...provider.models };
        const extra = await groupModels(auth.metadata?.groupKeys, { fetchImpl }).catch(() => []);
        return { ...rows, ...modelRows(extra, { url: SIDRUNE.apiBase, npm: SIDRUNE.npm }) };
      },
    },
  };
}
