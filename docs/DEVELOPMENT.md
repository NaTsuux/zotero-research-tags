# 开发与打包

## 环境

本机：Zotero 10.0.3（Gecko 140）、Node.js 24.14.0、Python 3。

第一版采用原生 JavaScript，运行与打包没有 npm 依赖。无需编译 Zotero。

```sh
npm test
npm run build
```

构建会执行语法检查、逻辑测试和静态目录校验，再使用 Python 标准库生成可复现 ZIP/XPI 和 SHA-256。包内只包含 addon/ 的资源、core.js、main.js 和编译成 JavaScript 常量的 JSON 配置。测试代码、PDF、个人库、开发环境不进入 XPI。

## PDF 目录

提取不是日常构建步骤。首次提取或升级目录才需按 scripts/requirements-pdf.txt 安装 PyMuPDF，并执行 scripts/extract-ccf.py。已提取数据直接纳入版本控制。详见 data/ccf/README.md。

## 隔离测试

开发 profile 使用 `.dev/test-profile`，数据目录显式设置为 `.dev/test-data`；不登录 Zotero 账号、不同步正式库。二者都必须独立。

Linux 启动示例（先在该 profile 的 user.js 中指定下列数据目录）：

```js
user_pref("extensions.zotero.useDataDir", true);
user_pref("extensions.zotero.dataDir", "/absolute/project/path/.dev/test-data");
user_pref("extensions.zotero.sync.autoSync", false);
```

```sh
/path/to/zotero -no-remote -profile /absolute/project/path/.dev/test-profile -ZoteroDebugText
```

通过测试实例的插件管理器安装 dist/ 中的 XPI。无需修改全局插件签名、更新安全设置或正式 profile。

在测试实例的“工具 → 开发者 → Run JavaScript”中，分别载入 tests/zotero-smoke.js 与 tests/zotero-lifecycle.js。脚本有目录保护，第一段会创建合成论文并输出 smoke-results.json；等待完成后再运行第二段。通过 Services.scriptloader.loadSubScriptWithOptions 的 ignoreCache:true 加载，避免旧脚本缓存。生命周期测试会禁用、重新启用当前插件。

开发期可用 `.dev/auto-run.js` 串起 smoke → lifecycle → preferences-check（`.dev/preferences-check.js`），结果写入 `.dev/auto-run-results.json` 后退出 Zotero。smoke 会把 `metadata.auto` 设为 false，并桩化 `app.metadata.resolve`，因此整个自动流程离线、确定性；preferences-check 覆盖新设置页的元数据开关、来源与邮箱绑定，以及“标签选项”默认折叠。

例如（替换项目绝对路径）：

```js
Services.scriptloader.loadSubScriptWithOptions(
  "file:///absolute/project/path/tests/zotero-smoke.js",
  { target: { Zotero, Services, IOUtils, PathUtils, ChromeUtils, setTimeout }, ignoreCache: true }
);
```

`tests/zotero-metadata-publication.js` 是联网回归脚本，仅允许在 `.dev/test-data` 中运行：创建 arXiv 样例，加载当前元数据源码，检索 USENIX 正式版本并验证日期、页码、ISBN、写入和完整撤销。结果写入 `.dev/metadata-publication-results.json`；运行结束关闭该隔离实例。0.3.4 已通过真实 Zotero 10 的这项测试。

另需实机验证设置页开关、深色模式和 UI 滚动。Windows/macOS 尚未实测。

## Zotero 10 已验证细节

- manifest 必须提供 applications.zotero.id、strict_max_version 和 HTTPS update_url。没有线上发布地址时使用保留域名 research-tags.invalid 占位，新版手动安装。
- bootstrap 沙箱不能假定存在 console；日志走 Zotero.logError。
- 设置页脚本在内容插入前加载，不能顶层查找 DOM。脚本用 MutationObserver（并辅以捕获阶段 load 事件）等待 `#research-tags-groups` 出现后再初始化；设置值通过 `Zotero.Prefs` 读写，`preference` 属性仍用于原生复选框绑定。
- 标签变更通过 Zotero.DB.executeTransaction 与 item.save，交由 Zotero 通知和同步机制处理。
- 禁用时清理按钮、面板、右键菜单、快捷键、Notifier 和计时器；CCF 本地记录跨启停保留。
- 受管理标签可带 `#` 前缀；所有比较按 `core.stripDecor` 归一后的逻辑标签进行，写入时按当前开关形式落盘。
- 元数据补全复用 `Zotero.Translate.Search` + `setIdentifier({DOI|PMID|arXiv|ISBN})` + `translate({libraryID:false})`，不落库；标题检索用 `Zotero.HTTP.request`。Zotero 10 提供 `Zotero.Promise.delay` 与 `Zotero.Utilities.extractIdentifiers`；附件全文经 `attachment.attachmentText` 读取。
- 自动补全在串行队列之外运行（可能联网），完成后再进入队列跑 CCF，避免网络阻塞标签操作；自身写入通过 `app.suppress` 抑制 Notifier 回环。状态文件 schemaVersion 3 同时保存 CCF 记录与元数据来源/快照。
- 元数据补全有独立的工具栏按钮与面板（`research-tags-metadata-button` / `research-tags-metadata-panel`，Ctrl+Shift+M）；检索与写入异常记入 `app.metadata.errors`，在面板“错误输出”中可复制，便于用户回报与排查。

## 版本管理

代码、设计、配置、测试与锁文件纳入本地 Git；dist/、.dev/、用户文献与密钥忽略。当前没有远端仓库和自动发布服务。

参考：[Zotero 7 开发文档](https://www.zotero.org/support/dev/zotero_7_for_developers)、[Zotero 8 开发文档](https://www.zotero.org/support/dev/zotero_8_for_developers)。具体接口另外核验了本机 Zotero 10 的实现。
