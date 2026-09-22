# 澄见 ESG 离线运行时检查清单

> 用途：在没有 Express、PostgreSQL、模型 API 或云端连接时，验证 `/generate` 的关键输入链路、行业参考来源快照以及 HTML/PDF 导出入口。该清单只验证本地代码和 fixture，不产生数据库写入。

## 一、执行入口

在主线工作区执行：

```text
node --test remote-site-staging/tools/offline-generation-harness.test.mjs remote-site-staging/tools/offline-export-error.test.mjs
```

验收标准：测试全部通过。若 Node 不在系统 PATH，使用本机已配置的 Node 运行时替换 `node`。

## 二、离线 `/generate` 上下文检查

| 检查项 | 执行内容 | 通过标准 |
|---|---|---|
| 模板目录 | 读取 `chengjian-template.mjs` 的运行模板 | 目录为 192 项，能找到“创新驱动数据表” |
| 行业输入 | 组装 `industry=目标行业`、`referenceMode=reference`、披露项标题、指引、`l1/l2` | 行业值保留并传入参考检索 |
| 同业检索 | 使用本地 `reference-fallback-index.jsonl` 查询目标行业 | 无同业命中时进入相近行业查询 |
| 相近行业回退 | 显式配置 `adjacentIndustries=[相近行业]` | 命中 fixture 第 7 页，`reference_stage=adjacent_industry` |
| 来源码 | 检查页片段和快照 | `source_code=A`，不能被当作企业事实 |
| 来源页 | 检查 `source_page` | 包含 `report_source_id`、公司名和页码 7 |
| 回退计划 | 检查 `reference_fallback` | 选择 `adjacent_industry`，路线仍为“同业 → 相近行业 → 标准 → 模型建议” |

## 三、HTML/PDF 导出入口检查

| 检查项 | 检查位置 | 通过标准 |
|---|---|---|
| HTML 静态入口 | `remote-site-staging/src/server/server.mjs` | 存在静态资源入口和当前 `report-template.js` 缓存键 |
| 专业模板 | `remote-site-staging/outputs/report-template.js` | 版本为 case56，包含正式封面、目录、正文布局 |
| 字体 | `outputs/report-template.js` | 使用本地 `CJ Noto Sans SC` / `NotoSansSC-Regular.otf`，不依赖外部字体 URL |
| 打印版式 | `outputs/report-template.js` | 声明 A4 横向打印样式，长表支持续表 |
| 来源展示 | `outputs/report-template.js` | 保留 `renderCoverageTags` 和 `coverage-tags` 视觉标识 |
| Word 导出 | `src/routes/filing.mjs` | 导出异常通过 JSON 返回 `{ok:false,error}`，正式版质量闸门返回 409 和阻断项 |

## 四、无外部服务时的错误表现

1. 预览接口或报告数据接口无法连接时，前端不得显示空白预览；`app.js` 应显示：
   `报告服务暂不可用，请检查服务是否启动或网络连接。`
2. 服务返回非 JSON 时，前端应显示：
   `服务返回无效数据`。
3. Word 导出连接失败时，应沿用同一中文服务不可用提示；服务返回业务错误时显示后端 `error` 字段。
4. 后端导出或预览发生异常时，返回 JSON 错误，不把异常堆栈写入报告正文，不生成伪造的空白成功文件。

## 五、上线前需补做的真实服务检查

离线检查通过不等于云端已部署。服务恢复后，使用已授权测试账号逐项验证：

1. 进入报告填报页，选择一个行业并生成 `referenceMode=reference` 候选稿。
2. 检查生成记录的 `input_context.retrieved_context.raw_pdf_pages` 和 `reference_fallback`。
3. 确认同业页码、报告源 ID、来源码和“参考稿，需以企业真实资料复核”提示均保留。
4. 分别打开内部评审版和正式披露版预览；确认正式披露版质量闸门能展示阻断项。
5. 在有缺口时尝试打印/PDF和 Word 导出，确认界面给出缺口提示；完成复核后再做正式导出。

## 六、当前边界

- 该清单不修改数据库、不调用 MinerU、不调用模型 API，也不代表已完成商业模型训练。
- 标准要求和模型建议是回退计划层级，不是企业事实；相近行业页必须始终保留 `[A]` 来源码。
- 云端检查仍需单独确认依赖安装、数据库可用性、版本冻结和受控登录条件。
