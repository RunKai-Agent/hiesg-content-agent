# 服务器最优运行配置与扩容沉睡模块指南

本文档分为两部分：
1. **当前主机（2 核 2 GB · 40 GB SSD · 3 Mbps）最佳实践配置**：保证文件上传、文档解析、批量建号与 AI 填报在高稳定低内存下运行。
2. **扩容沉睡模块激活清单（Dormant Modules）**：后续升级为 **4 核 8 GB / 8 核 16 GB / 独立 GPU 节点** 后，无需重构代码，只需修改 `/etc/hiesg-fast-v3/runtime.env` 开关并重启服务即可立即释放性能。

---

## 一、当前 2 核 2 GB 主机最佳实践

### 1.1 文档扫描与信息提取分层架构（零算力占用 · 免费方案）

| 层级 | 触发时机 | 技术实现 | 本机资源占用 | 成本 |
| --- | --- | --- | --- | --- |
| **Tier 1：本地极速免费提取** | 每次上传 `.doc / .docx / .pdf` 后优先执行 | `.docx` 用 Python `zipfile+XML`；`.pdf` 用 `pypdf`；`.doc` 用 `antiword`（回退二进制文本抽取） | < 40 MB 内存，0.2~1 秒/份 | 免费 |
| **Tier 2：MinerU 免费云端高精度解析** | 当 Tier 1 提取不足（扫描件/图片 PDF/复杂表格）或用户点击「高精度重解」 | 优先走 MinerU v4 精准解析 API（需免费 Token，≤ 200 MB / 200 页，每日免费额度）；未配 Token 且 ≤ 10 MB 自动回退无 Token 的 Agent 轻量解析 API | 0 本机 CPU/GPU | 免费额度内 0 元 |
| **Tier 3：AI 归类与企业画像抽取** | 提取到纯文本后异步执行 | 调用已配置的轻量模型一次性输出 ESG 模块标签 + 企业全息 6 项字段（名称/地址/类型/规模/案例简介/获得奖项），异常时自动回退规则抽取 | 极低（I/O 等待） | 极低 |

> **队列防卡顿设计**：`client-dossier-service.mjs` 内置异步解析队列，默认 `FILE_PARSE_CONCURRENCY=1`（串行执行），避免多人同时上传时把 2 核 2 GB 内存打爆。

### 1.2 推荐的 `/etc/hiesg-fast-v3/runtime.env`（当前 2 核 2 GB）

```bash
# 1. 文档异步解析并发数（2核2G 严格保持 1）
FILE_PARSE_CONCURRENCY=1

# 2. MinerU 官方云端免费高精度解析（前往 https://mineru.net -> API管理 免费申请）
# 不配置时，10MB 以内文档自动走 MinerU 免费无 Token 轻量接口
MINERU_API_TOKEN=your_mineru_api_token_here
# 可选：pipeline（默认更快）或 vlm（版面更强）
MINERU_MODEL_VERSION=pipeline

# 3. 客户文件单文件限制（默认 30MB，适配 3Mbps 带宽）
CLIENT_FILE_MAX_MB=30

# 4. 数据库连接池与 AI 生成并发保护（2核2G 推荐保守值）
PG_POOL_MAX=10
HARNESS_MAX_CONCURRENT_RUNS=2
```

### 1.3 服务器配套基础检查（一次执行即可）

1. **安装轻量 `.doc` 解析器 `antiword`（仅约 500 KB，绝不装 LibreOffice）**：
   ```bash
   apt-get update && apt-get install -y antiword
   ```
2. **确保 Nginx 开启流式透传，避免大文件缓冲占用内存或报 413**：
   ```nginx
   # 在站点 location /api/ 或 server 块内确认：
   client_max_body_size 35m;
   proxy_request_buffering off;
   proxy_read_timeout 180s;
   ```
3. **检查磁盘空间与目录属主**：
   ```bash
   mkdir -p /opt/hiesg-fast-v3/current/runtime-data/client-files \
            /opt/hiesg-fast-v3/source-main/cloud-runtime/runtime-data/client-files
   chown -R hiesg:hiesg /opt/hiesg-fast-v3/current/runtime-data \
                        /opt/hiesg-fast-v3/source-main/cloud-runtime/runtime-data
   ```

---

## 二、后续服务器扩容「沉睡模块」清单（换机即开）

下列能力已在代码架构中预留环境变量入口或适配层，在当前 2 核 2 GB 主机下保持**休眠/保守态**；当服务器升级或新增对象存储/GPU 节点时，按场景取消注释对应配置并重启 `systemctl restart hiesg-fast-v3` 即可生效。

| 沉睡模块 | 适用扩容规格 | 环境变量开关（写入 `runtime.env`） | 激活后收益 | 代码入口 |
| --- | --- | --- | --- | --- |
| **1. 高并发文档解析队列** | 4 核 8 GB 及以上 | `FILE_PARSE_CONCURRENCY=4`（8核可设为 `6`） | 多客户同时上传数十份文档并行抽取、秒级入库 | `src/service/client-dossier-service.mjs` |
| **2. 自建本地 MinerU 服务** | 独享 GPU 节点（≥ 16GB 显存） | `DOC_OCR_PROVIDER=mineru_local`<br>`MINERU_LOCAL_ENDPOINT=http://127.0.0.1:8000` | 涉密/内网客户文档完全不出私网、不限页数与限流 | `src/service/client-dossier-service.mjs`（`extractWithMinerU` 已内置直连分支） |
| **3. 更高 AI 生成并发与连接池** | 4 核 8 GB / 8 核 16 GB | `PG_POOL_MAX=25`<br>`HARNESS_MAX_CONCURRENT_RUNS=8` | 多名员工同时为不同客户整本批量生成 ESG 报告无排队 | `src/db/pool.mjs`、`src/harness/filing-harness-service.mjs` |
| **4. 放大单文件体积上限** | 带宽 ≥ 20 Mbps + 磁盘 ≥ 100 GB | `CLIENT_FILE_MAX_MB=100`（同步调大 Nginx `client_max_body_size 110m;`） | 支持百兆高清设计版年报 PDF 直接归档 | `src/service/client-file-service.mjs` |
| **5. 对象存储 S3 / OSS 驱动（预留扩展）** | 文件总量 > 20 GB 或多机集群部署 | `CLIENT_STORAGE_DRIVER=s3`<br>`S3_BUCKET=...`<br>`S3_ENDPOINT=...`<br>`S3_ACCESS_KEY=...`<br>`S3_SECRET_KEY=...` | 客户资料与本机系统盘解耦，支持多节点横向扩展与 CDN 加速下载 | `src/service/client-file-service.mjs`（按 `storage_rel_path` 替换流读写层即可） |
| **6. PostgreSQL `pgvector` 语义混合检索（预留扩展）** | 4 核 8 GB + PostgreSQL 安装 `pgvector` 扩展 | `RETRIEVAL_MODE=hybrid_pgvector`<br>`EMBEDDING_MODEL=...` | 单客户上传上百份资料时，按语义精准召回跨文档证据片段 | `src/routes/filing.mjs`（`retrieveKnowledgeContext`） |

---

## 三、升级服务器后的标准切换步骤

1. **迁移数据库与客户资料目录**：
   - 使用 `pg_dump -Fc` 导出并恢复 PostgreSQL 数据库。
   - 使用 `rsync -avz` 完整拷贝 `/opt/hiesg-fast-v3/current/runtime-data/client-files/` 到新主机相同目录，并保持 `chown -R hiesg:hiesg`。
2. **启用对应沉睡模块**：
   - 编辑 `/etc/hiesg-fast-v3/runtime.env`，按上表开启 `FILE_PARSE_CONCURRENCY`、`PG_POOL_MAX`、`HARNESS_MAX_CONCURRENT_RUNS` 或 `DOC_OCR_PROVIDER=mineru_local`。
3. **验证与重启**：
   ```bash
   systemctl restart hiesg-fast-v3
   sleep 2
   curl -fsS http://127.0.0.1:3001/healthz
   ```
