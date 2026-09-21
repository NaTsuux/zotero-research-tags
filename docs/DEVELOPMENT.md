# 开发与打包方案

## 是否需要编译

不编译 Zotero 本身。计划使用 TypeScript；Node.js 工具将其转译并打包为插件运行的 JavaScript，再把 manifest、bootstrap、代码、界面资源和已核验目录压缩为 .xpi。XPI 是插件交付包，不包含 Node.js 运行环境。

具体打包依赖在实现阶段选择并锁定。当前只初始化项目，不安装依赖，不产生空壳 XPI。

## 环境隔离

开发 profile 和 Zotero 数据目录都必须独立；仅换 profile 不足以保证不访问真实文献库。用少量合成文献验证，不开启账号同步。开发启动命令及扩展加载方式待 Zotero 10 实际验证后写入脚本。

## 版本管理

本地 Git 管理设计、代码、配置、测试、依赖锁文件和变更记录。当前不配置远端，不上传仓库。
提交按功能区分：初始化 → 插件生命周期 → 标签面板 → CCF → 联网辅助。
功能实现后使用语义版本，发布时创建 Git tag；构建产物放 dist/。

## 官方参考

以下是开发参考，不代表已验证 Zotero 10 兼容性。实际以本地安装和相应版本源码核验。

- https://www.zotero.org/support/dev/client_coding/plugin_development
- https://www.zotero.org/support/dev/zotero_7_for_developers
- https://www.zotero.org/support/dev/zotero_8_for_developers

## 实现前核验

manifest 的应用 ID 和兼容范围；bootstrap 生命周期；菜单/工具栏挂载；设置页；条目事务保存；Notifier 事件；密钥存储；禁用与卸载行为。
