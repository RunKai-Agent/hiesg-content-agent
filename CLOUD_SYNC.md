# 云端运行版本同步说明

## 当前同步基准

- 同步日期：2026-09-12
- 云端服务版本：`cycle98-r63`
- 云端运行单元：`chengjian-esg-report-service`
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

本次同步只更新 GitHub，不修改云端正在运行的服务。云端此前的功能和配置保持不变；GitHub 新增的 `cloud-runtime/` 是线上代码的可追溯源码快照。

