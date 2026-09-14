# 云端运行版本同步说明

## 当前同步基准

- 同步日期：2026-09-14
- GitHub 代码发布提交：`a18fbfe`
- 云端发布目录：`fast-v5-table-split-20260914-a18fbfe`
- 云端运行单元：`hiesg-fast-v3`（公网 80 端口实际代理到该实例）
- GitHub 同步目录：`cloud-runtime/`
- 同步方式：从云端正在运行的当前目录制作源码快照后提交到 GitHub

## 已同步内容

`cloud-runtime/` 包含云端当前运行所需的以下源码和测试：

- `src/`：服务端路由、数据库访问、模型适配器、生成服务和审批逻辑
- `outputs/`：网站前端、审批工作台、报告预览和训练界面资源
- `tools/`：离线接口、生成质量、数据口径和训练闭环测试
- `audit/`：线上回归和持久化核查脚本
- `runtime-fixtures/`：离线测试所需的受控样例数据
- `package.json`、`package-lock.json`：云端运行单元自己的依赖清单

## 2026-09-13 发布记录

- 已将 GitHub `main` 的 `1a6044a` 发布到 `/opt/hiesg-fast-v3/releases/fast-v4-deepseek-flash-20260913-1a6044a`。
- 已完成依赖安装和数据库结构迁移；原运行目录已保留在 `/opt/hiesg-fast-v3/backups/current-before-deepseek-20260913`，可通过恢复 `current` 软链接回滚。
- 已在 `/etc/hiesg-fast-v3/runtime.env` 注入正文专用模型配置：DeepSeek Flash、Chat Completions 协议、关闭思考模式；密钥未进入源码、GitHub 或前端资源。
- 已重启 `hiesg-fast-v3` 并验证本地、公网 `/healthz` 均返回 200；真实 `draft` 和 `chat` 通道调用均成功。
- 公网首页已返回新的模型诊断资源 `model-runtime-diagnostic.css/js?v=20260913-01`。

## 2026-09-14 正文与数据表分离更新

- 修复模型生成的 Markdown 表格直接混入“填报正文”的问题。生成服务现在会识别有效表头、分隔行和数据行，正文只保留叙述段落。
- 解析出的统计表以结构化列和行随候选稿保存；候选稿被采用时，在同一数据库事务中自动写入当前披露项的“数据表”，避免正文成功而表格丢失。
- 支持一项生成多张表、无外侧竖线的 Markdown 表格、转义竖线以及自定义列名；表名优先采用模型给出的标题，否则使用当前披露项名称。
- 快速填写完成后会识别已自动填入的数据表，不再用空模板覆盖；进度日志会显示“数据表已自动创建并填写”。
- 新增正文/表格分离回归测试，并将其加入离线测试清单。本地和云端均通过 60 项测试。
- 公网缓存版本已更新为 `ux-v4.js?v=20260914-03` → `ux-v5.js?v=20260914-04`，确保浏览器不会继续使用修复前脚本。
- GitHub `main` 的代码提交 `a18fbfe` 已发布到 `/opt/hiesg-fast-v3/releases/fast-v5-table-split-20260914-a18fbfe`，`hiesg-fast-v3` 已重启并通过内网及公网健康检查。
- 上线后只读扫描发现 2 个历史披露项残留 Markdown 表格；确认原数据表仅有空模板、没有人工填入数值后，已在事务中迁移为 2 张结构化表（共 15 行），正文残留表格数复核为 0，审批状态保持 `pending_review`。

## 明确排除的内容

以下内容没有从云端带入 GitHub：

- 生产环境文件、模型密钥、数据库密码和 SSH 凭据
- PostgreSQL 数据库、企业上传资料、审批记录和用户数据
- `node_modules/`、日志、缓存、临时文件和运行态备份

生产环境配置必须通过云端的环境管理方式注入，不能把密钥写入代码或提交记录。

## 后续使用方式

以后涉及云端网站的代码修改，优先在 `cloud-runtime/` 内完成，并在提交前执行：

```powershell
cd cloud-runtime
npm ci
npm run preflight
npm run test:offline
```

通过核查后，再以 Git 提交号作为部署依据。部署完成后，应同时核对服务健康状态、首页资源版本和关键 API 回归结果。根目录原有 Agent 工具继续按原 README 使用，不与云端服务混用依赖。

## 当前线上状态

公网当前运行 `a18fbfe` 的代码内容；GitHub `main` 包含相同运行代码及本同步说明。生产密钥、数据库内容、企业上传资料和审批记录仍由云端独立保管，不进入 GitHub。

