import { test } from "node:test";
import assert from "node:assert/strict";
import { sidruneCheckin } from "../src/sidrune.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});

test("Sidrune checkin: sign-in, draw, limited, exchange", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url), method = init.method ?? "GET";
    calls.push(`${method} ${u}`);
    if (u.endsWith("api/v1/auth/refresh")) return json({ code: 0, data: { access_token: "at-1", refresh_token: "rt-2" } });
    if (u.endsWith("api/v1/welfare/profile"))
      return json({ code: 0, data: { checked_in: false, welfare_balance: 5, lottery_chances: 1, total_consumed: 100, streak: 3 } });
    if (u.endsWith("api/v1/welfare/checkin"))
      return json({ code: 0, data: { reward: 2, welfare_balance: 7, streak: 4 } });
    if (u.endsWith("api/v1/welfare/draw"))
      return json({ code: 0, data: { prize_amount: 1, welfare_balance: 8, lottery_chances: 0 } });
    if (u.endsWith("api/v1/lottery/activities"))
      return json({ code: 0, data: [{ id: "act1", rounds: [
        { id: "r1", status: "registering", registered: false },
        { id: "r2", status: "registering", registered: true },
        { id: "r3", status: "drawn", registered: false },
      ] }] });
    if (u.includes("lottery/rounds/r1/register"))
      return json({ code: 0, data: { prize_amount: 0.5, welfare_balance: 8.5 } });
    if (u.endsWith("api/v1/welfare/exchange/balance")) {
      assert.equal(JSON.parse(init.body).amount, 8.5);
      return json({ code: 0, data: { exchanged_amount: 8.5, welfare_balance: 0 } });
    }
    return json({ code: 404 }, 404);
  };
  const session = { refreshToken: "rt-1", accessToken: "" };
  const result = await sidruneCheckin({ session, fetchImpl });
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 3.5);
  assert.equal(result.streak, 4);
  assert.equal(session.refreshToken, "rt-2");
  assert.match(result.message, /已兑换为账户余额/);
});

test("Sidrune checkin: balance gate returns ineligible", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith("api/v1/auth/refresh")) return json({ code: 0, data: { access_token: "at" } });
    if (u.endsWith("api/v1/welfare/profile")) return json({ code: 0, data: { checked_in: false } });
    if (u.endsWith("api/v1/welfare/checkin")) return json({ message: "请先在本站发起一次 API 调用后再参与签到" }, 400);
    return json({}, 404);
  };
  const result = await sidruneCheckin({ session: { refreshToken: "rt", accessToken: "" }, fetchImpl });
  assert.equal(result.outcome, "ineligible");
});

import { sidruneUsage } from "../src/sidrune.mjs";
test("Sidrune usage: account + welfare balance windows", async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    const body = u.includes("auth/refresh") ? { code: 0, data: { access_token: "a" } }
      : u.includes("auth/me") ? { code: 0, data: { username: "eran", balance: 3.14 } }
      : { code: 0, data: { welfare_balance: 0.14, lottery_chances: 2 } };
    return { ok: true, status: 200, json: async () => body };
  };
  const r = await sidruneUsage({ session: { refreshToken: "r", accessToken: "" }, fetchImpl });
  assert.equal(r.balance, "$3.14");
  assert.equal(r.windows.length, 2);
  assert.match(r.windows[1].display, /福利余额 \$0\.14；抽奖次数 2/);
  const noToken = await sidruneUsage({ session: {}, fetchImpl });
  assert.match(noToken.error, /refresh token/);
});
