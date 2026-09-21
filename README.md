# Zotero Research Tags

Zotero 快速研究标签与 CCF 载体等级辅助标记插件。

当前阶段：设计与项目初始化。尚未实现或安装插件，尚未生成 XPI。

## 目标环境

本机检查日期：2026-09-21。
- Zotero 10.0.3，Gecko 140（读取本机 application.ini）。
- Node.js 24.14.0、npm 11.13.0、Git 2.43.0。
- 优先验证本机 Zotero 10；其他版本兼容性需单独测试，不预先承诺。

## 目录

- docs/DESIGN.md：功能与数据设计。
- docs/ROADMAP.md：开发步骤及验收标准。
- docs/DEVELOPMENT.md：构建、调试、打包方案。
- config/tag-presets.json：五类标签与扩展标签预设。
- src/：预留 TypeScript 源码目录。
- addon/：预留 manifest、bootstrap、样式、本地化等插件资源。
- data/ccf/：预留带版本及官方来源的 CCF 目录。
- scripts/：预留构建及目录校验脚本。
- tests/：预留标签逻辑和载体匹配测试。
- dist/：未来生成 XPI 的目录，忽略于 Git。

目前没有 package.json、依赖安装或可执行构建命令。进入实现阶段后选择并锁定依赖，再建立 npm run build / npm test。

预计交付：dist/zotero-research-tags-<版本>.xpi。

## 数据原则

标签保存为 Zotero 原生标签；通过 Zotero 接口修改，不直接操作 SQLite。
调试使用独立 profile 和数据目录，不连接正式账号同步。
不把个人数据库、论文、API 密钥、开发 profile 或外部请求日志放入 Git。
