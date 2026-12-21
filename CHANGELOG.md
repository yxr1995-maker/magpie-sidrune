# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-21

### Added

- Sidrune AI 独立 Magpie 插件：原生访问凭证登录（API key + 网页 refresh token）。
- 原生 `auth.checkin` 自动签到：每日签到、免费抽奖逐次抽、限时抽奖免费参与、福利余额满足门槛时 1:1 兑换为账户余额。
- 全分组建 key 脚本 `scripts/create-group-keys.mjs`。
- 模型列表登录后从 `/v1/models` 实时拉取。
- 单元测试（mock fetch）、CI 与 tag 发布工作流。

[Unreleased]: https://github.com/yxr1995-maker/magpie-sidrune/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yxr1995-maker/magpie-sidrune/releases/tag/v0.1.0
