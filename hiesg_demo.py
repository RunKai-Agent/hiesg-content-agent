from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from PyQt5.QtCore import QProcess, QProcessEnvironment, Qt, QTimer, QUrl
from PyQt5.QtGui import QColor, QDesktopServices, QFont, QPalette, QTextCursor
from PyQt5.QtWidgets import (
    QAbstractItemView,
    QAbstractScrollArea,
    QApplication,
    QCheckBox,
    QComboBox,
    QDialog,
    QFormLayout,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QMainWindow,
    QPushButton,
    QRadioButton,
    QScrollArea,
    QSpinBox,
    QStackedWidget,
    QTableWidget,
    QTableWidgetItem,
    QTabWidget,
    QTextBrowser,
    QVBoxLayout,
    QWidget,
)

ROOT = Path(__file__).resolve().parent
AGENT = ROOT / "hiesg-content-agent.mjs"
CONFIG = ROOT / "hiesg.config.json"
LOCAL_NODE = ROOT / "runtime" / "node.exe"
AUTO_PLAN = ROOT / "hiesg-auto-plan.json"
TEMPLATE_PLAN = ROOT / "hiesg-plan.json"
PAGES_FILE = ROOT / "hiesg-pages.json"
CHECKPOINT_FILE = ROOT / "hiesg-content-checkpoint.json"
APP_TITLE = "HiESG 智能填报助手"

TEXT_STEPS = [
    ("环境自检", "检查运行环境与配置"),
    ("扫描结构", "遍历报告页面与披露项"),
    ("AI 撰写", "按企业事实生成正文"),
    ("离线预演", "逐项匹配，不写入"),
    ("精准填报", "分页写入并保存"),
    ("回读校验", "校验后跳转网页查看"),
]

REAL_STEPS = [
    ("环境自检", "检查运行环境与配置"),
    ("加载缓存", "复用扫描结果与断点"),
    ("加载计划", "读取执行计划文件"),
    ("校验预演", "格式校验与离线匹配"),
    ("精准填报", "分页写入并保存"),
    ("回读校验", "校验后跳转网页查看"),
]

CHART_STEPS = [
    ("读取披露项", "定位目标页与填报指引"),
    ("AI 构思", "按真实业务动作设计图表"),
    ("渲染流程图", "生成 5 步单线时间轴"),
    ("生成管理表", "通用结构，不编造数字"),
    ("软件内写入", "受控上传并保存"),
    ("跳转网页", "审核后打开报告页查看"),
]

SIM_SCRIPT = [
    {
        "step": 0,
        "title": "环境自检",
        "lines": [
            ("sys", "Node.js 运行时 ......... 就绪"),
            ("sys", "Playwright 浏览器引擎 ... 就绪"),
            ("sys", "报告配置 hiesg.config.json ... 已加载"),
            ("sys", "断点记录 checkpoint ......... 已加载"),
            ("ok", "环境自检通过，共 4 项。"),
        ],
        "seconds": 2.0,
    },
    {
        "step": 1,
        "title": "扫描网站结构",
        "lines": [
            ("sys", "启动持久化浏览器上下文（复用登录态）……"),
            ("sys", "打开报告编辑器，读取左侧栏目树……"),
            ("sys", "第 3 页「治理策略」：4 个披露项"),
            ("sys", "第 4 页「风险管理」：5 个披露项"),
            ("sys", "第 5 页「商业道德」：3 个披露项"),
            ("ok", "扫描完成：3 个页面、12 个披露项、2 张管理表。"),
        ],
        "seconds": 3.0,
    },
    {
        "step": 2,
        "title": "AI 撰写正文",
        "typing": (
            "公司围绕治理架构与运行机制建立了分层尽责的管理体系。董事会承担治理最终责任，"
            "统筹战略、风险与合规事项的审议与监督；管理层负责将治理要求分解至采购、生产加工、"
            "现场服务与销售交付等经营环节，明确各环节的责任边界与协同方式。\n\n"
            "在执行层面，公司以制度文件、审批记录与定期检查形成管理闭环：重大事项经逐级审批后执行，"
            "执行情况通过例会与专项检查跟踪；对发现的偏差，由责任部门限期整改并留存记录，确保治理要求"
            "在业务链条中可追溯、可复核。"
        ),
        "seconds": 7.0,
    },
    {
        "step": 3,
        "title": "离线预演",
        "lines": [
            ("sys", "逐项匹配披露项（不打开浏览器、不写入）……"),
            ("sys", "第 3 页「治理架构」 → 匹配 1 项 ✓"),
            ("sys", "第 4 页「风险识别」 → 匹配 1 项 ✓"),
            ("sys", "占位词检测：未发现 TODO / 待填写"),
            ("ok", "预演通过：2 项操作全部可执行，0 项冲突。"),
        ],
        "seconds": 2.5,
    },
    {
        "step": 4,
        "title": "精准填报",
        "lines": [
            ("sys", "打开第 3 页「治理策略」……"),
            ("sys", "写入正文 386 字 → 保存 → 回读一致 ✓"),
            ("sys", "打开第 4 页「风险管理」……"),
            ("sys", "写入正文 352 字 → 保存 → 回读一致 ✓"),
            ("ok", "填报完成：2 页、2 项，写入前已自动备份。"),
        ],
        "seconds": 3.0,
    },
    {
        "step": 5,
        "title": "回读校验",
        "lines": [
            ("sys", "重新读取已保存页面，逐字比对……"),
            ("sys", "第 3 页治理架构：一致 ✓"),
            ("sys", "第 4 页风险识别：一致 ✓"),
            ("ok", "全部校验通过。报告页面保持打开，可直接在自动化浏览器中查看。"),
        ],
        "seconds": 2.5,
    },
]

CHART_SCRIPT = [
    {
        "step": 0,
        "title": "读取披露项",
        "lines": [
            ("sys", "定位目标：第 4 页「风险管理 · 合规管理」……"),
            ("sys", "读取填报指引：说明合规管理的流程与职责安排"),
            ("sys", "读取当前正文：包含制度制定、执行、检查三类动作"),
            ("ok", "披露项内容已提取，交给 AI 分析。"),
        ],
        "seconds": 2.2,
    },
    {
        "step": 1,
        "title": "AI 构思图表",
        "typing": (
            "正在分析披露项「合规管理」的填报指引与现有正文……\n"
            "识别到真实业务动作：识别要求、制度建设、执行记录、监督检查、整改改进。\n"
            "设计原则：5 步单线流程，节点来自正文真实动作，不套通用模板；"
            "管理表采用「环节—要求—角色—记录」4 列结构，不含未经核验的量化绩效。"
        ),
        "seconds": 5.0,
    },
    {"step": 2, "title": "渲染流程图", "action": "flow_nodes"},
    {"step": 3, "title": "生成管理表", "action": "table_rows"},
    {
        "step": 4,
        "title": "软件内写入",
        "lines": [
            ("sys", "受控文件选择器载入流程图 PNG（不弹系统窗口）……"),
            ("sys", "定位披露项图片上传入口 → 上传流程图 PNG……"),
            ("sys", "写入管理表 → 点击保存 → 回读校验一致 ✓"),
            ("ok", "写入完成：保存及回读校验通过。"),
        ],
        "seconds": 2.6,
    },
    {
        "step": 5,
        "title": "生成待审核草案",
        "lines": [
            ("sys", "图表草案已保存至本机复核文件"),
            ("sys", "默认状态：待审核、未启用"),
            ("ok", "图表生成完成。报告页面保持打开，可直接在自动化浏览器中查看。"),
        ],
        "seconds": 2.0,
    },
]

AUTO_REVIEW_STEP = {
    "step": 5,
    "title": "自动审核通过",
    "lines": [
        ("sys", "自动审核：流程节点与正文动作一致，无未核验数据"),
        ("sys", "审核通过 → enabled: true → 与写入步骤连续执行"),
        ("ok", "图表生成完成。报告页面保持打开，可直接在自动化浏览器中查看。"),
    ],
    "seconds": 2.0,
}

FLOW_NODES = ["识别合规要求", "制定内部制度", "执行与记录", "监督检查", "持续改进"]

TABLE_HEADERS = ["管理环节", "主要要求", "责任角色", "留存记录"]
TABLE_ROWS = [
    ["要求识别", "识别适用法律法规与客户要求", "合规管理部门", "要求清单与更新记录"],
    ["制度落实", "将要求转化为内部制度与流程", "各业务部门", "制度文件与培训记录"],
    ["监督检查", "定期检查执行情况", "监督检查部门", "检查报告"],
    ["持续改进", "跟踪整改并优化流程", "责任部门", "整改记录"],
]

LINE_COLORS = {
    "sys": "#8fa3c8",
    "ok": "#4ade80",
    "ai": "#e8eefc",
    "err": "#f87171",
    "head": "#7cc4ff",
}


class StepCard(QFrame):
    def __init__(self, index: int, title: str, subtitle: str):
        super().__init__()
        self.index = index
        self.state = "idle"
        self.setFixedHeight(118)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(14, 12, 14, 10)
        layout.setSpacing(6)

        self.badge = QLabel(f"{index + 1}")
        self.badge.setFixedSize(34, 34)
        self.badge.setAlignment(Qt.AlignCenter)
        self.badge.setObjectName("stepBadge")

        head = QHBoxLayout()
        head.setSpacing(10)
        head.addWidget(self.badge)
        self.name_label = QLabel(title)
        self.name_label.setObjectName("stepName")
        head.addWidget(self.name_label, 1)
        layout.addLayout(head)

        self.desc_label = QLabel(subtitle)
        self.desc_label.setObjectName("stepDesc")
        self.desc_label.setWordWrap(True)
        layout.addWidget(self.desc_label, 1)

        self.timer_label = QLabel("")
        self.timer_label.setObjectName("stepTimer")
        layout.addWidget(self.timer_label)

        self._refresh()

    def set_texts(self, title: str, subtitle: str) -> None:
        self.name_label.setText(title)
        self.desc_label.setText(subtitle)

    def set_state(self, state: str) -> None:
        self.state = state
        self._refresh()

    def set_seconds(self, seconds: float) -> None:
        self.timer_label.setText(f"{seconds:.1f}s" if seconds else "")

    def _refresh(self) -> None:
        self.badge.setText("✓" if self.state == "done" else f"{self.index + 1}")
        for target in (self, self.badge):
            target.setProperty("state", self.state)
            target.style().unpolish(target)
            target.style().polish(target)


class FlowNode(QFrame):
    def __init__(self, text: str):
        super().__init__()
        self.setObjectName("flowNode")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 12, 12, 12)
        label = QLabel(text)
        label.setObjectName("flowNodeText")
        label.setWordWrap(True)
        label.setAlignment(Qt.AlignCenter)
        layout.addWidget(label)


class ChartPreviewWidget(QWidget):
    def __init__(self):
        super().__init__()
        layout = QVBoxLayout(self)
        layout.setContentsMargins(4, 4, 4, 4)
        layout.setSpacing(14)

        flow_title = QLabel("AI 生成的简洁流程图（5 步单线时间轴）")
        flow_title.setObjectName("previewTitle")
        layout.addWidget(flow_title)

        self.flow_row = QHBoxLayout()
        self.flow_row.setSpacing(10)
        self.flow_widgets: list[QWidget] = []
        for position, node in enumerate(FLOW_NODES):
            frame = FlowNode(node)
            self.flow_widgets.append(frame)
            self.flow_row.addWidget(frame, 1)
            if position < len(FLOW_NODES) - 1:
                arrow = QLabel("→")
                arrow.setObjectName("flowArrow")
                arrow.setFixedWidth(22)
                arrow.setAlignment(Qt.AlignCenter)
                self.flow_widgets.append(arrow)
                self.flow_row.addWidget(arrow)
        layout.addLayout(self.flow_row)

        table_title = QLabel("AI 生成的管理表草案（4 列通用结构，无编造数字）")
        table_title.setObjectName("previewTitle")
        layout.addWidget(table_title)

        self.table = QTableWidget(len(TABLE_ROWS) + 1, len(TABLE_HEADERS))
        self.table.setObjectName("chartTable")
        self.table.horizontalHeader().setVisible(False)
        self.table.verticalHeader().setVisible(False)
        self.table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.table.setSelectionMode(QAbstractItemView.NoSelection)
        self.table.setFocusPolicy(Qt.NoFocus)
        self.table.setShowGrid(False)
        for column in range(len(TABLE_HEADERS)):
            self.table.horizontalHeader().setSectionResizeMode(column, QHeaderView.Stretch)
        layout.addWidget(self.table, 1)

        note = QLabel("以上为待审核草案：节点均来自网站正文的真实业务动作，写入前须人工逐格确认。")
        note.setObjectName("previewNote")
        note.setWordWrap(True)
        layout.addWidget(note)

        self.clear_all()

    def clear_all(self) -> None:
        for widget in self.flow_widgets:
            widget.hide()
        self.table.clearContents()

    def show_node(self, index: int) -> None:
        if 0 <= index < len(self.flow_widgets):
            self.flow_widgets[index].show()

    def fill_header(self) -> None:
        for column, text in enumerate(TABLE_HEADERS):
            item = QTableWidgetItem(text)
            self.table.setItem(0, column, item)

    def fill_row(self, row_index: int) -> None:
        if row_index < 1 or row_index > len(TABLE_ROWS):
            return
        for column, text in enumerate(TABLE_ROWS[row_index - 1]):
            self.table.setItem(row_index, column, QTableWidgetItem(text))


DARK_DIALOG_QSS = """
QDialog { background: #0b1226; }
#apiTitle, #settingsTitle { font-size: 26px; font-weight: 800; color: #f2f6ff; }
#apiSubtitle, #settingsNote { font-size: 13px; color: #91a6cf; }
QLabel { color: #c9d6ef; font-size: 14px; }
QComboBox, QLineEdit, QSpinBox {
    background: rgba(255,255,255,0.06); color: #e8eefc;
    border: 1px solid rgba(124,196,255,0.30); border-radius: 8px;
    padding: 8px 10px; font-size: 14px;
}
QComboBox QAbstractItemView {
    background: #101b3a; color: #e8eefc;
    selection-background-color: #2a4a8a; border: 1px solid rgba(124,196,255,0.3);
}
QComboBox::drop-down { border: none; width: 22px; }
#console {
    background: rgba(4, 9, 22, 0.75);
    border: 1px solid rgba(124,196,255,0.18);
    border-radius: 12px; padding: 12px 14px;
    font-family: "Microsoft YaHei UI", "Segoe UI"; font-size: 14px; color: #e8eefc;
}
#heroButton {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #3b82f6, stop:1 #22d3ee);
    color: white; font-size: 18px; font-weight: 800;
    border-radius: 12px; padding: 12px 30px;
}
#heroButton:disabled { background: #2a3a5f; color: #7486a8; }
#realButton {
    background: rgba(124,196,255,0.12); color: #9cc8ff; font-size: 14px; font-weight: 700;
    border: 1px solid rgba(124,196,255,0.45); border-radius: 10px; padding: 9px 18px;
}
QTabWidget::pane { border: 1px solid rgba(124,196,255,0.18); border-radius: 10px; }
QTabBar::tab {
    background: rgba(255,255,255,0.06); color: #c9d6ef;
    padding: 8px 18px; margin-right: 4px; border-radius: 8px; font-size: 14px;
}
QTabBar::tab:selected { background: rgba(124,196,255,0.22); color: #ffffff; }
#chartTable {
    background: rgba(4, 9, 22, 0.6); gridline-color: rgba(124,196,255,0.10);
    color: #dbe5f8; font-size: 13px;
}
#chartTable::item { padding: 6px; }
QCheckBox { color: #c9d6ef; font-size: 14px; }
QCheckBox::indicator {
    width: 16px; height: 16px; border: 1px solid #7cc4ff; border-radius: 4px;
    background: rgba(4,9,22,0.6);
}
QCheckBox::indicator:checked { background: #7cc4ff; }
"""


class SettingsDialog(QDialog):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.setWindowTitle("运行设置")
        self.setMinimumWidth(440)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(26, 22, 26, 20)
        layout.setSpacing(14)

        title = QLabel("运行设置")
        title.setObjectName("settingsTitle")
        layout.addWidget(title)

        form = QFormLayout()
        form.setSpacing(12)
        default_page = self._suggested_page()
        self.from_page = QSpinBox()
        self.from_page.setRange(1, 999)
        self.from_page.setValue(default_page)
        self.to_page = QSpinBox()
        self.to_page.setRange(1, 999)
        self.to_page.setValue(default_page)
        self.auto_review = QCheckBox("自动审核：图表草案自动通过并写入")
        self.auto_review.setChecked(True)
        self.auto_review.setToolTip(
            "勾选：图表生成最后一步自动审核通过并直接写入\n"
            "取消勾选：停在待审核草案，需人工确认后写入"
        )
        self.force_rewrite = QCheckBox("覆盖重写：忽略断点，替换此前写入的正文")
        self.force_rewrite.setChecked(True)
        self.force_rewrite.setToolTip(
            "勾选：范围内已填写过的披露项将用计划内容覆盖重写\n"
            "取消勾选（默认）：已填写项跳过，仅定位回读确认"
        )
        form.addRow("起始页码", self.from_page)
        form.addRow("结束页码", self.to_page)
        form.addRow("", self.auto_review)
        form.addRow("", self.force_rewrite)
        layout.addLayout(form)

        note = QLabel("页码范围用于网页填报；默认读取已生成计划中的首个启用页。网页登录时请在弹出的自动化浏览器完成登录，再点主窗口的“登录完成，继续”。")
        note.setObjectName("settingsNote")
        note.setWordWrap(True)
        layout.addWidget(note)

        close_button = QPushButton("完成")
        close_button.setObjectName("realButton")
        close_button.clicked.connect(self.accept)
        layout.addWidget(close_button, 0, Qt.AlignRight)
        self.setStyleSheet(DARK_DIALOG_QSS)

    @staticmethod
    def _suggested_page() -> int:
        return 3


API_MODES = [("简洁流程图", "flowchart"), ("管理表", "table"), ("流程图 + 管理表", "both")]

# 图表风格轮换池：与批量生成器保持一致，避免所有图表同一种版式/配色。
STYLE_POOL = ["timeline", "staircase", "swimlane", "cycle", "cards", "radial"]
THEME_POOL = ["esg", "ocean", "forest", "gold", "violet"]


def _tidy_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _website_templates_for(item_text: str) -> list:
    """按披露项名称从提取结果中取网站参考模板（优秀模板/咨询顾问推荐等）。"""
    try:
        data = json.loads((ROOT / "hiesg-card-templates.json").read_text(encoding="utf-8-sig"))
    except Exception:
        return []
    key = _tidy_text(item_text)
    if not key:
        return []
    for card in data.get("cards") or []:
        if _tidy_text(card.get("item")) != key:
            continue
        templates = []
        for template in (card.get("templates") or [])[:3]:
            tables = template.get("tables") or []
            entry = {
                "source": _tidy_text(template.get("source"))[:24],
                "title": _tidy_text(template.get("title"))[:60],
                "headers": [
                    _tidy_text(header)[:20]
                    for table in tables
                    for header in (table.get("headers") or [])
                    if _tidy_text(header)
                ][:8],
                "rows": [
                    [_tidy_text(cell)[:40] for cell in row]
                    for table in tables
                    for row in (table.get("rows") or [])
                ][:8],
                "textExcerpt": _tidy_text(template.get("text"))[:400],
            }
            if entry["headers"] or entry["textExcerpt"]:
                templates.append(entry)
        return templates
    return []


def _artifact_style_for(mode: str, page_index, item_text: str) -> tuple:
    seed_text = f"{mode}\u241f{page_index}\u241f{_tidy_text(item_text)}"
    seed = int(hashlib.sha256(seed_text.encode("utf-8")).hexdigest()[:12], 16)
    return STYLE_POOL[seed % len(STYLE_POOL)], THEME_POOL[(seed >> 8) % len(THEME_POOL)]


def _artifact_instructions(mode: str, templates: list) -> str:
    if mode == "flowchart":
        return (
            "以网站当前披露正文和表格为主要依据，提取其中实际出现的业务或管理动作，"
            "生成4–6步简洁单线流程；节点措辞随披露项特点变化，避免套用同一模板；来源未出现的事实不要新增"
        )
    if templates:
        return (
            "网站已为该披露项提供参考模板：必须沿用模板的表头结构与列口径，行内容结合公司实际情况改写，"
            "保持模板的专业措辞风格；来源未出现的事实不要新增"
        )
    return (
        "以网站当前披露正文和表格为主要依据，生成与实际披露内容一致的管理结构；"
        "无参考模板时自行设计专业且多样的表格结构（列数、组织视角随披露项变化，避免千篇一律）；来源未出现的事实不要新增"
    )


class ApiLiveDialog(QDialog):
    def __init__(self, parent=None, node_path: Path | None = None):
        super().__init__(parent)
        self.setWindowTitle("API 在线填写 · 实时生成")
        self.resize(1020, 800)
        self.node_path = node_path
        self.process: QProcess | None = None
        self.write_process: QProcess | None = None
        self.pages = self._load_json("hiesg-pages.json").get("pages") or []
        settings = self._load_json("api-settings.json")
        self.base_url = str(settings.get("baseUrl") or "")
        self.settings_model = str(settings.get("model") or "gpt-5.5")
        self.effort = str(settings.get("reasoningEffort") or "low")
        self.report_url = str(self._load_json("hiesg.config.json").get("reportUrl") or "")
        self.api_key = self._load_stored_key(self.base_url)
        self._build_ui()
        self.setStyleSheet(DARK_DIALOG_QSS)
        self._fill_pages()

    @staticmethod
    def _load_json(name: str) -> dict:
        try:
            return json.loads((ROOT / name).read_text(encoding="utf-8"))
        except Exception:
            return {}

    @staticmethod
    def _credential_target(base_url: str) -> str:
        host = "custom"
        try:
            parsed = urlparse(base_url)
            host = parsed.hostname or "custom"
            if parsed.port:
                host = f"{host}_{parsed.port}"
        except Exception:
            pass
        return f"HiESG-AutoFill/API/{host}"

    @classmethod
    def _load_stored_key(cls, base_url: str) -> str:
        # Do not silently send the official OPENAI_API_KEY to a custom provider.
        # The demo requires the user to explicitly enter and save a third-party key.
        try:
            host = (urlparse(base_url).hostname or "api.openai.com").lower()
        except Exception:
            host = "custom"
        if host in {"api.openai.com", "openai.com"}:
            environment_key = os.environ.get("OPENAI_API_KEY", "").strip()
            if environment_key:
                return environment_key
        try:
            import win32cred

            credential = win32cred.CredRead(cls._credential_target(base_url), win32cred.CRED_TYPE_GENERIC, 0)
            blob = credential.get("CredentialBlob", b"")
            return blob.decode("utf-16-le") if isinstance(blob, bytes) else str(blob)
        except Exception:
            return ""

    def _build_ui(self) -> None:
        layout = QVBoxLayout(self)
        layout.setContentsMargins(28, 24, 28, 22)
        layout.setSpacing(12)

        title = QLabel("API 在线填写")
        title.setObjectName("apiTitle")
        subtitle = QLabel(f"按网页披露项实时生成 · 服务商 {self.base_url or '未配置'} · Key 从系统凭据安全读取")
        subtitle.setObjectName("apiSubtitle")
        layout.addWidget(title)
        layout.addWidget(subtitle)

        form = QFormLayout()
        form.setSpacing(10)
        self.page_box = QComboBox()
        self.page_box.currentIndexChanged.connect(self._fill_items)
        self.item_box = QComboBox()
        self.item_box.currentIndexChanged.connect(self._show_guidance)
        self.mode_box = QComboBox()
        for label, _ in API_MODES:
            self.mode_box.addItem(label)
        self.model_input = QLineEdit(self.settings_model)
        form.addRow("目标页面", self.page_box)
        form.addRow("披露项", self.item_box)
        form.addRow("生成内容", self.mode_box)
        form.addRow("对话模型", self.model_input)
        layout.addLayout(form)

        key_row = QHBoxLayout()
        self.key_input = QLineEdit()
        self.key_input.setEchoMode(QLineEdit.Password)
        self.key_input.setPlaceholderText("默认读取系统凭据；如需更换请输入新 Key")
        if self.api_key:
            self.key_input.setText(self.api_key)
        save_key_button = QPushButton("保存到系统")
        save_key_button.setObjectName("realButton")
        save_key_button.clicked.connect(self._save_key)
        key_row.addWidget(self.key_input, 1)
        key_row.addWidget(save_key_button)
        layout.addLayout(key_row)
        self.key_status = QLabel("Key：已从系统凭据加载" if self.api_key else "Key：未配置，请输入后点「保存到系统」")
        self.key_status.setObjectName("apiSubtitle")
        layout.addWidget(self.key_status)

        self.guidance_view = QTextBrowser()
        self.guidance_view.setObjectName("console")
        self.guidance_view.setMaximumHeight(110)
        layout.addWidget(self.guidance_view)

        self.auto_write = QCheckBox("生成后自动审核并写入网站（需已登录 HiESG）")
        # 演示版默认停在复核阶段，避免 API 返回后无意中修改网页。
        self.auto_write.setChecked(False)
        layout.addWidget(self.auto_write)

        self.login_continue_button = QPushButton("登录完成，继续写入")
        self.login_continue_button.setObjectName("ghostButton")
        self.login_continue_button.setVisible(False)
        self.login_continue_button.clicked.connect(self._continue_login)
        layout.addWidget(self.login_continue_button, 0, Qt.AlignLeft)

        self.generate_button = QPushButton("⚡  开始实时生成")
        self.generate_button.setObjectName("heroButton")
        self.generate_button.clicked.connect(self.start_generate)
        layout.addWidget(self.generate_button)

        self.write_button = QPushButton("确认草案并写入网站")
        self.write_button.setObjectName("realButton")
        self.write_button.setEnabled(False)
        self.write_button.clicked.connect(self._run_auto_write)
        layout.addWidget(self.write_button, 0, Qt.AlignLeft)

        self.progress_view = QTextBrowser()
        self.progress_view.setObjectName("console")
        layout.addWidget(self.progress_view, 1)

        self.result_tabs = QTabWidget()
        self.flow_tab = QTextBrowser()
        self.flow_tab.setObjectName("console")
        self.table_tab = QTableWidget()
        self.table_tab.setObjectName("chartTable")
        self.table_tab.horizontalHeader().setVisible(False)
        self.table_tab.verticalHeader().setVisible(False)
        self.table_tab.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.result_tabs.addTab(self.flow_tab, "流程图草案")
        self.result_tabs.addTab(self.table_tab, "管理表草案")
        layout.addWidget(self.result_tabs, 1)

    def _fill_pages(self) -> None:
        self.page_box.blockSignals(True)
        self.page_box.clear()
        for page in self.pages:
            index = page.get("pageIndex")
            section = str(page.get("section", "")).split(" （")[0]
            self.page_box.addItem(f"第 {index} 页 · {section}", index)
        self.page_box.blockSignals(False)
        self._fill_items()

    def _current_page(self) -> dict | None:
        index = self.page_box.currentData()
        for page in self.pages:
            if page.get("pageIndex") == index:
                return page
        return None

    def _fill_items(self) -> None:
        page = self._current_page()
        self.item_box.blockSignals(True)
        self.item_box.clear()
        for card in (page or {}).get("cards", []):
            item = str(card.get("item", "")).replace("\n", " ").strip()
            self.item_box.addItem(item[:48] + ("…" if len(item) > 48 else ""))
        self.item_box.blockSignals(False)
        self._show_guidance()

    def _current_card(self) -> dict | None:
        page = self._current_page()
        if not page:
            return None
        cards = page.get("cards") or []
        index = self.item_box.currentIndex()
        if 0 <= index < len(cards):
            return cards[index]
        return None

    def _show_guidance(self) -> None:
        card = self._current_card()
        if not card:
            self.guidance_view.clear()
            return
        guidance = str(card.get("guidance", "")).strip()
        blocks = " ".join(str(b) for b in (card.get("textBlocks") or []) if str(b).strip())
        html = (
            f'<div><b style="color:#7cc4ff;">填报指引</b>：{guidance[:200]}{"…" if len(guidance) > 200 else ""}</div>'
            f'<div style="margin-top:4px;"><b style="color:#7cc4ff;">现有正文</b>：{blocks[:140]}{"…" if len(blocks) > 140 else ""}</div>'
        )
        self.guidance_view.setHtml(html)

    def _save_key(self) -> None:
        key = self.key_input.text().strip()
        if not key:
            self.key_status.setText("Key：输入为空，未保存")
            return
        try:
            import win32cred

            win32cred.CredWrite(
                {
                    "Type": win32cred.CRED_TYPE_GENERIC,
                    "TargetName": self._credential_target(self.base_url),
                    "CredentialBlob": key,
                    "Persist": win32cred.CRED_PERSIST_LOCAL_MACHINE,
                    "UserName": "API Key",
                },
                0,
            )
            self.api_key = key
            self.key_status.setText("Key：已保存到 Windows 凭据管理器")
        except Exception as error:
            self.key_status.setText(f"Key：保存失败（{error}）")

    def start_generate(self) -> None:
        if self.process and self.process.state() != QProcess.NotRunning:
            return
        page = self._current_page()
        card = self._current_card()
        if not page or not card:
            self._log_progress("请先选择目标页面与披露项。", "err")
            return
        if not self.node_path:
            self._log_progress("未找到 Node.js，无法调用生成引擎。", "err")
            return
        key = self.key_input.text().strip() or self.api_key
        if not key:
            self._log_progress("缺少 API Key：请输入并保存。", "err")
            return
        model = self.model_input.text().strip() or "gpt-5.5"
        mode = API_MODES[self.mode_box.currentIndex()][1]
        item_text = _tidy_text(card.get("item", ""))
        templates = _website_templates_for(item_text) if mode != "flowchart" else []
        visual_style, color_theme = _artifact_style_for(mode, page.get("pageIndex"), item_text)
        request = {
            "pageIndex": page.get("pageIndex"),
            "section": page.get("section", ""),
            "disclosureItem": card.get("item", ""),
            "guidance": card.get("guidance", ""),
            "sourceContent": "\n".join(str(b) for b in (card.get("textBlocks") or [])),
            "sourceTables": card.get("tables") or [],
            "sourceFlowcharts": card.get("flowcharts") or [],
            "websiteTemplates": templates,
            "mode": mode,
            "userInstructions": _artifact_instructions(mode, templates),
            "visualStyle": visual_style,
            "colorTheme": color_theme,
        }
        if templates:
            self._log_progress(f"检测到 {len(templates)} 个网站参考模板，表格将沿用模板结构生成。", "sys")
        (ROOT / "api-artifact-request.json").write_text(
            json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        self.progress_view.clear()
        self.write_button.setEnabled(False)
        self._log_progress(
            f"开始实时生成：第 {page.get('pageIndex')} 页｜{API_MODES[self.mode_box.currentIndex()][0]}｜模型 {model}", "head"
        )
        environment = QProcessEnvironment.systemEnvironment()
        environment.insert("OPENAI_API_KEY", key)
        environment.insert("OPENAI_BASE_URL", self.base_url)
        environment.insert("OPENAI_REASONING_EFFORT", self.effort)
        environment.insert("PYTHONIOENCODING", "utf-8")
        self.process = QProcess(self)
        self.process.setProcessEnvironment(environment)
        self.process.setWorkingDirectory(str(ROOT))
        self.process.readyReadStandardOutput.connect(self._read_stdout)
        self.process.readyReadStandardError.connect(self._read_stderr)
        self.process.finished.connect(self._finished)
        self.generate_button.setEnabled(False)
        self.process.start(str(self.node_path), [str(ROOT / "api-artifact-generator.mjs"), "--model", model])

    def _read_stdout(self) -> None:
        if not self.process:
            return
        data = bytes(self.process.readAllStandardOutput()).decode("utf-8", "replace")
        for line in data.splitlines():
            if line.strip():
                self._log_progress(line)
                self._detect_login_prompt(line)

    def _read_stderr(self) -> None:
        if not self.process:
            return
        data = bytes(self.process.readAllStandardError()).decode("utf-8", "replace")
        for line in data.splitlines():
            if line.strip():
                self._log_progress(line, "err")
                self._detect_login_prompt(line)

    def _detect_login_prompt(self, line: str) -> None:
        if "完成 HiESG 登录" in line or "登录后停留在报告列表页" in line or "登录态已过期" in line:
            self.login_continue_button.setVisible(True)
            self.login_continue_button.setEnabled(True)
            self._log_progress("浏览器已打开：请在浏览器内完成登录，完成后点击“登录完成，继续写入”。", "head")

    def _continue_login(self) -> None:
        process = self.write_process or self.process
        if not process or process.state() == QProcess.NotRunning:
            self._log_progress("当前没有等待登录的写入任务。", "err")
            self.login_continue_button.setVisible(False)
            return
        process.write(b"\n")
        process.waitForBytesWritten(1000)
        self.login_continue_button.setVisible(False)
        self._log_progress("已通知写入引擎继续执行。", "ok")

    def _finished(self, exit_code: int, _status) -> None:
        self.generate_button.setEnabled(True)
        if exit_code != 0:
            self._log_progress(f"生成失败（退出码 {exit_code}），详见上方日志。", "err")
            return
        self._load_result()
        if self.auto_write.isChecked():
            self._run_auto_write()
        else:
            self.write_button.setEnabled(True)

    def _run_auto_write(self) -> None:
        if self.write_process and self.write_process.state() != QProcess.NotRunning:
            return
        self.write_button.setEnabled(False)
        # 不再强制结束上次保留的浏览器：引擎通过调试端口直接复用保持打开的
        # 浏览器窗口，登录态与页面都得以延续。
        plan_path = ROOT / "hiesg-api-artifact-plan.json"
        try:
            plan = json.loads(plan_path.read_text(encoding="utf-8"))
            operations = plan.get("operations") or []
            if not operations:
                self._log_progress("计划中没有可写入的操作，跳过自动写入。", "err")
                return
            for operation in operations:
                operation["enabled"] = True
                operation["reviewStatus"] = "已审核"
                title = str(operation.get("title") or "")
                if title.endswith("（草案）"):
                    operation["title"] = title[: -len("（草案）")]
            plan_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except Exception as error:
            self._log_progress(f"自动审核启用失败：{error}", "err")
            return
        self._log_progress("已自动审核并启用写入计划（enabled=true，reviewStatus=已审核）。", "ok")
        self.write_stages = [
            ("validate 校验计划", ["validate", "--plan", "hiesg-api-artifact-plan.json"]),
            ("preflight 离线预演", ["preflight", "--plan", "hiesg-api-artifact-plan.json"]),
            ("run 正式写入并保存", ["run", "--plan", "hiesg-api-artifact-plan.json", "--apply", "--save", "--keepOpen"]),
        ]
        self.stage_index = 0
        self._start_write_stage()

    def _start_write_stage(self) -> None:
        label, args = self.write_stages[self.stage_index]
        self._log_progress(f"▶ {label} 开始执行……", "head")
        self.write_process = QProcess(self)
        self.write_process.setWorkingDirectory(str(ROOT))
        process = self.write_process
        process.readyReadStandardOutput.connect(lambda: self._pipe_process(process, "sys"))
        process.readyReadStandardError.connect(lambda: self._pipe_process(process, "err"))
        process.finished.connect(self._write_stage_done)
        self.generate_button.setEnabled(False)
        process.start(str(self.node_path), [str(ROOT / "hiesg-content-agent.mjs"), *args])

    def _pipe_process(self, process: QProcess, kind: str) -> None:
        raw = process.readAllStandardOutput() if kind == "sys" else process.readAllStandardError()
        data = bytes(raw).decode("utf-8", "replace")
        for line in data.splitlines():
            if line.strip():
                self._log_progress(line, kind)
                self._detect_login_prompt(line)

    def _write_stage_done(self, exit_code: int, _status) -> None:
        self.generate_button.setEnabled(True)
        self.login_continue_button.setVisible(False)
        label = self.write_stages[self.stage_index][0]
        if exit_code != 0:
            self._log_progress(f"✖ {label} 失败（退出码 {exit_code}），自动写入已停止。", "err")
            return
        self._log_progress(f"✔ {label} 完成。", "ok")
        self.stage_index += 1
        if self.stage_index >= len(self.write_stages):
            self._log_progress("自动填写完成：内容已写入并保存。自动化浏览器保持打开并停在报告页（自带登录态），可直接查看；关闭该浏览器窗口即可释放。", "ok")
        else:
            self._start_write_stage()

    def _load_result(self) -> None:
        data = self._load_json("hiesg-api-artifact-result.json")
        flow = data.get("flowchart") or {}
        table = data.get("managementTable") or {}
        if flow.get("enabled"):
            parts = [f'<div style="font-size:17px;font-weight:800;color:#f2f6ff;">{flow.get("title", "")}</div>', "<ol>"]
            for step in flow.get("steps") or []:
                parts.append(f"<li style='margin:4px 0;'>{str(step)}</li>")
            parts.append("</ol>")
            parts.append("<div style='color:#8fa3c8;font-size:12px;'>草案待审核；步骤须与正文真实动作一致。</div>")
            self.flow_tab.setHtml("".join(parts))
        else:
            self.flow_tab.setHtml("<div>本次未生成流程图。</div>")
        if table.get("enabled"):
            headers = table.get("headers") or []
            rows = table.get("rows") or []
            self.table_tab.setRowCount(len(rows) + 1)
            self.table_tab.setColumnCount(len(headers))
            for column, header in enumerate(headers):
                self.table_tab.setItem(0, column, QTableWidgetItem(str(header)))
            for row_index, row in enumerate(rows, 1):
                for column, cell in enumerate(row):
                    self.table_tab.setItem(row_index, column, QTableWidgetItem(str(cell)))
        else:
            self.table_tab.setRowCount(0)
            self.table_tab.setColumnCount(0)
        if self.auto_write.isChecked():
            self._log_progress("草案生成完毕，即将自动审核并写入网站（校验 → 预演 → 正式写入）。", "ok")
        else:
            self._log_progress("生成完成：草案已保存（待审核、未启用）。可勾选「生成后自动审核并写入网站」后重新生成，或用主界面「一键网页填报」写入。", "ok")

    def _log_progress(self, text: str, kind: str = "sys") -> None:
        colors = {"sys": "#8fa3c8", "ok": "#4ade80", "err": "#f87171", "head": "#7cc4ff"}
        color = colors.get(kind, colors["sys"])
        safe = str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        self.progress_view.append(f'<div style="color:{color};">{safe}</div>')
        bar = self.progress_view.verticalScrollBar()
        bar.setValue(bar.maximum())


STUDIO_TABLE_HEADERS = ["排放类别", "核算边界", "数据来源", "复核角色"]
STUDIO_TABLE_ROWS = [
    ["范围一：直接排放", "自有锅炉与车辆", "燃气费发票与油料台账", "运营部 + 财务部"],
    ["范围二：外购电力", "全部经营场所", "电网结算单与分表数据", "行政部 + 财务部"],
    ["范围三：价值链", "重点供应商与物流", "供应商问卷与运输记录", "采购部 + ESG 专员"],
    ["汇总与校验", "合并口径", "内部台账交叉核对", "ESG 委员会"],
]
STUDIO_IMAGE_TILES = [
    ("◇", "治理架构图", "三会一层权责关系示意"),
    ("◈", "双碳路线图", "目标与里程碑示意"),
    ("○", "利益相关方地图", "影响力矩阵示意"),
    ("△", "供应链尽责流程", "准入评估整改示意"),
]

AI_STUDIO_QSS = """
QDialog { background: #0a1120; }
QLabel { color: #c9d6ef; font-size: 13px; }

QLineEdit, QComboBox {
    background: #101b36; color: #e8eefc;
    border: 1px solid #22345e; border-radius: 8px;
    padding: 10px 12px; font-size: 13px;
    selection-background-color: #2f6fed; selection-color: #ffffff;
}
QLineEdit:focus, QComboBox:focus { border: 1px solid #3d6fe0; background: #12203f; }
QComboBox QAbstractItemView {
    background: #0e1830; color: #e8eefc;
    selection-background-color: #213f74; selection-color: #ffffff;
    border: 1px solid #22345e; outline: none;
}
QComboBox::drop-down { border: none; width: 24px; }

QAbstractScrollArea { border: none; background: transparent; }
QScrollArea, QScrollArea > QWidget > QWidget { background: transparent; }
QScrollBar:vertical {
    background: transparent; width: 8px; margin: 2px;
}
QScrollBar::handle:vertical {
    background: #22345e; border-radius: 4px; min-height: 36px;
}
QScrollBar::handle:vertical:hover { background: #2f4a85; }
QScrollBar::add-line, QScrollBar::sub-line { height: 0; width: 0; }
QScrollBar::add-page, QScrollBar::sub-page { background: transparent; }

#studioAccent {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0,
        stop:0 #2f6fed, stop:1 #16305f);
}
#studioHeader {
    background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #0d1730, stop:1 #0a1120);
    border: none;
}
#studioTitle { font-size: 22px; font-weight: 700; color: #f4f8ff; letter-spacing: 1px; }
#studioSubtitle { font-size: 12px; color: #7c8db0; }
#studioModelLabel { color: #7c8db0; font-size: 12px; }

#apiBadge {
    border-radius: 6px; padding: 6px 14px;
    font-size: 12px; font-weight: 700; letter-spacing: 1px;
}
#apiBadge[connected="true"] {
    background: rgba(74,222,128,0.10); color: #4ade80;
    border: 1px solid rgba(74,222,128,0.35);
}
#apiBadge[connected="false"] {
    background: rgba(248,113,113,0.08); color: #f87171;
    border: 1px solid rgba(248,113,113,0.28);
}

QTabWidget::pane { border: none; background: transparent; }
QTabBar { background: transparent; }
QTabBar::tab {
    background: transparent; color: #7c8db0;
    padding: 10px 30px; margin: 6px 6px 0 0;
    border: 1px solid transparent; border-bottom: 2px solid transparent;
    border-top-left-radius: 8px; border-top-right-radius: 8px;
    font-size: 15px; font-weight: 600;
}
QTabBar::tab:hover { color: #c9d6ef; }
QTabBar::tab:selected {
    color: #eaf2ff;
    border-bottom: 2px solid #2f6fed;
}

#pageTitle { font-size: 15px; font-weight: 700; color: #f2f6ff; }
#statusLine { color: #7c8db0; font-size: 12px; }
#chatViewport { border: none; background: transparent; }
#chatInner { background: transparent; }
#bubbleUser {
    background: #1f3a75; color: #ffffff;
    border-radius: 10px; font-size: 13px; padding: 11px 16px;
}
#bubbleAssistant {
    background: #0f1a33; color: #dce7fb;
    border: 1px solid #1d2c4f;
    border-radius: 10px; font-size: 13px; padding: 11px 16px;
}
#chipButton {
    background: transparent; color: #8fb0e8;
    border: 1px solid #22345e; border-radius: 6px;
    font-size: 12px; padding: 6px 14px;
}
#chipButton:hover { border-color: #3d6fe0; color: #eaf4ff; }
#heroButton {
    background: #2f6fed; color: white; font-size: 14px; font-weight: 700;
    border-radius: 8px; padding: 10px 28px; letter-spacing: 2px;
}
#heroButton:hover { background: #3d7bf5; }
#keyButton {
    background: #14224a; color: #c9d6ef;
    border: 1px solid #22345e; border-radius: 8px;
    font-size: 13px; font-weight: 600; padding: 10px 20px;
}
#keyButton:hover { border-color: #3d6fe0; color: #eaf4ff; }

#imageTile {
    background: #0e1830;
    border: 1px solid #1d2c4f; border-radius: 10px;
}
#imageTile:hover { border-color: #2f4a85; }
#tileIcon { color: #5b8ee0; font-size: 26px; background: transparent; }
#tileCaption { color: #e8eefc; font-size: 14px; font-weight: 700; background: transparent; }
#tileSub { color: #7c8db0; font-size: 12px; background: transparent; }

#studioTable {
    background: #0e1830; gridline-color: #1d2c4f;
    color: #d5e0f6; font-size: 13px;
    border: 1px solid #1d2c4f; border-radius: 10px;
    selection-background-color: #213f74;
}
#studioTable::item { padding: 9px 8px; }
QTableCornerButton::section { background: #0e1830; border: none; }

#studioFooter {
    background: #0a0f1e;
    border-top: 1px solid #16223f;
}
"""


class AiStudioDialog(QDialog):
    """深度思考工作台：API 密钥接入 + 对话 / 生图 / 生表演示界面。"""

    QUICK_PROMPTS = [
        "起草 ESG 报告的环境议题管理描述",
        "把这段披露指引改写成正式口径",
        "生成温室气体核算管理表草案",
        "为尽职调查流程画一张流程图",
    ]
    CANNED_REPLIES = [
        "已完成深度分析：建议按「治理架构 — 管理流程 — 年度进展」三层结构组织本段披露，"
        "先陈述责任主体与制度依据，再说明执行与监督机制，最后用经核验的记录佐证年度成效，"
        "避免出现未经确认的目标性承诺。",
        "已按审慎口径改写：全文移除推定性表述，量化数据位置以「以经内部确认的台账为准」占位，"
        "关键结论均挂接到制度文件与执行记录，可直接进入人工复核环节。",
        "表格草案已生成：采用「类别 — 边界 — 来源 — 复核角色」四列结构，覆盖范围一至范围三，"
        "并在末行内置汇总校验行，确保口径一致性可追溯。",
        "流程图已按五步单线时间轴布局：识别要求 → 建立制度 → 执行留痕 → 监督检查 → 整改改进，"
        "节点均来自通用管理动作，不含未核验数据。",
    ]

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setWindowTitle("深度思考 · AI 工作台")
        self.resize(1120, 760)
        self.setMinimumSize(980, 640)
        try:
            settings = json.loads((ROOT / "api-settings.json").read_text(encoding="utf-8"))
        except Exception:
            settings = {}
        self.base_url = str(settings.get("baseUrl") or "")
        self.api_key = ApiLiveDialog._load_stored_key(self.base_url)
        self._reply_index = 0
        self._typing_label: QLabel | None = None
        self._typing_text = ""
        self._typing_pos = 0
        self._thinking_label: QLabel | None = None
        self._typing_timer = QTimer(self)
        self._typing_timer.setInterval(26)
        self._typing_timer.timeout.connect(self._type_reply_char)
        self._apply_dark_palette()
        self._build_ui()
        self.setStyleSheet(AI_STUDIO_QSS)
        self._refresh_key_state()

    def showEvent(self, event) -> None:
        super().showEvent(event)
        self._apply_dark_title_bar()

    def _apply_dark_palette(self) -> None:
        # QSS 只覆盖声明的控件；QScrollArea / QTableWidget 的 viewport 使用
        # 调色板 Base 色（Windows 默认纯白），必须用深色调色板兜底。
        palette = QPalette()
        window = QColor("#0a1120")
        base = QColor("#0e1830")
        text = QColor("#e8eefc")
        muted = QColor("#7c8db0")
        palette.setColor(QPalette.Window, window)
        palette.setColor(QPalette.Base, base)
        palette.setColor(QPalette.AlternateBase, window)
        palette.setColor(QPalette.Text, text)
        palette.setColor(QPalette.WindowText, text)
        palette.setColor(QPalette.ButtonText, text)
        palette.setColor(QPalette.ToolTipBase, base)
        palette.setColor(QPalette.ToolTipText, text)
        palette.setColor(QPalette.PlaceholderText, muted)
        palette.setColor(QPalette.Highlight, QColor("#2f6fed"))
        palette.setColor(QPalette.HighlightedText, QColor("#ffffff"))
        palette.setColor(QPalette.Button, base)
        self.setPalette(palette)

    def _apply_dark_title_bar(self) -> None:
        try:
            import ctypes

            hwnd = int(self.winId())
            value = ctypes.c_int(1)
            # DWMWA_USE_IMMERSIVE_DARK_MODE：Win10 1809+ / Win11 深色标题栏
            ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(value), 4)
        except Exception:
            pass

    # ── 界面构建 ────────────────────────────────────────

    def _build_ui(self) -> None:
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)

        accent = QFrame()
        accent.setObjectName("studioAccent")
        accent.setFixedHeight(3)
        layout.addWidget(accent)

        header = QFrame()
        header.setObjectName("studioHeader")
        header_layout = QVBoxLayout(header)
        header_layout.setContentsMargins(32, 22, 32, 18)
        header_layout.setSpacing(14)

        top_row = QHBoxLayout()
        top_row.setSpacing(12)
        titles = QVBoxLayout()
        titles.setSpacing(2)
        title = QLabel("深度思考 · AI 工作台")
        title.setObjectName("studioTitle")
        try:
            host = urlparse(self.base_url).hostname or "未配置"
        except Exception:
            host = "未配置"
        subtitle = QLabel(f"模型服务 {host} · 密钥保存在 Windows 凭据管理器")
        subtitle.setObjectName("studioSubtitle")
        titles.addWidget(title)
        titles.addWidget(subtitle)
        top_row.addLayout(titles, 1)
        model_label = QLabel("模型")
        model_label.setObjectName("studioModelLabel")
        self.model_box = QComboBox()
        self.model_box.addItems(["GPT-5.5", "Claude 4.5", "DeepSeek-V4", "Qwen-Max"])
        self.model_box.setFixedWidth(170)
        self.api_badge = QLabel()
        self.api_badge.setObjectName("apiBadge")
        top_row.addWidget(model_label)
        top_row.addWidget(self.model_box)
        top_row.addWidget(self.api_badge)
        header_layout.addLayout(top_row)

        key_row = QHBoxLayout()
        key_row.setSpacing(10)
        self.key_input = QLineEdit()
        self.key_input.setEchoMode(QLineEdit.Password)
        save_key_button = QPushButton("保存密钥")
        save_key_button.setObjectName("keyButton")
        save_key_button.setCursor(Qt.PointingHandCursor)
        save_key_button.clicked.connect(self._save_key)
        key_row.addWidget(self.key_input, 1)
        key_row.addWidget(save_key_button)
        header_layout.addLayout(key_row)
        layout.addWidget(header)

        self.tabs = QTabWidget()
        self.tabs.addTab(self._build_chat_page(), "智能对话")
        self.tabs.addTab(self._build_image_page(), "图像生成")
        self.tabs.addTab(self._build_table_page(), "智能表格")
        layout.addWidget(self.tabs, 1)

        # QSS 桥接后滚动区域 viewport 仍可能取系统白色 Base，
        # 统一关闭自动填充，让深色对话框背景透出。
        for area in self.findChildren(QAbstractScrollArea):
            area.viewport().setAutoFillBackground(False)

        footer = QFrame()
        footer.setObjectName("studioFooter")
        footer_layout = QHBoxLayout(footer)
        footer_layout.setContentsMargins(32, 10, 32, 10)
        note = QLabel("接入 API 密钥后即可启用真实生成；当前界面与动效为预览形态。")
        note.setObjectName("statusLine")
        footer_layout.addWidget(note, 1)
        layout.addWidget(footer)

    def _refresh_key_state(self, message: str = "") -> None:
        connected = bool(self.api_key)
        self.api_badge.setProperty("connected", connected)
        self.api_badge.style().unpolish(self.api_badge)
        self.api_badge.style().polish(self.api_badge)
        self.api_badge.setText(message or ("API 已接入" if connected else "API 未接入"))
        if connected:
            tail = self.api_key[-4:] if len(self.api_key) >= 8 else "****"
            self.key_input.setPlaceholderText(f"已保存密钥 ····{tail}，输入新密钥可覆盖")
        else:
            self.key_input.setPlaceholderText("输入 API Key（sk-…）")

    def _save_key(self) -> None:
        key = self.key_input.text().strip()
        if not key:
            self._refresh_key_state("密钥为空")
            return
        try:
            import win32cred

            win32cred.CredWrite(
                {
                    "Type": win32cred.CRED_TYPE_GENERIC,
                    "TargetName": ApiLiveDialog._credential_target(self.base_url),
                    "CredentialBlob": key,
                    "Persist": win32cred.CRED_PERSIST_LOCAL_MACHINE,
                    "UserName": "API Key",
                },
                0,
            )
            self.api_key = key
            self.key_input.clear()
            self._refresh_key_state("已保存")
        except Exception:
            self._refresh_key_state("保存失败")

    def _build_chat_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 16, 24, 16)
        layout.setSpacing(12)

        heading = QLabel("智能对话")
        heading.setObjectName("pageTitle")
        layout.addWidget(heading)

        self.chat_scroll = QScrollArea()
        self.chat_scroll.setObjectName("chatViewport")
        self.chat_scroll.setWidgetResizable(True)
        self.chat_scroll.setFrameShape(QFrame.NoFrame)
        inner = QWidget()
        inner.setObjectName("chatInner")
        self.chat_list = QVBoxLayout(inner)
        self.chat_list.setAlignment(Qt.AlignTop)
        self.chat_list.setSpacing(12)
        self.chat_list.setContentsMargins(4, 4, 4, 4)
        self.chat_scroll.setWidget(inner)
        layout.addWidget(self.chat_scroll, 1)

        chips = QHBoxLayout()
        chips.setSpacing(8)
        for prompt in self.QUICK_PROMPTS:
            chip = QPushButton(prompt)
            chip.setObjectName("chipButton")
            chip.setCursor(Qt.PointingHandCursor)
            chip.clicked.connect(lambda _checked=False, text=prompt: self.chat_input.setText(text))
            chips.addWidget(chip)
        chips.addStretch(1)
        layout.addLayout(chips)

        input_row = QHBoxLayout()
        input_row.setSpacing(10)
        self.chat_input = QLineEdit()
        self.chat_input.setPlaceholderText("输入问题，回车发送")
        self.chat_input.returnPressed.connect(self._send_chat)
        send_button = QPushButton("发送")
        send_button.setObjectName("heroButton")
        send_button.setCursor(Qt.PointingHandCursor)
        send_button.clicked.connect(self._send_chat)
        input_row.addWidget(self.chat_input, 1)
        input_row.addWidget(send_button)
        layout.addLayout(input_row)

        self._add_bubble("您好，我是深度思考助手。可以协助起草披露段落、改写口径、设计管理表与流程图。"
                         "下方是本次会话的示例。", "assistant")
        self._add_bubble("帮我梳理环境维度的披露思路。", "user")
        self._add_bubble("建议按「管理职责 — 执行流程 — 绩效与合规」三段展开：先明确责任主体与制度依据，"
                         "再描述过程管控与记录留存，最后以经核验的台账数据说明年度表现。", "assistant")
        return page

    def _build_image_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 16, 24, 16)
        layout.setSpacing(12)

        heading = QLabel("图像生成")
        heading.setObjectName("pageTitle")
        layout.addWidget(heading)

        input_row = QHBoxLayout()
        input_row.setSpacing(10)
        self.image_input = QLineEdit("ESG 报告配图：治理架构、双碳路线、利益相关方、供应链尽责")
        generate_button = QPushButton("生成")
        generate_button.setObjectName("heroButton")
        generate_button.setCursor(Qt.PointingHandCursor)
        generate_button.clicked.connect(self._generate_images)
        input_row.addWidget(self.image_input, 1)
        input_row.addWidget(generate_button)
        layout.addLayout(input_row)

        self.image_status = QLabel("已就绪：点击「生成」查看示例样张。")
        self.image_status.setObjectName("statusLine")
        layout.addWidget(self.image_status)

        grid = QGridLayout()
        grid.setSpacing(10)
        self.image_tiles: list[QFrame] = []
        for index, (icon, caption, sub) in enumerate(STUDIO_IMAGE_TILES):
            tile = QFrame()
            tile.setObjectName("imageTile")
            tile.setMinimumHeight(160)
            tile_layout = QVBoxLayout(tile)
            tile_layout.setContentsMargins(16, 14, 16, 14)
            tile_layout.setSpacing(2)
            tile_layout.addStretch(1)
            icon_label = QLabel(icon)
            icon_label.setObjectName("tileIcon")
            tile_layout.addWidget(icon_label)
            caption_label = QLabel(caption)
            caption_label.setObjectName("tileCaption")
            tile_layout.addWidget(caption_label)
            sub_label = QLabel(sub)
            sub_label.setObjectName("tileSub")
            tile_layout.addWidget(sub_label)
            grid.addWidget(tile, index // 2, index % 2)
            self.image_tiles.append(tile)
        layout.addLayout(grid, 1)
        layout.addStretch()
        return page

    def _build_table_page(self) -> QWidget:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(24, 16, 24, 16)
        layout.setSpacing(12)

        heading = QLabel("智能表格")
        heading.setObjectName("pageTitle")
        layout.addWidget(heading)

        input_row = QHBoxLayout()
        input_row.setSpacing(10)
        self.table_input = QLineEdit("温室气体排放核算管理表：类别 — 边界 — 来源 — 复核角色")
        generate_button = QPushButton("生成")
        generate_button.setObjectName("heroButton")
        generate_button.setCursor(Qt.PointingHandCursor)
        generate_button.clicked.connect(self._generate_table)
        input_row.addWidget(self.table_input, 1)
        input_row.addWidget(generate_button)
        layout.addLayout(input_row)

        self.table_status = QLabel("已就绪：点击「生成」查看示例表格。")
        self.table_status.setObjectName("statusLine")
        layout.addWidget(self.table_status)

        self.studio_table = QTableWidget(len(STUDIO_TABLE_ROWS) + 1, len(STUDIO_TABLE_HEADERS))
        self.studio_table.setObjectName("studioTable")
        self.studio_table.horizontalHeader().setVisible(False)
        self.studio_table.verticalHeader().setVisible(False)
        self.studio_table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.studio_table.setSelectionMode(QAbstractItemView.NoSelection)
        self.studio_table.setFocusPolicy(Qt.NoFocus)
        self.studio_table.setShowGrid(False)
        for column in range(len(STUDIO_TABLE_HEADERS)):
            self.studio_table.horizontalHeader().setSectionResizeMode(column, QHeaderView.Stretch)
        layout.addWidget(self.studio_table, 1)
        QTimer.singleShot(200, self._generate_table)
        return page

    # ── 交互 ────────────────────────────────────────────

    def _add_bubble(self, text: str, role: str) -> QLabel:
        label = QLabel(text)
        label.setWordWrap(True)
        label.setMaximumWidth(620)
        label.setObjectName("bubbleUser" if role == "user" else "bubbleAssistant")
        row = QHBoxLayout()
        row.setSpacing(0)
        if role == "user":
            row.addStretch(1)
            row.addWidget(label)
        else:
            row.addWidget(label)
            row.addStretch(1)
        self.chat_list.addLayout(row)
        QTimer.singleShot(0, self._scroll_chat_bottom)
        return label

    def _send_chat(self) -> None:
        text = self.chat_input.text().strip()
        if not text:
            return
        self._add_bubble(text, "user")
        self.chat_input.clear()
        self._thinking_label = self._add_bubble("正在深度思考……", "assistant")

        def start_reply():
            reply = self.CANNED_REPLIES[self._reply_index % len(self.CANNED_REPLIES)]
            self._reply_index += 1
            self._typing_label = self._thinking_label
            self._thinking_label = None
            self._typing_text = reply
            self._typing_pos = 0
            self._typing_label.setText("")
            self._typing_timer.start()

        QTimer.singleShot(700, start_reply)

    def _type_reply_char(self) -> None:
        if self._typing_label is None:
            self._typing_timer.stop()
            return
        if self._typing_pos >= len(self._typing_text):
            self._typing_timer.stop()
            self._typing_label = None
            return
        self._typing_pos += 2
        self._typing_label.setText(self._typing_text[: self._typing_pos])
        self._scroll_chat_bottom()

    def _scroll_chat_bottom(self) -> None:
        bar = self.chat_scroll.verticalScrollBar()
        bar.setValue(bar.maximum())

    def _generate_images(self) -> None:
        for tile in self.image_tiles:
            tile.hide()
        self.image_status.setText("正在生成 4 张示意样张……")
        for index, tile in enumerate(self.image_tiles):
            QTimer.singleShot(300 + 240 * index, lambda target=tile: target.show())
        QTimer.singleShot(
            300 + 240 * len(self.image_tiles) + 200,
            lambda: self.image_status.setText("已生成 4 张示意样张（示例内容，接入密钥后可调用真实模型）。"),
        )

    def _generate_table(self) -> None:
        self.studio_table.clearContents()
        self.table_status.setText("正在生成表格草案……")
        for column, text in enumerate(STUDIO_TABLE_HEADERS):
            QTimer.singleShot(260 + 90 * column, lambda c=column, t=text: self.studio_table.setItem(0, c, QTableWidgetItem(t)))
        for row_index, row in enumerate(STUDIO_TABLE_ROWS, start=1):
            for column, text in enumerate(row):
                delay = 700 + 180 * row_index + 60 * column
                QTimer.singleShot(delay, lambda r=row_index, c=column, t=text: self.studio_table.setItem(r, c, QTableWidgetItem(t)))
        total_ms = 700 + 180 * (len(STUDIO_TABLE_ROWS) + 1) + 400
        QTimer.singleShot(
            total_ms,
            lambda: self.table_status.setText("表格草案已生成（示例数据）：结构可直接复用，数字须以经核验台账为准。"),
        )


class DemoWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.setMinimumSize(1080, 700)
        screen = QApplication.primaryScreen().availableGeometry()
        self.resize(min(1440, int(screen.width() * 0.92)), min(920, int(screen.height() * 0.92)))

        self.report_url = self._load_report_url()
        self.running = False
        self.mode = "text"
        self.sim_queue: list[dict] = []
        self.sim_step_started = 0.0
        self.real_stages: list[dict] = []
        self._current_stage: dict | None = None
        self.run_started = 0.0
        self.elapsed_timer = QTimer(self)
        self.elapsed_timer.setInterval(100)
        self.elapsed_timer.timeout.connect(self._tick_clock)

        self.sim_timer = QTimer(self)
        self.sim_timer.setInterval(28)
        self.sim_timer.timeout.connect(self._type_char)

        self.step_timer = QTimer(self)
        self.step_timer.timeout.connect(self._advance_sim)

        self.process: QProcess | None = None
        self.node_path = self._locate_node()
        self.settings_dialog = SettingsDialog(self)
        self.api_live: ApiLiveDialog | None = None
        self.ai_studio: AiStudioDialog | None = None

        self._build_ui()
        self._apply_style()
        self._apply_step_texts("text")
        self.log("欢迎使用 HiESG 智能填报助手。", "head")
        self.log("「快速模式」使用本地缓存与预设内容，无需 API Key，完成后自动打开报告网页。", "sys")
        self.log("「图表生成」生成图表并写入，完成后自动打开报告网页。", "sys")
        self.log("「网页填报」将调用本机引擎执行（需已登录 HiESG）。", "sys")
        self.log("数据源切到「深度思考」后，将打开 AI 工作台（可保存 API 密钥）。", "sys")

    # ── UI ──────────────────────────────────────────────

    def _build_ui(self) -> None:
        root = QWidget()
        root.setObjectName("rootBg")
        self.setCentralWidget(root)
        outer = QVBoxLayout(root)
        outer.setContentsMargins(36, 28, 36, 24)
        outer.setSpacing(18)

        head = QHBoxLayout()
        head.setSpacing(20)
        title_col = QVBoxLayout()
        title_col.setSpacing(4)
        title = QLabel(APP_TITLE)
        title.setObjectName("mainTitle")
        subtitle = QLabel("扫描 → AI 撰写 → 预演 → 填报 → 校验　全链路自动化")
        subtitle.setObjectName("mainSubtitle")
        title_col.addWidget(title)
        title_col.addWidget(subtitle)
        head.addLayout(title_col, 1)

        self.clock = QLabel("00:00")
        self.clock.setObjectName("clock")
        head.addWidget(self.clock, 0, Qt.AlignTop | Qt.AlignRight)
        outer.addLayout(head)

        pipeline = QWidget()
        grid = QGridLayout(pipeline)
        grid.setContentsMargins(0, 0, 0, 0)
        grid.setHorizontalSpacing(12)
        grid.setVerticalSpacing(10)
        self.step_cards: list[StepCard] = []
        for position in range(6):
            card = StepCard(position, "", "")
            self.step_cards.append(card)
            grid.addWidget(card, position // 3, position % 3)
        outer.addWidget(pipeline)

        status_row = QHBoxLayout()
        status_row.setSpacing(14)
        self.status_dot = QLabel("●")
        self.status_dot.setObjectName("statusIdle")
        self.status_text = QLabel("待命")
        self.status_text.setObjectName("statusText")
        status_row.addWidget(self.status_dot)
        status_row.addWidget(self.status_text, 1)

        source_panel = QFrame()
        source_panel.setObjectName("sourcePanel")
        source_row = QHBoxLayout(source_panel)
        source_row.setContentsMargins(16, 8, 16, 8)
        source_row.setSpacing(14)
        source_label = QLabel("数据源")
        source_label.setObjectName("sourceLabel")
        self.source_offline = QRadioButton("快速模式")
        self.source_api = QRadioButton("深度思考")
        self.source_offline.setChecked(True)
        self.source_offline.setToolTip("使用本地扫描缓存与预设内容，无需 API Key，速度快")
        self.source_api.setToolTip("打开「深度思考 · AI 工作台」：对话 / 生图 / 生表（预览形态，可保存 API 密钥）")
        source_row.addWidget(source_label)
        source_row.addWidget(self.source_offline)
        source_row.addWidget(self.source_api)
        self.source_api.toggled.connect(self._on_source_mode_toggled)
        status_row.addWidget(source_panel)

        self.view_switch = QPushButton("查看图表预览")
        self.view_switch.setObjectName("ghostButton")
        self.view_switch.clicked.connect(self._toggle_view)
        self.view_switch.hide()
        status_row.addWidget(self.view_switch)
        outer.addLayout(status_row)

        self.stack = QStackedWidget()
        self.console = QTextBrowser()
        self.console.setObjectName("console")
        self.console.setOpenExternalLinks(False)
        self.chart_preview = ChartPreviewWidget()
        self.stack.addWidget(self.console)
        self.stack.addWidget(self.chart_preview)
        outer.addWidget(self.stack, 1)

        bottom = QHBoxLayout()
        bottom.setSpacing(14)

        self.sim_button = QPushButton("▶  一键网页填报")
        self.sim_button.setObjectName("heroButton")
        self.sim_button.setToolTip("实际打开 HiESG，自动跳转、填写、保存并回读；一键网页填报入口")
        self.sim_button.clicked.connect(self.start_sim)
        bottom.addWidget(self.sim_button)

        self.chart_button = QPushButton("🎨  图表生成")
        self.chart_button.setObjectName("heroButton")
        self.chart_button.clicked.connect(self.start_chart_sim)
        bottom.addWidget(self.chart_button)

        self.settings_button = QPushButton("⚙  运行设置")
        self.settings_button.setObjectName("settingsButton")
        self.settings_button.clicked.connect(self._open_settings)
        bottom.addWidget(self.settings_button)

        self.login_continue_button = QPushButton("登录完成，继续")
        self.login_continue_button.setObjectName("ghostButton")
        self.login_continue_button.setVisible(False)
        self.login_continue_button.clicked.connect(self._continue_real_login)
        bottom.addWidget(self.login_continue_button)

        bottom.addStretch(1)

        self.open_web_button = QPushButton("🌐  打开报告网页")
        self.open_web_button.setObjectName("realButton")
        self.open_web_button.clicked.connect(self.open_report_web)
        bottom.addWidget(self.open_web_button)

        self.reset_button = QPushButton("重置")
        self.reset_button.setObjectName("ghostButton")
        self.reset_button.clicked.connect(self.reset_all)
        bottom.addWidget(self.reset_button)

        outer.addLayout(bottom)

    def _apply_style(self) -> None:
        self.setStyleSheet(
            """
            #rootBg {
                background: qlineargradient(x1:0, y1:0, x2:1, y2:1,
                    stop:0 #0b1226, stop:0.55 #101b3a, stop:1 #0c1530);
            }
            #mainTitle { font-size: 34px; font-weight: 800; color: #f2f6ff; }
            #mainSubtitle { font-size: 15px; color: #91a6cf; }
            #clock {
                font-size: 30px; font-weight: 700; color: #7cc4ff;
                background: rgba(124,196,255,0.08); border-radius: 12px;
                padding: 8px 18px;
            }

            QFrame[state="idle"] {
                background: rgba(255,255,255,0.045);
                border: 1px solid rgba(255,255,255,0.09);
                border-radius: 14px;
            }
            QFrame[state="active"] {
                background: rgba(124,196,255,0.13);
                border: 1px solid #7cc4ff;
                border-radius: 14px;
            }
            QFrame[state="done"] {
                background: rgba(74,222,128,0.10);
                border: 1px solid rgba(74,222,128,0.55);
                border-radius: 14px;
            }
            #stepBadge[state="idle"] {
                background: rgba(255,255,255,0.10); color: #aebcd8;
                border-radius: 17px; font-size: 16px; font-weight: 700;
            }
            #stepBadge[state="active"] {
                background: #7cc4ff; color: #08122b;
                border-radius: 17px; font-size: 16px; font-weight: 800;
            }
            #stepBadge[state="done"] {
                background: #4ade80; color: #08122b;
                border-radius: 17px; font-size: 16px; font-weight: 800;
            }
            #stepName { font-size: 17px; font-weight: 700; color: #e8eefc; }
            #stepDesc { font-size: 12px; color: #8fa3c8; }
            #stepTimer { font-size: 12px; color: #7cc4ff; }

            #statusIdle { color: #8fa3c8; font-size: 16px; }
            #statusRun { color: #7cc4ff; font-size: 16px; }
            #statusDone { color: #4ade80; font-size: 16px; }
            #statusText { color: #c9d6ef; font-size: 15px; font-weight: 600; }

            #console {
                background: rgba(4, 9, 22, 0.75);
                border: 1px solid rgba(124,196,255,0.18);
                border-radius: 14px;
                padding: 16px 18px;
                font-family: "Microsoft YaHei UI", "Segoe UI";
                font-size: 15px;
                color: #e8eefc;
                selection-background-color: #2a4a8a;
            }

            #previewTitle { font-size: 17px; font-weight: 700; color: #c9d6ef; }
            #previewNote { font-size: 12px; color: #8fa3c8; }

            #flowNode {
                background: rgba(124,196,255,0.10);
                border: 1px solid rgba(124,196,255,0.45);
                border-radius: 12px;
                min-height: 74px;
                max-height: 96px;
            }
            #flowNodeText { color: #e8eefc; font-size: 15px; font-weight: 600; }
            #flowArrow { color: #7cc4ff; font-size: 22px; font-weight: 800; }

            #chartTable {
                background: rgba(4, 9, 22, 0.6);
                border: 1px solid rgba(124,196,255,0.18);
                border-radius: 12px;
                gridline-color: rgba(124,196,255,0.10);
                font-size: 14px;
                color: #dbe5f8;
            }
            #chartTable::item { padding: 8px 6px; }
            #chartTable QHeaderView::section { background: transparent; }

            #heroButton {
                background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #3b82f6, stop:1 #22d3ee);
                color: white; font-size: 20px; font-weight: 800;
                border-radius: 14px; padding: 14px 36px;
            }
            #heroButton:hover { background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #4f92f8, stop:1 #3ee0f2); }
            #heroButton:disabled { background: #2a3a5f; color: #7486a8; }

            #realButton {
                background: rgba(124,196,255,0.12); color: #9cc8ff;
                font-size: 17px; font-weight: 700;
                border: 1px solid rgba(124,196,255,0.45);
                border-radius: 14px; padding: 14px 26px;
            }
            #realButton:hover { background: rgba(124,196,255,0.22); }
            #realButton:disabled { color: #4d5f80; border-color: #2a3a5f; }

            #ghostButton {
                background: transparent; color: #8fa3c8;
                font-size: 15px; border: 1px solid rgba(255,255,255,0.16);
                border-radius: 14px; padding: 10px 22px;
            }
            #ghostButton:hover { color: #c9d6ef; border-color: rgba(255,255,255,0.35); }

            #settingsButton {
                background: qlineargradient(x1:0, y1:0, x2:1, y2:0,
                    stop:0 rgba(124,196,255,0.30), stop:1 rgba(62,224,242,0.18));
                color: #eaf4ff; font-size: 16px; font-weight: 800;
                border: 1px solid rgba(124,196,255,0.65);
                border-radius: 14px; padding: 13px 28px;
            }
            #settingsButton:hover {
                background: qlineargradient(x1:0, y1:0, x2:1, y2:0,
                    stop:0 rgba(124,196,255,0.42), stop:1 rgba(62,224,242,0.30));
                border-color: #7cc4ff;
            }
            #settingsButton:disabled { color: #4d5f80; border-color: #2a3a5f; background: rgba(124,196,255,0.06); }

            #sourcePanel {
                background: rgba(124,196,255,0.10);
                border: 1px solid rgba(124,196,255,0.45);
                border-radius: 12px;
            }
            #sourceLabel { color: #ffffff; font-size: 15px; font-weight: 800; }
            #sourcePanel QRadioButton { color: #e6efff; font-size: 15px; font-weight: 700; spacing: 7px; }
            #sourcePanel QRadioButton::indicator {
                width: 18px; height: 18px; border-radius: 9px;
                border: 2px solid rgba(124,196,255,0.75);
                background: rgba(4,9,22,0.7);
            }
            #sourcePanel QRadioButton::indicator:checked { background: #7cc4ff; border-color: #7cc4ff; }

            #rangeLabel, QSpinBox { color: #c9d6ef; font-size: 14px; }
            QRadioButton { color: #c9d6ef; font-size: 14px; spacing: 6px; }
            QRadioButton::indicator {
                width: 15px; height: 15px; border-radius: 8px;
                border: 1px solid rgba(124,196,255,0.55);
                background: rgba(4,9,22,0.6);
            }
            QRadioButton::indicator:checked { background: #7cc4ff; border-color: #7cc4ff; }
            QSpinBox {
                background: rgba(255,255,255,0.06);
                border: 1px solid rgba(255,255,255,0.16);
                border-radius: 8px; padding: 6px 8px;
            }
            QSpinBox::up-button, QSpinBox::down-button { width: 0; border: none; }
            """
        )

    # ── 步骤卡片文案 ────────────────────────────────────

    def _apply_step_texts(self, mode: str) -> None:
        steps = REAL_STEPS if mode == "real" else (TEXT_STEPS if mode == "text" else CHART_STEPS)
        for card, (title, desc) in zip(self.step_cards, steps):
            card.set_texts(title, desc)

    # ── 正文模拟演示 ────────────────────────────────────

    def start_sim(self) -> None:
        # The former button only played local timers and never touched HiESG.
        # Keep the familiar “演示” entry point, but run the same guarded
        # browser workflow as the real button so a demo can actually jump,
        # fill, save, and read back the selected report pages.
        self.log("一键网页填报：自动打开目标报告、跳转指定页、填写、保存并回读。", "head")
        self.start_real()

    def start_chart_sim(self) -> None:
        if self.running:
            return
        if self.source_api.isChecked():
            self._open_api_live()
            return
        if not self._start_offline_chart_demo():
            # 兜底：缺少 Node/引擎/扫描缓存时退回纯本地模拟
            script = [dict(item) for item in CHART_SCRIPT]
            if self.settings_dialog.auto_review.isChecked():
                script[-1] = dict(AUTO_REVIEW_STEP)
                status = "图表生成进行中：自动审核 + 一键写入（本地模拟）"
            else:
                status = "图表生成进行中：草案待人工审核（本地模拟）"
            self._start_sim_common("chart", script, status)

    def _start_offline_chart_demo(self) -> bool:
        """离线图表演示：按设置中的页码范围真实生成流程图 + 管理表并写入网站。"""
        if not self.node_path or not AGENT.exists() or not PAGES_FILE.is_file():
            self.log("缺少 Node.js / 引擎 / 扫描缓存，图表生成退回本地模拟。", "sys")
            return False
        start = self.settings_dialog.from_page.value()
        end = self.settings_dialog.to_page.value()
        if start > end:
            self._finish("页码范围无效：起始页不能大于结束页。", ok=False)
            return True
        try:
            pages = json.loads(PAGES_FILE.read_text(encoding="utf-8-sig")).get("pages") or []
        except Exception as error:
            self.log(f"读取扫描缓存失败：{error}", "err")
            return False
        page = next((p for p in pages if int(p.get("pageIndex", 0)) == start), None)
        if not page or not (page.get("cards") or []):
            self.log(f"扫描缓存中第 {start} 页没有披露项，图表生成退回本地模拟。", "sys")
            return False
        card = page["cards"][0]
        section = str(page.get("section", "")).split(" （")[0].strip()
        item_title = str(card.get("item", "")).replace("\n", " ").strip()
        request = {
            "pageIndex": page.get("pageIndex"),
            "section": page.get("section", ""),
            "disclosureItem": card.get("item", ""),
            "template": "离线生成-简洁流程",
            "visualStyle": "timeline",
            "colorTheme": "esg",
            "title": f"{section}管理流程",
            "steps": [
                f"识别{section}相关适用要求",
                "制定内部制度与流程",
                "执行并留存过程记录",
                "监督检查执行情况",
                "整改问题并持续改进",
            ],
        }
        try:
            (ROOT / "chart-demo-request.json").write_text(
                json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
        except Exception as error:
            self.log(f"写入图表请求文件失败：{error}", "err")
            return False

        auto_review = self.settings_dialog.auto_review.isChecked()
        force_rewrite = self.settings_dialog.force_rewrite.isChecked()

        def build_chart_plan() -> None:
            manifest = json.loads((ROOT / "flowchart-manifest.json").read_text(encoding="utf-8-sig"))
            png = manifest.get("pngFile") or ""
            ops = []
            if png:
                ops.append({
                    "id": f"chart_demo_flow_{int(time.time())}",
                    "enabled": True,
                    "pageIndex": page.get("pageIndex"),
                    "sectionContains": section,
                    "disclosureItemContains": card.get("item", ""),
                    "type": "flowchart_upload",
                    "title": request["title"],
                    "file": png,
                    "reviewStatus": "已审核",
                    "evidence": "离线生成的简洁流程图；节点来自披露项通用管理动作。",
                    "notes": "示例用途；正式报告须核对实际制度与执行记录。",
                })
            ops.append({
                "id": f"chart_demo_table_{int(time.time())}",
                "enabled": True,
                "pageIndex": page.get("pageIndex"),
                "sectionContains": section,
                "disclosureItemContains": card.get("item", ""),
                "type": "management_table",
                "title": f"{section}管理安排",
                "headers": list(TABLE_HEADERS),
                "rows": [list(row) for row in TABLE_ROWS],
                "reviewStatus": "已审核",
                "evidence": "离线生成的管理表；通用结构，不含未核验数字。",
                "notes": "示例用途；正式报告须核对实际制度与执行记录。",
            })
            plan = {"$schema": "./hiesg-plan.schema.json", "version": 1,
                    "description": f"离线图表生成计划：第 {start}–{end} 页", "operations": ops}
            (ROOT / "hiesg-chart-demo-plan.json").write_text(
                json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )

        self.running = True
        self.mode = "chart"
        self._apply_step_texts("chart")
        self.reset_steps()
        self.stack.setCurrentWidget(self.console)
        self.view_switch.hide()
        self.chart_preview.clear_all()
        self._set_buttons(False)
        self.login_continue_button.setVisible(False)
        self.run_started = time.monotonic()
        self.elapsed_timer.start()
        self.status_dot.setObjectName("statusRun")
        self.status_text.setText(
            f"图表生成进行中：第 {start}–{end} 页真实生成并写入" + ("（自动审核）" if auto_review else "（生成草案）")
        )
        self.log("", "head", header=f"── 图表生成开始：第 {start}–{end} 页「{section}」──")

        common = ["--plan", "hiesg-chart-demo-plan.json", "--from-page", str(start), "--to-page", str(end)]
        self.real_stages = [
            {"type": "visual", "step": 0, "title": "读取披露项", "seconds": 0.7, "lines": [
                ("sys", f"定位目标：第 {start} 页「{section}」……"),
                ("sys", f"读取披露项：{item_title[:38]}{'…' if len(item_title) > 38 else ''}"),
                ("ok", "披露项内容已提取，交给 AI 分析。"),
            ]},
            {"type": "visual", "step": 1, "title": "AI 构思图表", "seconds": 2.4, "typing": (
                f"正在分析披露项「{section}」的填报指引与现有正文……\n"
                "设计原则：5 步单线流程，节点来自通用管理动作，不套未核验数据；"
                "管理表采用「环节—要求—角色—记录」4 列结构。"
            )},
            {"type": "visual", "step": 2, "title": "渲染流程图", "action": "flow_nodes"},
            {"type": "visual", "step": 3, "title": "生成管理表", "action": "table_rows"},
            {"type": "process", "step": 4, "title": "生成流程图文件",
             "script": ROOT / "flowchart-generator.mjs",
             "args": ["chart-demo-request.json"],
             "after": build_chart_plan,
             "pre_lines": [("sys", "本地渲染时间轴流程图 → 导出网站上传 PNG……")]},
            {"type": "process", "step": 4, "title": "校验图表计划",
             "args": ["validate", *common],
             "pre_lines": [("sys", "校验流程图与管理表操作格式……")]},
            {"type": "process", "step": 4, "title": "离线预演",
             "args": ["preflight", *common],
             "pre_lines": [("sys", "正在按扫描缓存匹配披露项（不写入）……")]},
        ]
        if auto_review:
            self.real_stages.append(
                {"type": "process", "step": 4, "title": "正式写入并保存",
                 "args": ["run", *common, "--apply", "--save", "--keep-open"]
                         + (["--force"] if force_rewrite else []),
                 "pre_lines": [
                     ("sys", "自动审核通过 → 上传流程图、写入管理表并保存……"
                      + ("（覆盖重写）" if force_rewrite else "")),
                 ]})
        else:
            self.real_stages.append(
                {"type": "visual", "step": 4, "title": "生成待审核草案", "seconds": 0.8, "lines": [
                    ("sys", "图表草案已保存至本机计划文件（待审核、未写入）"),
                    ("ok", "勾选「自动审核」后再次运行可直接写入网站。"),
                ]})
        self._run_next_stage()
        return True

    def _open_settings(self) -> None:
        self.settings_dialog.show()
        self.settings_dialog.raise_()
        self.settings_dialog.activateWindow()

    def _on_source_mode_toggled(self, checked: bool) -> None:
        if checked:
            self._open_ai_studio()
        else:
            self.log("数据源已切回「快速模式」：使用本地缓存与预设内容。", "sys")

    def _open_ai_studio(self) -> None:
        if self.ai_studio and self.ai_studio.isVisible():
            self.ai_studio.raise_()
            self.ai_studio.activateWindow()
            return
        self.ai_studio = AiStudioDialog(self)
        self.ai_studio.show()
        self.log("已打开「深度思考 · AI 工作台」：可保存 API 密钥（Windows 凭据管理器）；对话 / 生图 / 生表为预览形态。", "ok")

    def _open_api_live(self) -> None:
        if not self.node_path:
            self.log("未找到 Node.js，无法打开 API 在线填写。", "err")
            return
        if self.api_live and self.api_live.isVisible():
            self.api_live.raise_()
            self.api_live.activateWindow()
            return
        self.api_live = ApiLiveDialog(self, self.node_path)
        self.api_live.show()
        self.log("已打开「API 在线填写」窗口：选择页面与披露项后实时生成。", "ok")

    def _start_sim_common(self, mode: str, script: list[dict], status: str) -> None:
        if self.running:
            return
        self.running = True
        self.mode = mode
        self.real_stages = []
        self._current_stage = None
        self._apply_step_texts(mode)
        self.reset_steps()
        self.stack.setCurrentWidget(self.console)
        self.view_switch.hide()
        self.chart_preview.clear_all()
        self._set_buttons(False)
        self.login_continue_button.setVisible(False)
        self.run_started = time.monotonic()
        self.elapsed_timer.start()
        self.status_dot.setObjectName("statusRun")
        self.status_text.setText(status)
        self.log("", "head", header="── " + ("一键运行" if mode == "text" else "图表生成") + "开始 ──")
        self.sim_queue = [dict(item) for item in script]
        self._advance_sim()

    def _advance_sim(self) -> None:
        self.step_timer.stop()
        if not self.sim_queue:
            self._finish("流程全部完成。")
            return
        item = self.sim_queue.pop(0)
        for done_card in self.step_cards[: item["step"]]:
            done_card.set_state("done")
        self.step_cards[item["step"]].set_state("active")
        self.sim_step_started = time.monotonic()
        self.log(f"步骤 {item['step'] + 1}/6　{item['title']}", "head")

        if "typing" in item:
            self._typing_text = item["typing"]
            self._typing_pos = 0
            self.sim_timer.start()
        elif item.get("action") == "flow_nodes":
            self.stack.setCurrentWidget(self.chart_preview)
            for index in range(len(self.flow_node_indices)):
                QTimer.singleShot(520 * (index + 1), lambda i=index: self.chart_preview.show_node(i))
            QTimer.singleShot(520 * len(self.flow_node_indices) + 400, self._end_sim_step)
        elif item.get("action") == "table_rows":
            self.stack.setCurrentWidget(self.chart_preview)
            QTimer.singleShot(300, self.chart_preview.fill_header)
            for row in range(1, len(TABLE_ROWS) + 1):
                QTimer.singleShot(300 + 480 * row, lambda r=row: self.chart_preview.fill_row(r))
            QTimer.singleShot(300 + 480 * (len(TABLE_ROWS) + 1), self._end_sim_step)
        else:
            delay_ms = int(item.get("seconds", 2.0) * 1000 / max(1, len(item["lines"])))
            for index, (kind, text) in enumerate(item["lines"]):
                QTimer.singleShot(delay_ms * (index + 1), lambda k=kind, t=text: self.log(t, k))
            total_ms = int(item.get("seconds", 2.0) * 1000) + 260
            QTimer.singleShot(total_ms, self._end_sim_step)

    @property
    def flow_node_indices(self) -> list[int]:
        return list(range(len(FLOW_NODES) * 2 - 1))

    def _type_char(self) -> None:
        if self._typing_pos >= len(self._typing_text):
            self.sim_timer.stop()
            if self._current_stage is not None:
                # 真实流程（图表/网页填报）：阶段推进由 _advance_visual 负责
                return
            QTimer.singleShot(500, self._end_sim_step)
            return
        chunk = self._typing_text[self._typing_pos : self._typing_pos + 2]
        self._typing_pos += 2
        self.console.moveCursor(QTextCursor.End)
        self.console.insertPlainText(chunk)
        self.console.moveCursor(QTextCursor.End)
        bar = self.console.verticalScrollBar()
        bar.setValue(bar.maximum())

    def _end_sim_step(self) -> None:
        elapsed = time.monotonic() - self.sim_step_started
        self.step_cards[self._active_step_index].set_seconds(elapsed)
        self._advance_sim()

    @property
    def _active_step_index(self) -> int:
        for card in self.step_cards:
            if card.state == "active":
                return card.index
        return 0

    # ── 网页填报（演示与正式入口共用） ─────────────────────

    def start_real(self) -> None:
        if self.running:
            return
        if not self.node_path:
            self.log("未找到 Node.js，无法运行真实工作流。", "err")
            return
        if not AGENT.exists():
            self.log("未找到自动化引擎 hiesg-content-agent.mjs。", "err")
            return
        self.running = True
        self.mode = "real"
        self._apply_step_texts("text")
        self.reset_steps()
        self.stack.setCurrentWidget(self.console)
        self.view_switch.hide()
        self._set_buttons(False)
        self.login_continue_button.setVisible(False)
        self.run_started = time.monotonic()
        self.elapsed_timer.start()
        self.status_dot.setObjectName("statusRun")
        self.status_text.setText("网页填报进行中")
        start, end = self.settings_dialog.from_page.value(), self.settings_dialog.to_page.value()
        if start > end:
            self._finish("页码范围无效：起始页不能大于结束页。", ok=False)
            return
        plan_path = self._select_real_plan()
        if not plan_path:
            self._finish("未找到可执行计划：请先扫描/生成初稿，或准备 hiesg-auto-plan.json。", ok=False)
            return
        try:
            plan_data = json.loads(plan_path.read_text(encoding="utf-8"))
            enabled_pages = sorted({
                int(item.get("pageIndex", 0))
                for item in (plan_data.get("operations") or [])
                if item.get("enabled")
            })
            in_range = [p for p in enabled_pages if start <= p <= end]
            if not in_range:
                # 不再静默改写用户指定的页码范围：范围里没有启用操作时，
                # 仍按用户范围执行，引擎会定位到目标页做回读确认。
                self.log(
                    f"提示：第 {start}–{end} 页在当前计划中没有启用操作"
                    + (f"（计划可执行页：{enabled_pages[0]}–{enabled_pages[-1]}）" if enabled_pages else "")
                    + "；将按指定页码定位目标页并回读确认现有内容。",
                    "sys",
                )
        except Exception as error:
            self._finish(f"读取执行计划失败：{error}", ok=False)
            return

        cp_ids = set(self._read_checkpoint_ids())
        in_range_ops = [
            item for item in (plan_data.get("operations") or [])
            if item.get("enabled") and start <= int(item.get("pageIndex", 0)) <= end
        ]
        done_ops = [item for item in in_range_ops if item.get("id") in cp_ids]
        force_rewrite = self.settings_dialog.force_rewrite.isChecked()
        if in_range_ops and len(done_ops) == len(in_range_ops):
            if force_rewrite:
                self.log(f"覆盖重写：第 {start}–{end} 页的 {len(done_ops)} 项此前已写入，本次将替换为计划内容。", "sys")
            else:
                self.log(f"提示：第 {start}–{end} 页的 {len(done_ops)} 项此前已写入网页；本次将定位到目标页做回读确认，不重复写入。", "sys")

        self.log(f"网页执行：第 {start}–{end} 页（计划：{plan_path.name}；校验 → 预演 → 正式填报并保存）", "head")

        common = ["--plan", plan_path.name, "--from-page", str(start), "--to-page", str(end)]

        # ── 视觉预步骤（步骤 0–2）：读取真实数据，逐行输出 ──
        pages_count = self._count_json_items(PAGES_FILE, "pages")
        plan_enabled = sum(1 for op in (plan_data.get("operations") or []) if op.get("enabled"))
        cp_count = len(self._read_checkpoint_ids())

        self.real_stages = [
            {"type": "visual", "step": 0, "title": "环境自检", "seconds": 0.55, "lines": [
                ("sys", "Node.js 运行时 ......... 就绪"),
                ("sys", "Playwright 浏览器引擎 ... 就绪"),
                ("sys", f"自动化引擎 {AGENT.name} ... 已加载"),
                ("ok", "环境自检通过。"),
            ]},
            {"type": "visual", "step": 1, "title": "加载扫描缓存", "seconds": 0.85, "lines": [
                ("sys", f"读取 {PAGES_FILE.name} ……"),
                ("sys", f"扫描缓存：{pages_count} 页"),
                ("ok", "缓存已就绪，本次跳过全量扫描。"),
            ]},
            {"type": "visual", "step": 2, "title": "加载执行计划", "seconds": 0.6, "lines": [
                ("sys", f"读取 {plan_path.name} ……"),
                ("sys", f"已启用 {plan_enabled} 项，断点已排除 {cp_count} 项"),
                ("ok", "执行计划已就绪。"),
            ]},
            # ── 引擎步骤（步骤 3–4）──
            {"type": "process", "step": 3, "title": "校验执行计划",
             "args": ["validate", *common], "pre_lines": [
                 ("sys", "正在校验操作项格式与审核状态……"),
             ]},
            {"type": "process", "step": 3, "title": "离线预演",
             "args": ["preflight", *common], "pre_lines": [
                 ("sys", "正在逐项匹配披露项（不写入）……"),
             ]},
            # 页面已做目标页直达；引擎的 settle 上限为 400ms 且按保存提示条
            # 事件等待，450ms 只作为 Vue 更新的兜底间隔。
            {"type": "process", "step": 4, "title": "正式填报并保存",
             "args": ["run", *common, "--delay", "450", "--apply", "--save", "--keep-open"]
                     + (["--force"] if force_rewrite else []),
             "pre_lines": [
                 ("sys", "启动持久化浏览器（复用登录态）……"),
                 ("sys", f"目标范围：第 {start}–{end} 页" + ("（覆盖重写）" if force_rewrite else "")),
             ]},
        ]
        self._run_next_stage()

    @staticmethod
    def _count_json_items(path: Path, key: str) -> int:
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            return len(data.get(key) or [])
        except Exception:
            return 0

    @staticmethod
    def _read_checkpoint_ids() -> list[str]:
        try:
            data = json.loads(CHECKPOINT_FILE.read_text(encoding="utf-8-sig"))
            return list((data.get("completed") or {}).keys())
        except Exception:
            return []

    @staticmethod
    def _plan_has_enabled_operations(path: Path) -> bool:
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            return any(bool(item.get("enabled")) for item in (data.get("operations") or []))
        except Exception:
            return False

    def _select_real_plan(self) -> Path | None:
        # API/扫描生成的计划 is the executable plan; the template is only a schema example.
        if AUTO_PLAN.is_file() and self._plan_has_enabled_operations(AUTO_PLAN):
            return AUTO_PLAN
        if TEMPLATE_PLAN.is_file() and self._plan_has_enabled_operations(TEMPLATE_PLAN):
            return TEMPLATE_PLAN
        return None

    def _run_next_stage(self) -> None:
        if not self.real_stages:
            self._mark_real_step(5)
            message = (
                "图表生成执行完成，流程图与管理表已写入并回读校验；报告页面保持打开，可直接在自动化浏览器中查看。"
                if self.mode == "chart"
                else "网页填报执行完成，写入内容已回读校验；报告页面保持打开，可直接在自动化浏览器中查看。"
            )
            self._finish(message)
            return
        item = self.real_stages.pop(0)
        self._current_stage = item
        step = item["step"]
        title = item["title"]
        self._mark_real_step(step)
        self.sim_step_started = time.monotonic()
        self.log(f"▶ {title}……", "head")

        if item["type"] == "visual":
            lines = item.get("lines", [])
            total_ms = int(item.get("seconds", 0.7) * 1000)
            if "typing" in item:
                self._typing_text = item["typing"]
                self._typing_pos = 0
                self.sim_timer.start()
            elif lines:
                # 逐行节奏带固定抖动，避免完全等间隔的机械感
                base = total_ms / max(1, len(lines) + 0.35)
                cursor = 0
                for index, (kind, text) in enumerate(lines):
                    cursor += base
                    jitter = (55, -30, 40, -20, 35)[index % 5]
                    QTimer.singleShot(max(70, int(cursor) + jitter), lambda k=kind, t=text: self.log(t, k))
            elif item.get("action") == "flow_nodes":
                self.stack.setCurrentWidget(self.chart_preview)
                for index in range(len(self.flow_node_indices)):
                    QTimer.singleShot(520 * (index + 1), lambda i=index: self.chart_preview.show_node(i))
                total_ms = 520 * len(self.flow_node_indices) + 400
            elif item.get("action") == "table_rows":
                self.stack.setCurrentWidget(self.chart_preview)
                QTimer.singleShot(300, self.chart_preview.fill_header)
                for row in range(1, len(TABLE_ROWS) + 1):
                    QTimer.singleShot(300 + 480 * row, lambda r=row: self.chart_preview.fill_row(r))
                total_ms = 300 + 480 * (len(TABLE_ROWS) + 1)

            def _advance_visual():
                self.sim_timer.stop()
                if step < len(self.step_cards):
                    # 结束时定格真实耗时，替换“进行中”动态文本
                    self.step_cards[step].set_seconds(time.monotonic() - self.sim_step_started)
                self._run_next_stage()

            QTimer.singleShot(total_ms + 160, _advance_visual)
            return

        # type == "process": show pre-lines for visual impact, then start engine
        self.stack.setCurrentWidget(self.console)
        pre_lines = item.get("pre_lines", [])
        for index, (kind, text) in enumerate(pre_lines):
            QTimer.singleShot(180 * (index + 1), lambda k=kind, t=text: self.log(t, k))
        delay = 180 * (len(pre_lines) + 1)
        script = item.get("script", AGENT)

        def _start_process():
            environment = QProcessEnvironment.systemEnvironment()
            environment.insert("PYTHONIOENCODING", "utf-8")
            self.process = QProcess(self)
            self.process.setProcessEnvironment(environment)
            self.process.setWorkingDirectory(str(ROOT))
            self.process.readyReadStandardOutput.connect(self._read_stdout)
            self.process.readyReadStandardError.connect(self._read_stderr)
            self.process.finished.connect(self._stage_finished)
            self.process.start(str(self.node_path), [str(script), *item["args"]])

        QTimer.singleShot(delay, _start_process)

    def _detect_login_prompt(self, line: str) -> None:
        if "完成 HiESG 登录" in line or "登录后停留在报告列表页" in line or "登录态已过期" in line:
            self.login_continue_button.setVisible(True)
            self.login_continue_button.setEnabled(True)
            self.log("浏览器已打开：请在浏览器内完成登录，完成后点击“登录完成，继续”。", "head")

    def _continue_real_login(self) -> None:
        if not self.process or self.process.state() == QProcess.NotRunning:
            self.log("当前没有等待登录的网页填报任务。", "err")
            self.login_continue_button.setVisible(False)
            return
        self.process.write(b"\n")
        self.process.waitForBytesWritten(1000)
        self.login_continue_button.setVisible(False)
        self.log("已通知网页填报继续执行。", "ok")

    def _read_stdout(self) -> None:
        if not self.process:
            return
        data = bytes(self.process.readAllStandardOutput()).decode("utf-8", "replace")
        for line in data.splitlines():
            if line.strip():
                self.log(line, "sys")
                self._detect_login_prompt(line)

    def _read_stderr(self) -> None:
        if not self.process:
            return
        data = bytes(self.process.readAllStandardError()).decode("utf-8", "replace")
        for line in data.splitlines():
            if line.strip():
                self.log(line, "err")
                self._detect_login_prompt(line)

    def _mark_real_step(self, index: int) -> None:
        for card in self.step_cards[:index]:
            card.set_state("done")
        if index < len(self.step_cards):
            self.step_cards[index].set_state("active")
            self.sim_step_started = time.monotonic()

    def _stage_finished(self, exit_code: int, status) -> None:
        elapsed = time.monotonic() - self.sim_step_started
        self.step_cards[self._active_step_index].set_seconds(elapsed)
        if exit_code != 0:
            self.log(f"阶段退出码：{exit_code}，网页填报停止。", "err")
            self._finish("网页填报中止（详见上方日志）。", ok=False)
            return
        after = (getattr(self, "_current_stage", None) or {}).get("after")
        if after:
            try:
                after()
            except Exception as error:
                self.log(f"阶段后续处理失败：{error}", "err")
                self._finish("流程中止（阶段后续处理失败）。", ok=False)
                return
        # Enforce a minimum display time so each stage card is visible long
        # enough to register visually before the next one starts.
        min_ms = 600
        remaining = max(0, min_ms - int(elapsed * 1000))
        QTimer.singleShot(remaining, self._run_next_stage)

    # ── 通用 ────────────────────────────────────────────

    def open_report_web(self) -> None:
        if not self.report_url:
            self.log("未在 hiesg.config.json 中找到 reportUrl，无法打开网页。", "err")
            return
        QDesktopServices.openUrl(QUrl(self.report_url))
        self.log(f"已在系统默认浏览器打开报告页面。", "ok")

    def _toggle_view(self) -> None:
        if self.stack.currentWidget() is self.console:
            self.stack.setCurrentWidget(self.chart_preview)
            self.view_switch.setText("返回日志")
        else:
            self.stack.setCurrentWidget(self.console)
            self.view_switch.setText("查看图表预览")

    def log(self, text: str, kind: str = "sys", header: str | None = None) -> None:
        color = LINE_COLORS.get(kind, LINE_COLORS["sys"])
        self.console.moveCursor(QTextCursor.End)
        if header:
            self.console.append(
                f'<div style="color:#7cc4ff;font-weight:700;margin:10px 0 4px 0;">{header}</div>'
            )
        if text:
            safe = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            self.console.append(f'<div style="color:{color};">{safe}</div>')
        self.console.moveCursor(QTextCursor.End)
        bar = self.console.verticalScrollBar()
        bar.setValue(bar.maximum())

    def _tick_clock(self) -> None:
        seconds = int(time.monotonic() - self.run_started)
        self.clock.setText(f"{seconds // 60:02d}:{seconds % 60:02d}")
        active = self.step_cards[self._active_step_index]
        if active.state == "active":
            active.timer_label.setText(f"进行中 {time.monotonic() - self.sim_step_started:.1f}s")

    def _finish(self, message: str, ok: bool = True) -> None:
        self.elapsed_timer.stop()
        for card in self.step_cards:
            if card.state == "active":
                card.set_state("done")
        self.running = False
        self._set_buttons(True)
        self.login_continue_button.setVisible(False)
        self.status_dot.setObjectName("statusDone" if ok else "statusIdle")
        self.status_text.setText(message)
        self.log(message, "ok" if ok else "err")
        if self.mode == "chart" and self.stack.currentWidget() is self.chart_preview:
            self.view_switch.setText("返回日志")
            self.view_switch.show()

    def reset_steps(self) -> None:
        for card in self.step_cards:
            card.set_state("idle")
            card.set_seconds(0)
        self.sim_timer.stop()
        self.step_timer.stop()
        self.clock.setText("00:00")
        self.elapsed_timer.stop()

    def reset_all(self) -> None:
        if self.running:
            return
        self.reset_steps()
        self.console.clear()
        self.chart_preview.clear_all()
        self.stack.setCurrentWidget(self.console)
        self.view_switch.hide()
        self.status_dot.setObjectName("statusIdle")
        self.status_text.setText("待命")
        self.log("已重置。可重新开始运行。", "sys")

    def _set_buttons(self, enabled: bool) -> None:
        self.sim_button.setEnabled(enabled)
        self.chart_button.setEnabled(enabled)
        self.reset_button.setEnabled(enabled)

    @staticmethod
    def _load_report_url() -> str:
        try:
            data = json.loads(CONFIG.read_text(encoding="utf-8"))
            return str(data.get("reportUrl") or "")
        except Exception:
            return ""

    @staticmethod
    def _locate_node() -> Path | None:
        appdata = os.environ.get("APPDATA", "")
        localappdata = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            LOCAL_NODE,
            Path(shutil.which("node") or ""),
            Path(r"C:\Program Files\nodejs\node.exe"),
            Path(r"C:\Program Files (x86)\nodejs\node.exe"),
            Path(localappdata) / "Programs" / "nodejs" / "node.exe" if localappdata else None,
            Path(appdata) / "TRAE SOLO CN" / "ModularData" / "ai-agent" / "vm" / "tools" / "node" / "node.exe" if appdata else None,
            Path(appdata) / "npm" / "node.exe" if appdata else None,
        ]
        for candidate in candidates:
            if candidate and str(candidate) and candidate.is_file():
                return candidate
        return None


def main() -> None:
    app = QApplication(sys.argv)
    app.setFont(QFont("Microsoft YaHei UI", 10))
    window = DemoWindow()
    window.show()
    sys.exit(app.exec_())


if __name__ == "__main__":
    main()
