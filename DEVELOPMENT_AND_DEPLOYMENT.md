# ESG 填报系统开发与发布规范

## 1. 基本原则

- GitHub `main` 是唯一正式代码源。
- 禁止直接修改京东云服务器上的业务代码。
- 禁止从本机通过 `scp`、`rsync` 或压缩包覆盖线上代码。
- 密钥、数据库、用户上传资料、日志与 `node_modules` 不得提交至 GitHub。
- 当前生产服务通过 `/opt/hiesg-fast-v3/current` 指向 GitHub `main` 的云端工作副本运行。

## 2. 团队成员开发流程

每次开始开发前：

```bash
git switch main
git pull --ff-only origin main
git switch -c feature/功能名称
```

完成修改后，在 `cloud-runtime/` 中执行与改动匹配的检查。最低要求：

```bash
npm run preflight
```

涉及服务端、登录、快速填报、模型调用或数据写入时，额外执行：

```bash
npm run test:offline
```

提交前检查范围与格式：

```bash
git status --short
git diff --check
```

只暂存本次修改涉及的文件：

```bash
git add -- 指定文件
git commit -m "feat: 功能说明"
git push origin feature/功能名称
```

经审查后合入 GitHub `main`。禁止强推、禁止重写 `main` 历史。

## 3. 云端发布流程

云端目录：

```text
/opt/hiesg-fast-v3/source-main/        GitHub main 的云端工作副本
/opt/hiesg-fast-v3/current              当前服务实际使用的目录软链接
/opt/hiesg-fast-v3/releases/            历史可回退版本
/etc/hiesg-fast-v3/runtime.env          密钥、数据库与服务版本配置
```

服务名称：`hiesg-fast-v3`。健康检查地址：`http://127.0.0.1:3001/healthz`。

团队成员将改动合入 GitHub `main` 后，在京东云 Web Terminal 执行：

```bash
cd /opt/hiesg-fast-v3/source-main
sudo -u hiesg git status
sudo -u hiesg git pull --ff-only origin main
cd cloud-runtime
sudo -u hiesg npm run preflight
systemctl restart hiesg-fast-v3
sleep 3
curl -fsS http://127.0.0.1:3001/healthz
```

`git pull --ff-only` 会拒绝云端存在未提交代码或历史分叉的情况，不会自动制造合并提交。出现该提示时，不得手工改云端代码；应先由代码负责人处理 GitHub 分支状态。

## 4. 依赖与数据库变更

仅当提交改动了 `cloud-runtime/package.json` 或 `cloud-runtime/package-lock.json` 时，在云端预检前执行：

```bash
cd /opt/hiesg-fast-v3/source-main/cloud-runtime
sudo -u hiesg npm ci --omit=dev
```

数据库变更必须在合并前说明迁移内容与回退影响。禁止删除生产表、字段或数据；优先新增字段、表和索引，保持新旧代码兼容。未经明确批准，不在普通前端或样式发布中执行数据库迁移。

## 5. 上线验收

健康检查返回 HTTP 200 且版本号正确后，至少核查：

1. 首页可打开；
2. 登录成功且不会跳回登录页；
3. 报告列表与披露项可加载；
4. 快速填报助手可显示；
5. 关键接口没有连续 401、404 或 500；
6. 管理端仍可访问；
7. 浏览器加载到新的 Logo、CSS 与 JavaScript 资源。

必要时检查服务日志：

```bash
journalctl -u hiesg-fast-v3 --since "10 minutes ago" --no-pager
```

## 6. 回退

当前生产服务由 `source-main` 工作副本直接运行，旧 release 仍保留作为紧急回退目标。若新版本导致服务异常，先恢复可用性：

```bash
ln -sfn /opt/hiesg-fast-v3/releases/session-auth-fix-20260920-689c68c /opt/hiesg-fast-v3/current
systemctl restart hiesg-fast-v3
sleep 3
curl -fsS http://127.0.0.1:3001/healthz
```

恢复服务后，再在 GitHub 使用 `git revert <提交号>` 产生反向提交并合入 `main`。禁止通过强推或改写 Git 历史回退。

## 7. 当前基线

- GitHub `main` 当前发布提交：`9cf7f6aabc6411d8f9a3f0ea7507c82c7e0bd97a`
- 云端健康版本：`0.2.24-9cf7f6a`
- 云端历史代码快照分支：`recovery/cloud-release-20260922-689c68c`

历史快照仅用于审计和差异比对，不得作为直接发布源。
