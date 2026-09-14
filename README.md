# HiESG“新建文本 / 新建管理表”内容 Agent

## 云端运行版本

云端正在运行的完整网站服务已同步到 [`cloud-runtime/`](cloud-runtime/)。该目录对应云端运行版本 `0.2.4-demo`，包含服务端、前端、快速演示、审批工作台、报告生成、数据表、训练审阅、审计脚本和离线测试。生产环境的密钥、运行环境文件、数据库和 `node_modules` 不进入仓库，部署时由运行环境单独注入。

### 网站快速演示

登录网站后选择“快速演示”，系统会建立独立的演示报告并只展示 6 个代表性披露项。按页面顶部的三步引导操作：下载演示资料、上传并确认企业主体、生成 6 项内容。内置资料位于 [`cloud-runtime/outputs/chengjian-esg-demo-company-profile.docx`](cloud-runtime/outputs/chengjian-esg-demo-company-profile.docx)，包含可供解析的企业边界、治理流程和年度数据。切换到“正式填报”后仍为完整 192 项，演示数据不会覆盖正式报告。

本仓库根目录的内容 Agent 与 `cloud-runtime/` 是两个边界清晰的运行单元：根目录保留原有的浏览器自动化与内容计划工具；云端网站服务以后以 `cloud-runtime/` 为同步和发布基准。具体同步范围、版本记录、界面清单和部署注意事项见 [`CLOUD_SYNC.md`](CLOUD_SYNC.md)、[`UI_SYNC.md`](UI_SYNC.md) 与 [`CHANGELOG.md`](CHANGELOG.md)。

本文件夹是一套独立、可审核、可断点续跑的 HiESG 内容自动化工具。它处理三类操作：

流程图上传支持扫描缓存复用、左侧栏目直达、系统文件选择器拦截、120 秒异步上传等待、页面保存与断点回读；同一流程图保存成功后不会重复上传。

右侧“批量图表”支持按页码范围一键生成并填报全部管理表，以及用 Responses API 读取扫描缓存中的网站正文、表格和填报指引，按每个披露项实际内容生成4–6步流程、本地渲染并批量上传流程图。生成结果与网站保存结果分别具有缓存和断点，已有图表自动跳过。详见 `批量图表一键填报Demo.md`。

右侧“API生成”支持按优秀案例风格重写正文：先保存企业事实库，再扫描优秀案例风格，最后用 `API一键重写/补齐全部正文` 同时生成 `replace_text` 和 `append_text` 计划。结果默认待审核，不会立即改网页。详见 `全量正文案例风格重写Demo.md`。

如果分批 API 生成已经完成、但还没有写入网页，可以直接用“合并已生成内容”把 `build/hiesg-text-chunks-*` 中的成功结果合并进 `hiesg-auto-plan.json`；确认后点“合并并直接填报”，软件会复用扫描缓存、校验、离线预演并按页保存，断点会自动跳过已保存成功的项目。

- `append_text`：在指定披露项中点击“新建文本”，追加一个段落；
- `replace_text`：仅当原文与生成草案时一致且目标只有一段正文时，替换模板化文字；执行前备份，保存后回读；
- `management_table`：点击“新建管理表”，创建指定行列、填写表名和全部单元格。
- `flowchart_upload`：将人工复核过的流程图 PNG 精确上传到指定披露项并保存。

工具默认处于预演模式。只有同时使用 `--apply --save`（PowerShell 中对应 `apply` 命令）时才会写入并点击“保存”。它没有提交、发布、删除报告或读取密码的功能。

## 文件说明

| 文件 | 用途 |
|---|---|
| `hiesg-content-agent.mjs` | 主程序：巡检、预演、创建文本/管理表、保存及回读校验 |
| `flowchart-generator.mjs` | 本地生成 1600×900 PNG 和可编辑 SVG，并创建待审核上传计划 |
| `api-chunk-plan-merger.mjs` | 将已分批 API 生成成功的正文片段合并为可审核、可直接填报的计划 |
| `hiesg-plan.json` | 执行计划和四个默认关闭的示例 |
| `hiesg-plan.schema.json` | 计划文件字段规范 |
| `hiesg.config.json` | 报告地址、超时和表格规模限制 |
| `run-agent.ps1` | Windows 快捷入口 |
| `管理表设计指南.md` | 何时建表、常用表型及资料口径 |
| `AGENT.md` | 交给 Codex/其他 Agent 使用时的工作规约 |

运行后还会生成：

- `hiesg-pages.json`：全部页面、栏目、披露项和当前文本/表格结构；
- `logs/`：预演或正式运行日志；
- `backups/`：正式执行前的目标页面快照；
- `hiesg-content-checkpoint.json`：已成功保存操作的断点记录；
- `API已生成内容直接填报清单.md`：从分批 API 结果合并出的复核清单；
- `.hiesg-profile/`：本机独立浏览器登录状态，严禁外发。

## 安装

需要 Windows、Node.js 20+ 和 Microsoft Edge。在 PowerShell 中运行：

```powershell
cd "本文件夹的完整路径"
npm install
.\run-agent.ps1 doctor
.\run-agent.ps1 validate
```

`install-gui.ps1` 会自动下载 Playwright Chromium。若只执行了 `npm install`，或看到“Executable doesn't exist / Please run npx playwright install”，再运行：

```powershell
npx playwright install chromium
```

如果提示缓存目录指向不存在的磁盘（例如 `E:\AppData_Local\ms-playwright`），请删除该断开的目录链接后重试；安装脚本随后会在当前用户的 `AppData\Local\ms-playwright` 中建立正常缓存。

## 推荐工作流

### API 多轮对话与生图

桌面软件的“API生成 → 对话与生图”支持 OpenAI 官方或外接兼容 Responses API，以及通过 `image_generation` 工具生成和继续修改 PNG。启用服务端存储时使用 `previous_response_id`；禁用时由本机维护对话历史并重新附带待修改图片。图片保存在 `api-generated-images/`，导入上传区后仍保持待审核状态。详见 `API对话与生图Demo.md` 和 `外接Responses-API配置说明.md`。

### 已生成 API 正文一键填报

适用于“API 内容已经生成好了，只想把这些内容写入 HiESG”的场景：

1. 打开 `HiESG-AutoFill.exe`，进入右侧“API生成”页签；
2. 页码范围选择要填报的页面，例如 `2–11`；
3. 点击“合并已生成内容”，查看 `API已生成内容直接填报清单.md`；
4. 确认没有兜底文本、占位词和不该出现的数据后，点击“合并并直接填报”。

命令行等价操作：

```powershell
npm run merge-api-chunks -- --approve
.\runtime\node.exe .\hiesg-content-agent.mjs validate --plan .\hiesg-auto-plan.json
.\runtime\node.exe .\hiesg-content-agent.mjs preflight --plan .\hiesg-auto-plan.json
.\runtime\node.exe .\hiesg-content-agent.mjs run --apply --save --plan .\hiesg-auto-plan.json --from-page 2 --to-page 11
```

这个流程不重新调用 API；只读取最近的 `build/hiesg-text-chunks-*` 目录。已经成功保存过的操作会被 `hiesg-content-checkpoint.json` 自动跳过。

### 只填报当前指定页

主界面的“④ 仅填报当前指定页”会把“指定/起始页”作为唯一目标，并将页码范围同时传给初稿生成器和网页执行器。它不会再生成一份只包含其他页的全量计划。对早期运行产生的通用占位正文，生成器会创建带 `expectedExistingText` 的 `replace_text` 操作；只有扫描缓存与网页正文完全一致时才替换，人工修改过的内容会安全停止。若当前页没有空白或可安全替换项，程序会记录无待执行项并正常结束。

### 图形化流程图（推荐）

打开 `HiESG-AutoFill.exe`，进入右侧“流程图”页签：

1. 选择报告页与披露项；
2. 需要根据网页内容自动生成时，点击“API根据网站内容生成流程图”，无需填写手工标题和步骤；
3. 手工绘图时才选择模板并修改标题和步骤；
4. 点击“生成 PNG/SVG 预览”，软件只在本机生成文件，不连接网站；
5. 检查预览图；
6. 点击“确认预览并上传到 HiESG”，再次确认目标后，程序执行唯一匹配、上传、保存和回读校验。

网站接受 GIF/JPG/JPEG/PNG/BMP，不接受 SVG。本工具上传 PNG，SVG 只作为可编辑源文件保存在 `flowcharts/`。发现目标披露项已有流程图时默认跳过，不重复添加。

### 演示版启动与真实工作流

双击 `start-demo.bat` 启动演示版。离线演示只播放本地流程；需要真正写入 HiESG 时点击“真实工作流”。它优先使用内置 `runtime/node.exe` 和有启用项的 `hiesg-auto-plan.json`，并按设置的页码范围执行。网页登录提示会显示“登录完成，继续”按钮；完成后自动化浏览器继续定位、填写、保存和回读，并保持在报告页。API 在线填写默认只生成待审核草案，确认后再点击“确认草案并写入网站”。

### 优秀案例参考生成

右侧“案例参考”页签可以读取当前披露项的优秀案例。案例中的表格经常是图片而非网页表格，程序会保存内部参考快照，再由 OpenAI 视觉模型提取抽象结构，生成原创流程图、管理表或“图+表”草案。

1. 选择报告页和披露项，点击“扫描当前优秀案例”；
2. 选择生成类型，点击“API分析并生成原创图表”；
3. 打开复核文件，逐项核对企业制度和事实；
4. 点击“确认复核并插入/上传”，程序对目标做唯一匹配、一次保存和回读校验。

案例原图只保存在 `case-references/` 供内部分析，不会直接上传。生成提示词明确禁止复制案例原图、原句、企业名称、Logo、配色组合和案例数据。所有草案初始均为待审核、未启用。

扫描完成后，也可以使用一键批处理：

```powershell
.\start-auto-fill.ps1 -FromPage 1 -ToPage 10
```

它会依次完成计划生成、校验、离线预演和逐页正式填报。运行日志写入 `auto-fill-console.log`；任一页面失败会立即停止，修复后重新运行相同命令即可利用断点续跑。

### 1. 先生成页面清单

```powershell
.\run-agent.ps1 inspect
```

首次运行会打开一个独立浏览器。请由你本人登录并进入目标报告填报页，然后回到 PowerShell 按回车。程序不读取账号、密码或验证码。

完成后打开 `hiesg-pages.json`，查找目标栏目和披露项，记录其 `pageIndex`。页面调整后应重新运行 `inspect`，不要继续使用旧页码。

### 2. 编辑执行计划

复制 `hiesg-plan.json` 中合适的示例，填写：

- `id`：唯一且稳定的英文或拼音标识；
- `enabled`：审核完成前保持 `false`；
- `pageIndex`：来自 `hiesg-pages.json`；
- `sectionContains`：栏目名称中的稳定片段；
- `disclosureItemContains`：披露项中的稳定片段；
- `reviewStatus`：正式执行前必须为 `已审核`；
- `evidence`：制度、台账、文件版本、页码或数据责任人；
- 文本操作填写 `content`；管理表填写 `title`、`headers` 和 `rows`。

正式启用项不得出现“请填写、请替换、待核验、待补充、TBD、TODO”等占位字样，否则程序拒绝执行。

编辑后可随时运行纯本地校验（不会打开浏览器）：

```powershell
.\run-agent.ps1 validate
```

### 3. 预演

```powershell
.\run-agent.ps1 plan
```

预演只验证：页码、栏目和披露项能否唯一匹配，不会新建任何内容，也不会保存。日志在 `logs/` 中；有 `error` 时不要正式执行。

### 4. 分批正式执行

建议一次处理 5–10 页：

```powershell
.\run-agent.ps1 apply -FromPage 20 -ToPage 29
```

正式执行的每一页采用以下流程：

1. 精确匹配栏目和披露项；
2. 创建文本或管理表；
3. 每个字段写入后立即回读；
4. 本页操作完成后点击一次“保存”；
5. 保存后再次核对正文或表格矩阵；
6. 通过后写入断点文件。

中断后重新运行相同命令即可续跑。不要在自动化运行期间同时手工修改同一报告。

## 计划示例

追加文本：

```json
{
  "id": "materiality_method_2026",
  "enabled": true,
  "pageIndex": 12,
  "sectionContains": "议题重要性评估",
  "disclosureItemContains": "评估流程",
  "type": "append_text",
  "content": "经审核的正式补充段落。",
  "reviewStatus": "已审核",
  "evidence": "《议题重要性评估记录》2026版，第3页",
  "notes": "补充现有正文，不覆盖原文。"
}
```

管理表：

```json
{
  "id": "esg_governance_roles_2026",
  "enabled": true,
  "pageIndex": 18,
  "sectionContains": "公司ESG治理安排",
  "disclosureItemContains": "治理架构",
  "type": "management_table",
  "title": "ESG治理职责分工",
  "headers": ["治理层级", "责任主体", "主要职责"],
  "rows": [
    ["董事会", "董事会", "审议经确认的ESG重大事项"],
    ["管理层", "经公司确认的责任主体", "组织落实经批准的ESG工作"]
  ],
  "reviewStatus": "已审核",
  "evidence": "《ESG管理制度》V1.0，第2章",
  "notes": "责任主体名称须与制度原文一致。"
}
```

以上仅说明结构，示例内容不能替代公司的正式资料。

## 安全限制

- 默认管理表限制为20行、10列、120个单元格；可在配置中调低，不建议调高。
- 表名最多200字，单元格最多500字，追加文本最多2000字。
- `evidence` 和 `notes` 只保存在本地计划，不会写入 HiESG。
- 工具不会自动推断数字、法律结论、认证状态、事故数量、罚款、收入、资产或员工人数。
- 运行后必须由业务、财务、人力、合规或相应数据责任人复核；自动化不能代替真实性审查。
- 不要分享 `.hiesg-profile`、Cookie、登录令牌或包含内部数据的运行日志。

## 常见问题

“匹配数量为0”：先重新运行 `inspect`，再核对页码和关键词。

“匹配数量大于1”：把 `disclosureItemContains` 写得更具体，确保只命中一个披露项。

“计划校验失败”：检查 `enabled`、`reviewStatus`、`evidence`、表格列数和占位文字。

页面升级后报错：停止正式执行，重新 `inspect` 和预演；不要直接反复保存。
