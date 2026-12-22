// Login-time group discovery: list all groups, ensure one usable key per
// group (reuse existing, create only when missing), expose per-group models.
//
// Endpoint status (verified 2026-12-23): GET api/v1/groups/available and
// GET api/v1/keys exist on cn.sidrune.ai (401 with no auth vs 404 for bogus
// paths); welfare/lottery paths confirmed from the frontend bundle.
// POST api/v1/keys (create) follows Sub2API conventions, field names parsed
// tolerantly.
import { object, requestJSON, fetchModels } from "./util.mjs";
import { SIDRUNE } from "./sidrune-const.mjs";

export const GROUP_PATHS = {
  groups: ["api/v1/groups/available"],
  keys: ["api/v1/keys?page=1&page_size=100"],
  createKey: ["api/v1/keys"],
};

const listOf = (data) => Array.isArray(data) ? data
  : object(data) ? (data.items ?? data.list ?? data.groups ?? data.keys ?? data.records ?? []) : [];
const unwrap = (payload) => object(payload) && "data" in payload ? payload.data : payload;
const codeOk = (payload) => !object(payload) || payload.code === undefined
  || payload.code === 0 || payload.code === "0" || payload.code === "OK";

export const groupSlug = (name, i = 0) =>
  String(name).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-").replace(/^-+|-+$/g, "") || `group-${i}`;

async function panel(session, fetchImpl, path, method = "GET", body) {
  const res = await requestJSON(fetchImpl, new URL(path, SIDRUNE.panel), {
    method, body, headers: session.accessToken ? { authorization: `Bearer ${session.accessToken}` } : {},
  });
  return { status: res.status, ok: res.ok && codeOk(res.payload), data: unwrap(res.payload), payload: res.payload };
}

async function firstOk(session, fetchImpl, paths, method = "GET", body) {
  let res = await panel(session, fetchImpl, paths[0], method, body);
  for (let i = 1; i < paths.length && res.status === 404; i++)
    res = await panel(session, fetchImpl, paths[i], method, body);
  return res;
}

const keyValue = (k) => [k?.key, k?.api_key, k?.token].find((v) => typeof v === "string" && v.trim())?.trim();
const keyGroupId = (k) => k?.group_id ?? k?.group?.id ?? (Array.isArray(k?.group_ids) ? k.group_ids[0] : undefined);
const usable = (k) => keyValue(k) && !/disabled|inactive|revoked|expired/i.test(String(k?.status ?? "active"));

// Returns { groups: [{id,name,rate,platform,slug,key,created}], created, reused }
// or { error } — never throws, never logs key values.
export async function ensureGroupKeys({ session, fetchImpl = globalThis.fetch } = {}) {
  if (!session?.accessToken) return { error: "no-access-token", groups: [] };
  const groupsRes = await firstOk(session, fetchImpl, GROUP_PATHS.groups);
  if (!groupsRes.ok) return { error: `groups-http-${groupsRes.status}`, groups: [] };
  const rawGroups = listOf(groupsRes.data).filter(object);
  if (!rawGroups.length) return { error: "no-groups", groups: [] };

  const keysRes = await firstOk(session, fetchImpl, GROUP_PATHS.keys);
  const existing = keysRes.ok ? listOf(keysRes.data).filter(object) : [];

  const groups = [];
  let created = 0, reused = 0;
  for (const [i, g] of rawGroups.entries()) {
    const id = g.id ?? g.group_id;
    const name = String(g.name ?? g.group_name ?? `group-${i}`);
    const rate = g.rate ?? g.ratio ?? g.rate_multiplier ?? g.multiplier;
    const platform = String(g.platform ?? g.type ?? "").toLowerCase();
    const wantedName = `magpie-${name}`;
    let found = existing.find((k) => usable(k) && k.name === wantedName)
      ?? existing.find((k) => usable(k) && id !== undefined && String(keyGroupId(k)) === String(id));
    let wasCreated = false;
    if (!found && id !== undefined) {
      let res = await panel(session, fetchImpl, GROUP_PATHS.createKey[0], "POST", { name: wantedName, group_id: id });
      if (!res.ok && res.status === 400)
        res = await panel(session, fetchImpl, GROUP_PATHS.createKey[0], "POST", { name: wantedName, group_ids: [id] });
      if (res.ok && keyValue(res.data)) { found = res.data; wasCreated = true; }
    }
    if (found) { wasCreated ? created++ : reused++; }
    groups.push({
      id, name, rate, platform, slug: groupSlug(name, i),
      key: found ? keyValue(found) : undefined, created: wasCreated,
    });
  }
  return { groups, created, reused };
}

// Fetch /v1/models per group key; ids prefixed `<slug>/<model>` so Magpie
// routing can tell groups apart, display name carries group + rate.
export async function groupModels(groups, { fetchImpl = globalThis.fetch } = {}) {
  const rows = [];
  for (const g of groups ?? []) {
    if (!g.key) continue;
    const { ok, list } = await fetchModels(fetchImpl, SIDRUNE.apiBase, g.key);
    if (!ok || !list?.length) continue;
    for (const m of list) {
      if (typeof m?.id !== "string" || !m.id) continue;
      rows.push({
        id: `${g.slug}/${m.id}`,
        name: `${m.name || m.id} · ${g.name}${g.rate !== undefined ? ` ${g.rate}x` : ""}`,
      });
    }
  }
  return rows;
}
