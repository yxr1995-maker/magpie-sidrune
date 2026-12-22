# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.2] - 2026-12-23

### Added

- 原生 `auth.usage` 额度显示：账户余额（`GET /api/v1/auth/me`，bundle 核实路径）+ 福利余额与抽奖次数（`GET /api/v1/welfare/profile`），主窗口 `balanceText` 显示账户余额，修复供应商卡片「暂无额度数据」。

### Fixed

- 签到/额度在旧版手动填 key 登录（无 refresh token）时明确提示移除供应商后重新登录填 refresh token，不再静默无入口；面板请求客户端统一，401 自动刷新重试。

## [0.1.1] - 2026-12-23

### Added

- 登录后自动获取全部分组：列出分组、逐组复用已有 key 或创建 `magpie-<分组>` key，API key 改为可选（只填 refresh token 即可登录）。
- 各分组模型按 `<分组>/<模型>` 前缀暴露给 Magpie 路由，显示名带分组与倍率。

### Changed

- 福利接口收敛为实测真实路径（2026-12-23 对照 cn.sidrune.ai 前端 bundle welfare chunk 原文）：状态 `GET /api/v1/welfare/profile`、签到 `POST /api/v1/welfare/checkin`（无请求体）、抽奖 `POST /api/v1/welfare/draw`（无请求体）、兑换 `POST /api/v1/welfare/exchange/balance`，去掉全部推断候选路径。
- 限时抽奖改为 `GET /api/v1/lottery/activities` 找 registering 且未 registered 的轮次，`POST /api/v1/lottery/rounds/{id}/register` 报名。
- 分组 `GET /api/v1/groups/available` 与 key 列表 `GET /api/v1/keys` 已验证存在（401 对照 404），分组候选路径收敛为一条。

## [0.1.0] - 2026-12-21

### Added

- Sidrune AI 独立 Magpie 插件：原生访问凭证登录（API key + 网页 refresh token）。
- 原生 `auth.checkin` 自动签到：每日签到、免费抽奖逐次抽、限时抽奖免费参与、福利余额满足门槛时 1:1 兑换为账户余额。
- 全分组建 key 脚本 `scripts/create-group-keys.mjs`。
- 模型列表登录后从 `/v1/models` 实时拉取。
- 单元测试（mock fetch）、CI 与 tag 发布工作流。

[Unreleased]: https://github.com/yxr1995-maker/magpie-sidrune/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yxr1995-maker/magpie-sidrune/releases/tag/v0.1.0
