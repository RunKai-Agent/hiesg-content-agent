# 报告计划：HiESG-AutoFill v8 技术文档

## Meta
- 类型：技术文档（架构 / 技术栈 / 实现逻辑）
- 主题：HiESG 智能填报助手（HiESG-AutoFill）项目全景技术说明，以 HiESG-AutoFill-v8.exe 为锚点
- 读者：接手维护或二次开发的工程师
- 语言：中文

## 设计系统
- Solid 技术文档风；bg #f6f7f9 / surface #fff / ink #1c2733 / muted #5b6b7c / rule #dde4ec / accent #0e7a67（ESG 青绿）/ accent2 #b3541e
- 中文系统字体栈 + JetBrains Mono（代码）；正文 15.5px / 1.78
- 左侧粘性目录 + 内容列 max-width 880px；h2 编号+底部强调线；h3 accent 色；表格斑马纹；深色代码块；callout 左边框

## 章节
1. 项目概览（定位、目标报告、四类操作、exe 版本链与 v8 溯源）
2. 总体架构（三层架构图、端到端数据流图）
3. 技术栈清单（GUI/引擎/AI/构建运行时 四块表格）
4. 目录结构与数据文件（目录树、JSON 文件表、config 字段表）
5. 核心引擎 hiesg-content-agent.mjs（CLI、配置、浏览器生命周期图、页面获取、导航、卡片定位、四类写入、保存回读、断点、关键时限表）
6. GUI 层（双入口、五步主流程、页签、密钥凭据库、QProcess 调度）
7. AI 生成模块（接口层、单项/批量图表、流程图渲染、模板提取、正文改写、案例参考、可行性分析、离线初稿）
8. 安全与风控（预演默认、溯源校验、占位词拦截、AGENT.md 红线、规模上限）
9. 打包与部署（install-gui.ps1 链路、PyInstaller 参数、入口表、npm scripts）
10. 端到端运行时序（单页循环图、退出码、日志产物）

## 视觉
| 图 | 类型 | 工具 |
|---|---|---|
| D1 三层架构 | flowchart TB | Mermaid |
| D2 端到端数据流 | flowchart LR | Mermaid |
| D3 浏览器生命周期 | flowchart TD | Mermaid |
| D4 单页填报循环 | flowchart TD | Mermaid |

无量化统计数据，不使用 ECharts；不使用生成图片（纯技术文档）。

## 事实来源
全部来自本会话对项目源码/文件的直接探索（3 个只读探索代理 + 主会话通读），无外部网络来源。
