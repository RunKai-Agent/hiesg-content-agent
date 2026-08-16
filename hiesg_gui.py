from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlparse

from PyQt5.QtCore import QProcess, QProcessEnvironment, QTimer, Qt, QUrl
from PyQt5.QtGui import QDesktopServices, QFont, QPixmap, QTextCursor
from PyQt5.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFrame,
    QFormLayout,
    QGridLayout,
    QGroupBox,
    QHeaderView,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QProgressBar,
    QPlainTextEdit,
    QScrollArea,
    QSizePolicy,
    QSpinBox,
    QStatusBar,
    QTabWidget,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)


APP_TITLE = "HiESG 智能填报助手"
# 打包成单文件 EXE 后，以 EXE 所在目录作为自动化工作目录；源码运行时则以源码目录为准。
ROOT = (
    Path(sys.executable).resolve().parent
    if getattr(sys, "frozen", False)
    else Path(__file__).resolve().parent
)
AGENT = ROOT / "hiesg-content-agent.mjs"
GENERATOR = ROOT / "generate-draft-plan.mjs"
PLAN = ROOT / "hiesg-auto-plan.json"
PAGES = ROOT / "hiesg-pages.json"
CHECKPOINT = ROOT / "hiesg-content-checkpoint.json"
API_GENERATOR = ROOT / "openai-plan-generator.mjs"
API_CHUNK_MERGER = ROOT / "api-chunk-plan-merger.mjs"
API_CHUNK_REVIEW = ROOT / "API已生成内容直接填报清单.md"
COMPANY_FACTS = ROOT / "company-facts.json"
CASE_STYLE_SCANNER = ROOT / "case-style-corpus-scanner.mjs"
CASE_STYLE_CORPUS = ROOT / "hiesg-case-style-corpus.json"
STYLE_REWRITE_RESULT = ROOT / "hiesg-style-rewrite-result.json"
API_ASSISTANT = ROOT / "openai-assistant.mjs"
API_DIAGNOSTIC = ROOT / "openai-api-diagnostic.mjs"
API_ASSISTANT_REQUEST = ROOT / "api-assistant-request.json"
API_ASSISTANT_RESPONSE = ROOT / "api-assistant-response.json"
API_IMAGE_DIR = ROOT / "api-generated-images"
API_ARTIFACT_GENERATOR = ROOT / "api-artifact-generator.mjs"
API_ARTIFACT_REQUEST = ROOT / "api-artifact-request.json"
API_ARTIFACT_RESULT = ROOT / "hiesg-api-artifact-result.json"
API_ARTIFACT_PLAN = ROOT / "hiesg-api-artifact-plan.json"
API_ARTIFACT_REVIEW = ROOT / "API图表生成复核.md"
API_BATCH_GENERATOR = ROOT / "api-batch-artifact-generator.mjs"
API_BATCH_RESULT = ROOT / "hiesg-batch-artifact-result.json"
API_BATCH_PLAN = ROOT / "hiesg-batch-artifact-plan.json"
API_BATCH_REVIEW = ROOT / "API批量图表复核.md"
SITE_ANALYZER = ROOT / "site-feasibility-analyzer.mjs"
SITE_ANALYSIS = ROOT / "site-feasibility.json"
FLOWCHART_GENERATOR = ROOT / "flowchart-generator.mjs"
FLOWCHART_REQUEST = ROOT / "flowchart-request.json"
FLOWCHART_MANIFEST = ROOT / "flowchart-manifest.json"
FLOWCHART_PLAN = ROOT / "hiesg-flowchart-plan.json"
FLOWCHART_DIR = ROOT / "flowcharts"
FLOWCHART_GALLERY = FLOWCHART_DIR / "template-gallery" / "latest-gallery.json"
FLOW_STYLE_LABELS = {
    "timeline": "现代时间轴",
    "cycle": "环形闭环",
    "staircase": "阶梯进阶",
    "swimlane": "双层泳道",
    "radial": "中心辐射",
    "cards": "商务卡片",
}
FLOW_THEME_LABELS = {
    "esg": "ESG 蓝绿",
    "ocean": "深海蓝",
    "forest": "自然绿",
    "gold": "暖金灰",
    "violet": "紫蓝科技",
}


def suggested_plan_range() -> tuple[int, int]:
    """Return the enabled page range instead of the old hard-coded 3–33."""
    try:
        data = json.loads(PLAN.read_text(encoding="utf-8-sig"))
        pages = sorted({
            int(item.get("pageIndex", 0))
            for item in (data.get("operations") or [])
            if item.get("enabled") and int(item.get("pageIndex", 0)) > 0
        })
        if pages:
            return pages[0], pages[-1]
    except Exception:
        pass
    return 1, 1


CASE_SCANNER = ROOT / "case-reference-scanner.mjs"
CASE_GENERATOR = ROOT / "case-reference-generator.mjs"
CASE_REFERENCE = ROOT / "hiesg-case-reference.json"
CASE_RESULT = ROOT / "hiesg-case-generated.json"
CASE_PLAN = ROOT / "hiesg-case-artifact-plan.json"
CASE_REVIEW = ROOT / "案例参考生成复核.md"
CASE_DIR = ROOT / "case-references"
LOG_DIR = ROOT / "gui-logs"
LOCAL_NODE = ROOT / "runtime" / "node.exe"
CODEX_NODE = Path(
    r"C:\Users\51329\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
)
PROXY_ENV_NAMES = (
    # Node's environment proxy support gives lowercase variables precedence when
    # both variants exist, so detection/removal must follow the same order.
    "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY", "http_proxy", "HTTP_PROXY"
)


def _remove_proxy_environment(environment: QProcessEnvironment) -> None:
    for name in PROXY_ENV_NAMES:
        environment.remove(name)


def _configured_https_proxy(environment: QProcessEnvironment) -> str:
    for name in PROXY_ENV_NAMES:
        value = environment.value(name).strip()
        if value:
            return value
    return ""


def _local_proxy_is_available(proxy_url: str) -> bool | None:
    if not proxy_url:
        return None
    parsed = urlparse(proxy_url if "://" in proxy_url else f"http://{proxy_url}")
    host = (parsed.hostname or "").lower()
    if host not in {"localhost", "127.0.0.1", "::1"}:
        return None
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        with socket.create_connection((host, port), timeout=0.35):
            return True
    except OSError:
        return False


def configure_api_network_environment(environment: QProcessEnvironment, mode: str) -> str:
    normalized = mode if mode in {"auto", "direct", "proxy"} else "auto"
    if normalized == "direct":
        _remove_proxy_environment(environment)
        environment.insert("NODE_USE_ENV_PROXY", "0")
        return "已按设置使用直连；API 子进程不读取环境代理。"
    if normalized == "proxy":
        environment.insert("NODE_USE_ENV_PROXY", "1")
        return "已按设置使用环境代理。"
    proxy_url = _configured_https_proxy(environment)
    proxy_available = _local_proxy_is_available(proxy_url)
    if proxy_available is False:
        _remove_proxy_environment(environment)
        environment.insert("NODE_USE_ENV_PROXY", "0")
        return "检测到本机代理端口未监听，已自动绕过代理并改用直连。"
    if proxy_url:
        environment.insert("NODE_USE_ENV_PROXY", "1")
        return "检测到可用或远程环境代理，API 子进程将使用代理。"
    environment.insert("NODE_USE_ENV_PROXY", "0")
    return "未检测到环境代理，API 子进程将使用直连。"


def locate_node() -> Path | None:
    candidates = [
        LOCAL_NODE,
        Path(shutil.which("node") or ""),
        Path(r"C:\Program Files\nodejs\node.exe"),
        CODEX_NODE,
    ]
    for candidate in candidates:
        if str(candidate) and candidate.is_file():
            return candidate
    return None


def load_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return fallback


def normalize_ui_text(value) -> str:
    return re.sub(r"\s+", " ", str(value or "").replace("\u00a0", " ")).strip()


class MetricCard(QFrame):
    def __init__(self, title: str, value: str = "-") -> None:
        super().__init__()
        self.setObjectName("metricCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 12, 16, 12)
        label = QLabel(title)
        label.setObjectName("metricTitle")
        self.value_label = QLabel(value)
        self.value_label.setObjectName("metricValue")
        layout.addWidget(label)
        layout.addWidget(self.value_label)

    def set_value(self, value: str) -> None:
        self.value_label.setText(value)


class SectionGroup(QGroupBox):
    """带标题的轻量分组容器，用于侧边栏标签页内的视觉分区。"""

    def __init__(self, title: str = "") -> None:
        super().__init__(title)
        self.setObjectName("sectionGroup")
        self._layout = QVBoxLayout(self)
        self._layout.setContentsMargins(14, 18, 14, 14)
        self._layout.setSpacing(8)

    def addWidget(self, widget, *args, **kwargs) -> None:  # noqa: N802
        self._layout.addWidget(widget, *args, **kwargs)

    def addLayout(self, layout, *args, **kwargs) -> None:  # noqa: N802
        self._layout.addLayout(layout, *args, **kwargs)

    def addStretch(self, stretch: int = 0) -> None:  # noqa: N802
        self._layout.addStretch(stretch)


class HiESGWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.node = locate_node()
        self.process: QProcess | None = None
        self.queue: list[dict] = []
        self.total_jobs = 0
        self.done_jobs = 0
        self.current_job: dict | None = None
        self.log_handle = None
        self.current_log_path: Path | None = None
        self._layout_mode: str | None = None
        self.site_waiting_login = False
        self.site_output_buffer = ""
        self.api_conversation_id: str | None = None
        self.api_conversation_history: list[dict[str, str]] = []
        self.api_pending_message: dict[str, str] | None = None
        self.api_last_image_path: Path | None = None
        self.api_output_buffer = ""
        self.api_last_error = ""
        self._custom_api_base_url = ""
        self._flow_preview_source: QPixmap | None = None

        self.setWindowTitle(APP_TITLE)
        self.setMinimumSize(620, 480)
        screen = QApplication.primaryScreen().availableGeometry()
        self.resize(min(1180, int(screen.width() * 0.88)), min(800, int(screen.height() * 0.88)))
        self._build_ui()
        self._load_api_settings()
        self._apply_style()
        self.refresh_metrics()
        self._show_flowchart_preview()
        self.set_running(False)
        self.statusBar().showMessage("就绪")

    def _build_ui(self) -> None:
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.NoFrame)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarAsNeeded)
        scroll.setVerticalScrollBarPolicy(Qt.ScrollBarAsNeeded)
        self.setCentralWidget(scroll)

        root = QWidget()
        root.setMinimumWidth(560)
        scroll.setWidget(root)
        shell = QHBoxLayout(root)
        shell.setContentsMargins(0, 0, 0, 0)
        shell.setSpacing(0)
        main_panel = QWidget()
        main_panel.setObjectName("mainPanel")
        shell.addWidget(main_panel, 3)
        outer = QVBoxLayout(main_panel)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(12)

        title = QLabel(APP_TITLE)
        title.setObjectName("pageTitle")
        subtitle = QLabel("扫描 → 自动生成审慎初稿 → 离线预演 → 分页填写 → 保存与回读校验")
        subtitle.setObjectName("subtitle")
        subtitle.setWordWrap(True)
        header = QWidget()
        header.setObjectName("headerBar")
        header_layout = QVBoxLayout(header)
        header_layout.setContentsMargins(24, 16, 24, 14)
        header_layout.setSpacing(2)
        header_layout.addWidget(title)
        header_layout.addWidget(subtitle)
        outer.addWidget(header)

        content = QWidget()
        content.setObjectName("contentArea")
        content_layout = QVBoxLayout(content)
        content_layout.setContentsMargins(24, 6, 24, 18)
        content_layout.setSpacing(12)
        outer.addWidget(content, 1)

        self.metrics_layout = QGridLayout()
        self.metrics_layout.setSpacing(12)
        self.pages_card = MetricCard("已扫描页面")
        self.items_card = MetricCard("披露项")
        self.plan_card = MetricCard("自动初稿")
        self.checkpoint_card = MetricCard("断点已完成")
        self.metric_cards = (self.pages_card, self.items_card, self.plan_card, self.checkpoint_card)
        for card in self.metric_cards:
            card.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Preferred)
        content_layout.addLayout(self.metrics_layout)

        controls = QGroupBox("运行控制")
        controls_layout = QVBoxLayout(controls)
        controls_layout.setContentsMargins(14, 18, 14, 14)
        controls_layout.setSpacing(10)

        # ── 页码范围（始终水平排列）──
        range_row = QHBoxLayout()
        range_row.setSpacing(8)
        suggested_from, suggested_to = suggested_plan_range()
        self.from_label = QLabel("指定/起始页")
        self.from_page = QSpinBox()
        self.from_page.setRange(1, 999)
        self.from_page.setValue(suggested_from)
        self.to_label = QLabel("结束页")
        self.to_page = QSpinBox()
        self.to_page.setRange(1, 999)
        self.to_page.setValue(suggested_to)
        self.regenerate = QCheckBox("填报前重新生成初稿")
        self.regenerate.setChecked(True)
        range_row.addWidget(self.from_label)
        range_row.addWidget(self.from_page)
        range_row.addSpacing(12)
        range_row.addWidget(self.to_label)
        range_row.addWidget(self.to_page)
        range_row.addSpacing(12)
        range_row.addWidget(self.regenerate)
        range_row.addStretch()
        controls_layout.addLayout(range_row)

        # ── 工作流按钮（响应式网格）──
        workflow_group = QGroupBox("工作流步骤")
        self.controls_layout = QGridLayout(workflow_group)
        self.controls_layout.setHorizontalSpacing(10)
        self.controls_layout.setVerticalSpacing(8)
        self.doctor_button = QPushButton("环境自检")
        self.doctor_button.clicked.connect(self.run_doctor)
        self.scan_button = QPushButton("① 扫描并生成初稿")
        self.scan_button.clicked.connect(self.scan_and_generate)
        self.validate_button = QPushButton("② 校验与离线预演")
        self.validate_button.clicked.connect(self.validate_and_preflight)
        self.apply_button = QPushButton("③ 快速连续填报")
        self.apply_button.setObjectName("primaryButton")
        self.apply_button.clicked.connect(self.one_click_apply)
        self.current_page_apply_button = QPushButton("④ 仅填报当前指定页")
        self.current_page_apply_button.setToolTip("把起始页作为当前指定页，自动将结束页同步为同一页，只填报这一页。")
        self.current_page_apply_button.clicked.connect(self.apply_current_page)
        self.continue_button = QPushButton("登录完成，继续")
        self.continue_button.setObjectName("continueButton")
        self.continue_button.clicked.connect(self.continue_after_login)
        self.stop_button = QPushButton("停止当前任务")
        self.stop_button.setObjectName("dangerButton")
        self.stop_button.clicked.connect(self.stop_task)
        controls_layout.addWidget(workflow_group)

        # ── 工具按钮（水平排列）──
        tool_row = QHBoxLayout()
        tool_row.setSpacing(8)
        self.open_logs_button = QPushButton("打开日志文件夹")
        self.open_logs_button.clicked.connect(lambda: self.open_path(LOG_DIR))
        self.open_folder_button = QPushButton("打开程序文件夹")
        self.open_folder_button.clicked.connect(lambda: self.open_path(ROOT))
        tool_row.addWidget(self.open_logs_button)
        tool_row.addWidget(self.open_folder_button)
        tool_row.addStretch()
        controls_layout.addLayout(tool_row)

        content_layout.addWidget(controls)

        progress_row = QHBoxLayout()
        self.task_label = QLabel("当前任务：无")
        self.task_label.setObjectName("taskLabel")
        self.progress = QProgressBar()
        self.progress.setTextVisible(True)
        self.progress.setRange(0, 1)
        self.progress.setValue(0)
        progress_row.addWidget(self.task_label, 2)
        progress_row.addWidget(self.progress, 3)
        content_layout.addLayout(progress_row)

        log_group = QGroupBox("实时日志")
        log_layout = QVBoxLayout(log_group)
        self.log_view = QPlainTextEdit()
        self.log_view.setReadOnly(True)
        self.log_view.setLineWrapMode(QPlainTextEdit.NoWrap)
        log_font = QFont("Consolas")
        log_font.setStyleHint(QFont.Monospace)
        log_font.setPointSize(10)
        self.log_view.setFont(log_font)
        self.log_view.setMinimumHeight(220)
        log_layout.addWidget(self.log_view)
        content_layout.addWidget(log_group, 1)

        notice = QLabel(
            "安全边界：不覆盖已有正文；不自动提交或发布；不生成未经核验的具体金额、人数、事故、处罚或认证结论。"
        )
        notice.setObjectName("notice")
        notice.setWordWrap(True)
        content_layout.addWidget(notice)

        self.sidebar = self._build_sidebar()
        self.sidebar.setObjectName("assistantSidebar")
        self.sidebar.setMinimumWidth(320)
        self.sidebar.setMaximumWidth(480)
        sidebar_wrap = QWidget()
        sidebar_wrap.setObjectName("sidebarWrap")
        sidebar_wrap_layout = QVBoxLayout(sidebar_wrap)
        sidebar_wrap_layout.setContentsMargins(0, 0, 0, 0)
        sidebar_wrap_layout.setSpacing(0)
        sidebar_wrap_layout.addWidget(self.sidebar)
        shell.addWidget(sidebar_wrap, 1)

        self.setStatusBar(QStatusBar())
        self._apply_responsive_layout(max(560, self.width() - self.sidebar.width()))

    def _build_sidebar(self) -> QWidget:
        tabs = QTabWidget()
        tabs.setObjectName("assistantSidebar")

        api_tab = QWidget()
        api_layout = QVBoxLayout(api_tab)
        api_layout.setContentsMargins(8, 8, 8, 8)
        api_layout.setSpacing(8)
        api_help = QLabel(
            "对话使用 Responses API；单张生图优先使用 Images API，并将对话模型与图片模型分开配置。"
            "API 调用会产生费用；生成内容和图片均须人工复核。"
        )
        api_help.setWordWrap(True)
        api_help.setObjectName("sidebarHelp")
        api_layout.addWidget(api_help)

        # ── API 配置分组 ──
        config_section = SectionGroup("API 配置")
        form = QFormLayout()
        form.setSpacing(6)
        self.api_provider_input = QComboBox()
        self.api_provider_input.addItem("OpenAI 官方", "openai")
        self.api_provider_input.addItem("外接 OpenAI 兼容 API", "custom")
        self.api_base_url_input = QLineEdit()
        self.api_base_url_input.setPlaceholderText("https://服务商地址/v1")
        self.api_key_input = QLineEdit()
        self.api_key_input.setEchoMode(QLineEdit.Password)
        self.api_key_input.setPlaceholderText("仅显示在本机；可安全保存到 Windows 凭据库")
        self.api_model_input = QComboBox()
        self.api_model_input.setEditable(True)
        self.api_model_input.addItems(["gpt-5.5", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.3-codex"])
        self.api_reasoning_input = QComboBox()
        for label, value in (
            ("无", "none"),
            ("低", "low"),
            ("中", "medium"),
            ("高", "high"),
            ("极高", "xhigh"),
        ):
            self.api_reasoning_input.addItem(label, value)
        self.api_disable_storage = QCheckBox("禁用服务端响应存储（本机维持对话）")
        self.api_disable_storage.setChecked(True)
        self.api_network_mode = QComboBox()
        self.api_network_mode.addItem("自动：代理离线时改用直连（推荐）", "auto")
        self.api_network_mode.addItem("强制直连", "direct")
        self.api_network_mode.addItem("始终使用环境代理", "proxy")
        form.addRow("服务商", self.api_provider_input)
        form.addRow("Base URL", self.api_base_url_input)
        form.addRow("API Key", self.api_key_input)
        form.addRow("模型", self.api_model_input)
        form.addRow("推理强度", self.api_reasoning_input)
        form.addRow("网络模式", self.api_network_mode)
        form.addRow("数据存储", self.api_disable_storage)
        config_section.addLayout(form)
        self.api_provider_notice = QLabel("")
        self.api_provider_notice.setWordWrap(True)
        self.api_provider_notice.setObjectName("notice")
        config_section.addWidget(self.api_provider_notice)
        config_btn_row = QHBoxLayout()
        config_btn_row.setSpacing(6)
        self.save_api_button = QPushButton("安全保存API配置")
        self.save_api_button.clicked.connect(self.save_api_settings)
        self.test_api_button = QPushButton("测试API连接")
        self.test_api_button.clicked.connect(self.test_api_connection)
        config_btn_row.addWidget(self.save_api_button)
        config_btn_row.addWidget(self.test_api_button)
        config_section.addLayout(config_btn_row)
        self.api_provider_input.currentIndexChanged.connect(self._on_api_provider_changed)
        self.api_base_url_input.editingFinished.connect(self._on_api_base_url_edited)
        api_layout.addWidget(config_section)

        self.api_tools_tabs = QTabWidget()
        api_plan_tab = QWidget()
        api_plan_layout = QVBoxLayout(api_plan_tab)
        api_plan_layout.setContentsMargins(6, 6, 6, 6)
        api_plan_layout.setSpacing(8)

        # ── 企业事实库分组 ──
        facts_section = SectionGroup("企业事实库")
        profile_help = QLabel(
            "高质量正文必须建立在经核实的企业事实之上。每行填写\u201c字段：事实\u201d，空行不会发送给API；"
            "请至少补充主营业务和主要经营环节。"
        )
        profile_help.setWordWrap(True)
        profile_help.setObjectName("sidebarHelp")
        facts_section.addWidget(profile_help)
        self.company_facts_editor = QPlainTextEdit()
        self.company_facts_editor.setPlaceholderText(
            "公司名称：\n法律形式：\n主营业务：\n核心产品与服务：\n主要经营环节：\n主要运营地：\n组织与职责：\n已实施制度和流程：\n资料来源："
        )
        self.company_facts_editor.setMinimumHeight(140)
        self.company_facts_editor.setLineWrapMode(QPlainTextEdit.WidgetWidth)
        facts_section.addWidget(self.company_facts_editor)
        self.save_company_facts_button = QPushButton("保存经核实的企业事实库")
        self.save_company_facts_button.clicked.connect(self.save_company_facts)
        facts_section.addWidget(self.save_company_facts_button)
        api_plan_layout.addWidget(facts_section)

        # ── 正文生成操作分组 ──
        actions_section = SectionGroup("正文生成操作")
        scan_row = QHBoxLayout()
        scan_row.setSpacing(6)
        self.api_scan_button = QPushButton("仅扫描HiESG")
        self.api_scan_button.clicked.connect(self.scan_only)
        self.style_scan_button = QPushButton("扫描优秀案例风格")
        self.style_scan_button.clicked.connect(self.scan_case_style_range)
        scan_row.addWidget(self.api_scan_button)
        scan_row.addWidget(self.style_scan_button)
        actions_section.addLayout(scan_row)
        self.api_generate_button = QPushButton("API生成空白项正文")
        self.api_generate_button.setObjectName("primaryButton")
        self.api_generate_button.clicked.connect(self.generate_with_api)
        actions_section.addWidget(self.api_generate_button)
        gen_row = QHBoxLayout()
        gen_row.setSpacing(6)
        self.style_rewrite_button = QPushButton("重写现有正文")
        self.style_rewrite_button.setObjectName("primaryButton")
        self.style_rewrite_button.clicked.connect(self.rewrite_existing_with_style)
        self.style_all_text_button = QPushButton("一键重写/补齐全部")
        self.style_all_text_button.setObjectName("primaryButton")
        self.style_all_text_button.clicked.connect(self.rewrite_all_text_with_style)
        gen_row.addWidget(self.style_rewrite_button)
        gen_row.addWidget(self.style_all_text_button)
        actions_section.addLayout(gen_row)
        review_row = QHBoxLayout()
        review_row.setSpacing(6)
        self.open_api_review_button = QPushButton("打开复核文件")
        self.open_api_review_button.clicked.connect(lambda: self.open_file(ROOT / "hiesg-api-review.md"))
        self.approve_api_button = QPushButton("批准全部API初稿")
        self.approve_api_button.clicked.connect(self.approve_api_plan)
        review_row.addWidget(self.open_api_review_button)
        review_row.addWidget(self.approve_api_button)
        actions_section.addLayout(review_row)
        merge_row = QHBoxLayout()
        merge_row.setSpacing(6)
        self.merge_api_chunks_button = QPushButton("合并已生成内容")
        self.merge_api_chunks_button.clicked.connect(self.merge_api_chunks_plan)
        self.apply_api_chunks_button = QPushButton("合并并直接填报")
        self.apply_api_chunks_button.setObjectName("primaryButton")
        self.apply_api_chunks_button.clicked.connect(self.merge_and_apply_api_chunks)
        merge_row.addWidget(self.merge_api_chunks_button)
        merge_row.addWidget(self.apply_api_chunks_button)
        actions_section.addLayout(merge_row)
        self.open_api_chunk_review_button = QPushButton("打开已生成内容清单")
        self.open_api_chunk_review_button.clicked.connect(lambda: self.open_file(API_CHUNK_REVIEW))
        actions_section.addWidget(self.open_api_chunk_review_button)
        api_plan_layout.addWidget(actions_section)

        self.api_status = QLabel("API 初稿生成后请人工审核，再执行校验与填报。")
        self.api_status.setWordWrap(True)
        self.api_status.setObjectName("sidebarResult")
        api_plan_layout.addWidget(self.api_status)
        api_plan_layout.addStretch()
        self._load_company_facts_editor()

        api_chat_tab = QWidget()
        api_chat_layout = QVBoxLayout(api_chat_tab)
        api_chat_layout.setContentsMargins(6, 6, 6, 6)
        api_chat_layout.setSpacing(8)

        # ── 对话区分组 ──
        chat_section = SectionGroup("对话")
        chat_notice = QLabel(
            "“发送对话”使用上方对话模型；“生成图片”使用下方图片模型。外接服务商可能只开放其中一种能力。"
            "点击“新对话”会断开上下文；聊天和生图均可能产生 API 费用。"
        )
        chat_notice.setWordWrap(True)
        chat_notice.setObjectName("sidebarHelp")
        chat_section.addWidget(chat_notice)
        self.api_chat_history = QPlainTextEdit()
        self.api_chat_history.setReadOnly(True)
        self.api_chat_history.setLineWrapMode(QPlainTextEdit.WidgetWidth)
        self.api_chat_history.setPlaceholderText("对话内容将在这里显示。")
        self.api_chat_history.setMinimumHeight(140)
        chat_section.addWidget(self.api_chat_history, 2)
        self.api_chat_prompt = QPlainTextEdit()
        self.api_chat_prompt.setPlaceholderText(
            "输入问题或图片要求，例如：生成一张横版 ESG 数据治理闭环流程图，中文，蓝绿色企业风格。"
        )
        self.api_chat_prompt.setMaximumHeight(80)
        chat_section.addWidget(self.api_chat_prompt)
        api_chat_layout.addWidget(chat_section)

        # ── 图片设置与操作分组 ──
        image_section = SectionGroup("图片设置与操作")
        image_form = QFormLayout()
        image_form.setSpacing(5)
        self.api_image_model_input = QComboBox()
        self.api_image_model_input.setEditable(True)
        self.api_image_model_input.addItems(["gpt-image-2", "gpt-image-1.5", "gpt-image-1"])
        self.api_image_size = QComboBox()
        self.api_image_size.addItem("横版 1536×1024（报告推荐）", "1536x1024")
        self.api_image_size.addItem("方形 1024×1024", "1024x1024")
        self.api_image_size.addItem("竖版 1024×1536", "1024x1536")
        self.api_image_quality = QComboBox()
        self.api_image_quality.addItem("低：快速草图", "low")
        self.api_image_quality.addItem("中：正式预览", "medium")
        self.api_image_quality.addItem("高：最终成图", "high")
        self.api_include_scan = QCheckBox("首轮附带 HiESG 扫描目录")
        self.api_include_scan.setChecked(True)
        image_form.addRow("图片模型", self.api_image_model_input)
        image_form.addRow("图片尺寸", self.api_image_size)
        image_form.addRow("图片质量", self.api_image_quality)
        image_form.addRow("报告上下文", self.api_include_scan)
        image_section.addLayout(image_form)
        api_chat_actions = QGridLayout()
        api_chat_actions.setHorizontalSpacing(6)
        api_chat_actions.setVerticalSpacing(6)
        self.api_chat_button = QPushButton("发送对话")
        self.api_chat_button.clicked.connect(self.send_api_chat)
        self.api_image_button = QPushButton("生成/修改图片")
        self.api_image_button.setObjectName("primaryButton")
        self.api_image_button.clicked.connect(self.generate_api_image)
        self.api_new_chat_button = QPushButton("新对话")
        self.api_new_chat_button.clicked.connect(self.reset_api_conversation)
        self.api_open_images_button = QPushButton("打开图片文件夹")
        self.api_open_images_button.clicked.connect(lambda: self.open_path(API_IMAGE_DIR))
        self.api_use_image_button = QPushButton("导入流程图上传区")
        self.api_use_image_button.setEnabled(False)
        self.api_use_image_button.clicked.connect(self.use_api_image_for_flowchart)
        api_chat_actions.addWidget(self.api_chat_button, 0, 0)
        api_chat_actions.addWidget(self.api_image_button, 0, 1)
        api_chat_actions.addWidget(self.api_new_chat_button, 1, 0)
        api_chat_actions.addWidget(self.api_open_images_button, 1, 1)
        api_chat_actions.addWidget(self.api_use_image_button, 2, 0, 1, 2)
        image_section.addLayout(api_chat_actions)
        api_chat_layout.addWidget(image_section)
        self.api_image_preview = QLabel("尚未通过 API 生成图片")
        self.api_image_preview.setAlignment(Qt.AlignCenter)
        self.api_image_preview.setMinimumHeight(120)
        self.api_image_preview.setWordWrap(True)
        self.api_image_preview.setObjectName("flowPreview")
        api_chat_layout.addWidget(self.api_image_preview)
        self.api_chat_status = QLabel("状态：新对话；图片默认低质量草图，确认构图后再选择中/高质量。")
        self.api_chat_status.setWordWrap(True)
        self.api_chat_status.setObjectName("sidebarResult")
        api_chat_layout.addWidget(self.api_chat_status)
        api_chat_layout.addStretch()

        self.api_tools_tabs.addTab(api_plan_tab, "填报初稿")
        self.api_tools_tabs.addTab(api_chat_tab, "对话与生图")
        api_layout.addWidget(self.api_tools_tabs, 1)

        site_tab = QWidget()
        site_layout = QVBoxLayout(site_tab)
        site_layout.setContentsMargins(8, 8, 8, 8)
        site_layout.setSpacing(8)

        site_target_section = SectionGroup("目标地址")
        site_help = QLabel(
            "输入公开页、登录页或统一认证跳转地址。程序会显示打开、跳转、登录等待和分析四个阶段；"
            "只读扫描不会填写、保存或提交。"
        )
        site_help.setWordWrap(True)
        site_help.setObjectName("sidebarHelp")
        site_target_section.addWidget(site_help)
        self.site_url_input = QLineEdit()
        self.site_url_input.setPlaceholderText("https://example.com/path（也支持未带协议的域名）")
        site_target_section.addWidget(self.site_url_input)
        self.site_analyze_button = QPushButton("只读扫描并分析可行性")
        self.site_analyze_button.clicked.connect(self.analyze_site)
        site_target_section.addWidget(self.site_analyze_button)
        site_layout.addWidget(site_target_section)

        site_action_section = SectionGroup("分析与结果")
        self.site_status = QLabel("状态：等待开始")
        self.site_status.setWordWrap(True)
        self.site_status.setObjectName("sidebarResult")
        site_action_section.addWidget(self.site_status)
        site_action_row = QHBoxLayout()
        site_action_row.setSpacing(6)
        self.site_continue_button = QPushButton("已登录，继续分析")
        self.site_continue_button.setToolTip("先在弹出的分析浏览器中完成登录，再点击这里")
        self.site_continue_button.clicked.connect(self.site_continue_after_login)
        self.site_public_button = QPushButton("分析当前页")
        self.site_public_button.setToolTip("不登录，直接评估当前公开页或登录页")
        self.site_public_button.clicked.connect(self.site_analyze_current_page)
        self.site_stop_button = QPushButton("停止")
        self.site_stop_button.setObjectName("dangerButton")
        self.site_stop_button.clicked.connect(self.stop_task)
        site_action_row.addWidget(self.site_continue_button, 2)
        site_action_row.addWidget(self.site_public_button, 2)
        site_action_row.addWidget(self.site_stop_button, 1)
        site_action_section.addLayout(site_action_row)
        site_layout.addWidget(site_action_section)

        self.site_result = QPlainTextEdit()
        self.site_result.setReadOnly(True)
        self.site_result.setLineWrapMode(QPlainTextEdit.WidgetWidth)
        self.site_result.setPlaceholderText("分析结果将在这里显示；详细 JSON 保存在程序目录。")
        self.site_result.setMinimumHeight(200)
        site_layout.addWidget(self.site_result, 1)

        flow_tab = QWidget()
        flow_layout = QVBoxLayout(flow_tab)
        flow_layout.setContentsMargins(8, 8, 8, 8)
        flow_layout.setSpacing(8)

        flow_target_section = SectionGroup("目标选择与步骤")
        flow_help = QLabel(
            "选择缓存扫描中的页和披露项。API流程图会优先读取网站当前正文、管理表结构和填报指引，"
            "从实际披露内容中提炼业务/管理动作；下方手工步骤只用于本地绘图，不会限制API生成。上传时复用缓存并直达目标页。"
        )
        flow_help.setWordWrap(True)
        flow_help.setObjectName("sidebarHelp")
        flow_target_section.addWidget(flow_help)
        flow_form = QFormLayout()
        flow_form.setSpacing(5)
        self.flow_page = QComboBox()
        self.flow_page.currentIndexChanged.connect(self._refresh_flow_items)
        self.flow_item = QComboBox()
        self.flow_item.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
        self.flow_template = QComboBox()
        self.flow_template.addItems([
            "网站内容自动提取（API推荐）",
            "数据采集与复核", "风险识别与闭环", "事件响应与整改", "供应商准入与评价",
            "利益相关方沟通", "合规管理闭环", "员工权益保障", "职业健康安全",
            "供应链 ESG 管理", "数据安全事件响应", "生态影响管理", "客户投诉处理",
            "培训发展管理", "自定义",
        ])
        self.flow_template.currentTextChanged.connect(self._apply_flow_template)
        self.flow_visual_style = QComboBox()
        self.flow_visual_style.addItem("现代时间轴（推荐）", "timeline")
        self.flow_visual_style.addItem("环形闭环", "cycle")
        self.flow_visual_style.addItem("阶梯进阶", "staircase")
        self.flow_visual_style.addItem("双层泳道", "swimlane")
        self.flow_visual_style.addItem("中心辐射", "radial")
        self.flow_visual_style.addItem("商务卡片", "cards")
        self.flow_visual_style.setToolTip("只改变图形布局，不改动下面的流程步骤内容。")
        self.flow_color_theme = QComboBox()
        self.flow_color_theme.addItem("ESG 蓝绿", "esg")
        self.flow_color_theme.addItem("深海蓝", "ocean")
        self.flow_color_theme.addItem("自然绿", "forest")
        self.flow_color_theme.addItem("暖金灰", "gold")
        self.flow_color_theme.addItem("紫蓝科技", "violet")
        self.flow_color_theme.setToolTip("只改变配色；PNG 与 SVG 会同时采用所选主题。")
        self.flow_title = QLineEdit()
        self.flow_title.setPlaceholderText("例如：ESG 数据采集、复核与披露流程")
        flow_form.addRow("报告页", self.flow_page)
        flow_form.addRow("披露项", self.flow_item)
        flow_form.addRow("手工模板（可选）", self.flow_template)
        flow_form.addRow("视觉版式", self.flow_visual_style)
        flow_form.addRow("配色主题", self.flow_color_theme)
        flow_form.addRow("图标题", self.flow_title)
        flow_target_section.addLayout(flow_form)
        self.flow_steps = QPlainTextEdit()
        self.flow_steps.setPlaceholderText("仅手工绘图时填写；API生成会直接使用网站当前内容，不受这里的文字限制。")
        self.flow_steps.setMinimumHeight(120)
        flow_target_section.addWidget(self.flow_steps)
        flow_layout.addWidget(flow_target_section)

        # ── 生成与上传 ──
        flow_action_section = SectionGroup("生成与上传")
        self.flow_api_button = QPushButton("API根据网站内容生成流程图")
        self.flow_api_button.setToolTip("读取扫描缓存中的当前正文、管理表和填报指引，提炼实际业务动作生成流程；先预览，不写网站。")
        self.flow_api_button.clicked.connect(self.generate_api_flowchart)
        flow_action_section.addWidget(self.flow_api_button)
        gen_row = QHBoxLayout()
        gen_row.setSpacing(6)
        self.flow_generate_button = QPushButton("生成 PNG/SVG 预览")
        self.flow_generate_button.clicked.connect(self.generate_flowchart)
        self.flow_gallery_button = QPushButton("6 种版式画廊")
        self.flow_gallery_button.setToolTip("使用当前标题和步骤生成六张对比样图；不会连接或写入 HiESG。")
        self.flow_gallery_button.clicked.connect(self.generate_flowchart_gallery)
        gen_row.addWidget(self.flow_generate_button)
        gen_row.addWidget(self.flow_gallery_button)
        flow_action_section.addLayout(gen_row)
        upload_row = QHBoxLayout()
        upload_row.setSpacing(6)
        self.flow_upload_button = QPushButton("确认并上传到 HiESG")
        self.flow_upload_button.setObjectName("primaryButton")
        self.flow_upload_button.clicked.connect(self.upload_flowchart)
        self.flow_open_button = QPushButton("打开文件夹")
        self.flow_open_button.clicked.connect(lambda: self.open_path(FLOWCHART_DIR))
        upload_row.addWidget(self.flow_upload_button)
        upload_row.addWidget(self.flow_open_button)
        flow_action_section.addLayout(upload_row)
        flow_layout.addWidget(flow_action_section)
        self.flow_preview = QLabel("尚未生成预览")
        self.flow_preview.setAlignment(Qt.AlignCenter)
        self.flow_preview.setMinimumHeight(150)
        self.flow_preview.setWordWrap(True)
        self.flow_preview.setObjectName("flowPreview")
        flow_layout.addWidget(self.flow_preview)
        self.flow_status = QLabel("生成预览不会连接网站；只有点击确认上传后才会写入并保存。")
        self.flow_status.setWordWrap(True)
        self.flow_status.setObjectName("sidebarResult")
        flow_layout.addWidget(self.flow_status)

        management_tab = QWidget()
        management_layout = QVBoxLayout(management_tab)
        management_layout.setContentsMargins(8, 8, 8, 8)
        management_layout.setSpacing(8)

        mgmt_target_section = SectionGroup("目标选择")
        management_help = QLabel(
            "选择扫描缓存中的披露项，API会按填报指引生成一张简洁管理表。"
            "表名、表头和单元格都可在本页修改；确认后软件调用网页\u201c新建管理表\u201d、填写、保存并回读。"
        )
        management_help.setWordWrap(True)
        management_help.setObjectName("sidebarHelp")
        mgmt_target_section.addWidget(management_help)
        management_form = QFormLayout()
        management_form.setSpacing(5)
        self.management_page = QComboBox()
        self.management_page.currentIndexChanged.connect(self._refresh_management_items)
        self.management_item = QComboBox()
        self.management_item.setSizeAdjustPolicy(QComboBox.AdjustToMinimumContentsLengthWithIcon)
        self.management_requirement = QPlainTextEdit()
        self.management_requirement.setPlaceholderText("可选：例如“只要管理环节、责任角色、留存记录三列，控制在4行”。")
        self.management_requirement.setMaximumHeight(78)
        management_form.addRow("报告页", self.management_page)
        management_form.addRow("披露项", self.management_item)
        management_form.addRow("补充要求", self.management_requirement)
        mgmt_target_section.addLayout(management_form)
        self.management_generate_button = QPushButton("API按当前披露项生成管理表")
        self.management_generate_button.clicked.connect(self.generate_management_table)
        mgmt_target_section.addWidget(self.management_generate_button)
        management_layout.addWidget(mgmt_target_section)

        mgmt_edit_section = SectionGroup("表格编辑")
        self.management_title = QLineEdit()
        self.management_title.setPlaceholderText("管理表名称")
        self.management_headers = QLineEdit()
        self.management_headers.setPlaceholderText("表头用 ｜ 分隔，例如：管理环节｜主要要求｜责任角色")
        self.management_headers.editingFinished.connect(self._apply_management_headers)
        management_edit_form = QFormLayout()
        management_edit_form.setSpacing(5)
        management_edit_form.addRow("表名", self.management_title)
        management_edit_form.addRow("表头", self.management_headers)
        mgmt_edit_section.addLayout(management_edit_form)
        self.management_preview = QTableWidget(0, 0)
        self.management_preview.setMinimumHeight(180)
        self.management_preview.setAlternatingRowColors(True)
        self.management_preview.horizontalHeader().setSectionResizeMode(QHeaderView.ResizeToContents)
        self.management_preview.verticalHeader().setVisible(False)
        mgmt_edit_section.addWidget(self.management_preview, 1)
        management_row_actions = QHBoxLayout()
        management_row_actions.setSpacing(6)
        self.management_add_row_button = QPushButton("增加一行")
        self.management_add_row_button.clicked.connect(self.add_management_row)
        self.management_remove_row_button = QPushButton("删除选中行")
        self.management_remove_row_button.clicked.connect(self.remove_management_row)
        management_row_actions.addWidget(self.management_add_row_button)
        management_row_actions.addWidget(self.management_remove_row_button)
        mgmt_edit_section.addLayout(management_row_actions)
        management_layout.addWidget(mgmt_edit_section)

        mgmt_action_section = SectionGroup("操作")
        mgmt_action_row = QHBoxLayout()
        mgmt_action_row.setSpacing(6)
        self.management_review_button = QPushButton("打开复核文件")
        self.management_review_button.clicked.connect(lambda: self.open_file(API_ARTIFACT_REVIEW))
        self.management_apply_button = QPushButton("确认并添加到 HiESG")
        self.management_apply_button.setObjectName("primaryButton")
        self.management_apply_button.clicked.connect(self.apply_management_table)
        mgmt_action_row.addWidget(self.management_review_button)
        mgmt_action_row.addWidget(self.management_apply_button)
        mgmt_action_section.addLayout(mgmt_action_row)
        management_layout.addWidget(mgmt_action_section)
        self.management_status = QLabel("先选择披露项并生成草案；未确认前不会打开或修改网站。")
        self.management_status.setWordWrap(True)
        self.management_status.setObjectName("sidebarResult")
        management_layout.addWidget(self.management_status)

        batch_tab = QWidget()
        batch_layout = QVBoxLayout(batch_tab)
        batch_layout.setContentsMargins(8, 8, 8, 8)
        batch_layout.setSpacing(8)

        batch_config_section = SectionGroup("批量范围")
        batch_help = QLabel(
            "按扫描缓存批量处理指定页码范围内的全部披露项。流程图API优先读取每个披露项的网站正文、表格和填报指引，"
            "再生成与网页内容匹配的4–6步流程；"
            "程序逐页写入、每页只保存一次并回读验证。已有管理表/流程图和断点成功项默认跳过。"
        )
        batch_help.setWordWrap(True)
        batch_help.setObjectName("sidebarHelp")
        batch_config_section.addWidget(batch_help)
        suggested_from, suggested_to = suggested_plan_range()
        batch_form = QFormLayout()
        batch_form.setSpacing(5)
        batch_range = QWidget()
        batch_range_layout = QHBoxLayout(batch_range)
        batch_range_layout.setContentsMargins(0, 0, 0, 0)
        self.batch_from_page = QSpinBox()
        self.batch_from_page.setRange(1, 999)
        self.batch_from_page.setValue(suggested_from)
        self.batch_to_page = QSpinBox()
        self.batch_to_page.setRange(1, 999)
        self.batch_to_page.setValue(suggested_to)
        batch_range_layout.addWidget(QLabel("从"))
        batch_range_layout.addWidget(self.batch_from_page)
        batch_range_layout.addWidget(QLabel("到"))
        batch_range_layout.addWidget(self.batch_to_page)
        self.batch_visual_style = QComboBox()
        self.batch_visual_style.addItem("现代时间轴（推荐）", "timeline")
        self.batch_visual_style.addItem("环形闭环", "cycle")
        self.batch_visual_style.addItem("阶梯进阶", "staircase")
        self.batch_visual_style.addItem("双层泳道", "swimlane")
        self.batch_visual_style.addItem("中心辐射", "radial")
        self.batch_visual_style.addItem("商务卡片", "cards")
        self.batch_color_theme = QComboBox()
        self.batch_color_theme.addItem("ESG 蓝绿", "esg")
        self.batch_color_theme.addItem("深海蓝", "ocean")
        self.batch_color_theme.addItem("自然绿", "forest")
        self.batch_color_theme.addItem("暖金灰", "gold")
        self.batch_color_theme.addItem("紫蓝科技", "violet")
        batch_form.addRow("页码范围", batch_range)
        batch_form.addRow("流程图版式", self.batch_visual_style)
        batch_form.addRow("流程图配色", self.batch_color_theme)
        batch_config_section.addLayout(batch_form)
        self.batch_requirement = QPlainTextEdit()
        self.batch_requirement.setPlaceholderText("可选：对本批次所有图表的统一要求，例如“突出责任部门与留存记录”。")
        self.batch_requirement.setMaximumHeight(70)
        batch_config_section.addWidget(self.batch_requirement)
        batch_layout.addWidget(batch_config_section)

        batch_action_section = SectionGroup("批量操作")
        self.batch_table_button = QPushButton("一键生成并填报全部管理表")
        self.batch_table_button.setToolTip("每个尚无管理表的披露项生成一张通用管理表；按页一次保存。")
        self.batch_table_button.clicked.connect(self.batch_management_tables)
        batch_action_section.addWidget(self.batch_table_button)
        self.batch_flow_button = QPushButton("API一键生成并上传全部流程图")
        self.batch_flow_button.setToolTip("API生成流程节点，本地绘制PNG/SVG；每个尚无流程图的披露项上传一张。")
        self.batch_flow_button.setObjectName("primaryButton")
        self.batch_flow_button.clicked.connect(self.batch_flowcharts)
        batch_action_section.addWidget(self.batch_flow_button)
        self.batch_review_button = QPushButton("打开本批次复核文件")
        self.batch_review_button.clicked.connect(lambda: self.open_file(API_BATCH_REVIEW))
        batch_action_section.addWidget(self.batch_review_button)
        batch_layout.addWidget(batch_action_section)

        self.batch_status = QPlainTextEdit()
        self.batch_status.setReadOnly(True)
        self.batch_status.setLineWrapMode(QPlainTextEdit.WidgetWidth)
        self.batch_status.setMinimumHeight(170)
        self.batch_status.setPlaceholderText("选择页码范围后执行。API生成会产生费用；开始前会显示目标数量并再次确认。")
        batch_layout.addWidget(self.batch_status, 1)

        case_tab = QWidget()
        case_layout = QVBoxLayout(case_tab)
        case_layout.setContentsMargins(8, 8, 8, 8)
        case_layout.setSpacing(8)

        case_target_section = SectionGroup("目标选择")
        case_help = QLabel("读取选定披露项的优秀案例图表，只提取信息层级、流程关系和表格列型；通过API生成原创图表草案。不会直接复制或上传案例原图。")
        case_help.setWordWrap(True)
        case_help.setObjectName("sidebarHelp")
        case_target_section.addWidget(case_help)
        case_form = QFormLayout()
        case_form.setSpacing(5)
        self.case_page = QComboBox()
        self.case_page.currentIndexChanged.connect(self._refresh_case_items)
        self.case_item = QComboBox()
        self.case_mode = QComboBox()
        self.case_mode.addItem("自动判断", "auto")
        self.case_mode.addItem("只生成流程图", "flowchart")
        self.case_mode.addItem("只生成管理表", "table")
        self.case_mode.addItem("同时生成图+表", "both")
        case_form.addRow("报告页", self.case_page)
        case_form.addRow("披露项", self.case_item)
        case_form.addRow("生成类型", self.case_mode)
        case_target_section.addLayout(case_form)
        case_layout.addWidget(case_target_section)

        case_action_section = SectionGroup("操作步骤")
        self.case_scan_button = QPushButton("① 扫描当前优秀案例")
        self.case_scan_button.clicked.connect(self.scan_case_reference)
        case_action_section.addWidget(self.case_scan_button)
        self.case_generate_button = QPushButton("② API分析并生成原创图表")
        self.case_generate_button.clicked.connect(self.generate_from_case)
        case_action_section.addWidget(self.case_generate_button)
        case_review_row = QHBoxLayout()
        case_review_row.setSpacing(6)
        self.case_review_button = QPushButton("打开复核文件")
        self.case_review_button.clicked.connect(lambda: self.open_file(CASE_REVIEW))
        self.case_apply_button = QPushButton("③ 确认并插入/上传")
        self.case_apply_button.setObjectName("primaryButton")
        self.case_apply_button.clicked.connect(self.apply_case_artifacts)
        case_review_row.addWidget(self.case_review_button)
        case_review_row.addWidget(self.case_apply_button)
        case_action_section.addLayout(case_review_row)
        self.case_open_button = QPushButton("打开案例参考文件夹")
        self.case_open_button.clicked.connect(lambda: self.open_path(CASE_DIR))
        case_action_section.addWidget(self.case_open_button)
        case_layout.addWidget(case_action_section)

        self.case_status = QPlainTextEdit()
        self.case_status.setReadOnly(True)
        self.case_status.setLineWrapMode(QPlainTextEdit.WidgetWidth)
        self.case_status.setPlaceholderText("先选择披露项并扫描案例。")
        self.case_status.setMinimumHeight(160)
        case_layout.addWidget(self.case_status, 1)

        tabs.addTab(api_tab, "API生成")
        tabs.addTab(site_tab, "网站分析")
        tabs.addTab(flow_tab, "流程图")
        tabs.addTab(management_tab, "管理表")
        tabs.addTab(batch_tab, "批量图表")
        tabs.addTab(case_tab, "案例参考")
        self._refresh_flow_pages()
        self._refresh_management_pages()
        self._refresh_case_pages()
        self._apply_flow_template(self.flow_template.currentText())
        return tabs

    def _api_settings_path(self) -> Path:
        return ROOT / "api-settings.json"

    def _load_api_settings(self) -> None:
        settings = load_json(self._api_settings_path(), {})
        provider = settings.get("provider", "openai")
        provider_index = self.api_provider_input.findData(provider)
        self.api_provider_input.blockSignals(True)
        self.api_provider_input.setCurrentIndex(max(0, provider_index))
        self.api_provider_input.blockSignals(False)
        default_base = "https://api.openai.com/v1" if provider == "openai" else ""
        self.api_base_url_input.setText(settings.get("baseUrl", default_base))
        if provider == "custom":
            self._custom_api_base_url = self.api_base_url_input.text().strip()
        self.api_model_input.setCurrentText(settings.get("model", "gpt-5.5"))
        self.api_image_model_input.setCurrentText(settings.get("imageModel", "gpt-image-2"))
        effort_index = self.api_reasoning_input.findData(settings.get("reasoningEffort", "medium"))
        self.api_reasoning_input.setCurrentIndex(max(0, effort_index))
        network_index = self.api_network_mode.findData(settings.get("networkMode", "auto"))
        self.api_network_mode.setCurrentIndex(max(0, network_index))
        self.api_disable_storage.setChecked(bool(settings.get("disableResponseStorage", True)))
        size_index = self.api_image_size.findData(settings.get("imageSize", "1536x1024"))
        self.api_image_size.setCurrentIndex(max(0, size_index))
        quality_index = self.api_image_quality.findData(settings.get("imageQuality", "low"))
        self.api_image_quality.setCurrentIndex(max(0, quality_index))
        self._update_api_provider_ui()
        key = self._environment_api_key() or self._load_stored_api_key()
        if key:
            self.api_key_input.setText(key)
            self.api_status.setText("已检测到本机 API Key；界面和日志不会显示完整密钥。")

    def _api_provider_code(self) -> str:
        return str(self.api_provider_input.currentData() or "openai")

    def _environment_api_key(self) -> str:
        # Never forward an environment variable that may contain an official OpenAI key
        # to a user-supplied third-party endpoint.
        return os.environ.get("OPENAI_API_KEY", "") if self._api_provider_code() == "openai" else ""

    def _normalized_api_base_url(self) -> str:
        raw = self.api_base_url_input.text().strip()
        if self._api_provider_code() == "openai":
            raw = "https://api.openai.com/v1"
        parsed = urlparse(raw)
        is_local = (parsed.hostname or "").lower() in {"localhost", "127.0.0.1", "::1"}
        if not parsed.hostname or (parsed.scheme != "https" and not (parsed.scheme == "http" and is_local)):
            raise ValueError("Base URL 必须是完整的 HTTPS 地址；仅 localhost 调试允许 HTTP。")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("Base URL 不得包含账号、密码、查询参数或 # 片段。")
        path = parsed.path.rstrip("/")
        return f"{parsed.scheme}://{parsed.netloc}{path}"

    def _credential_target(self) -> str:
        if self._api_provider_code() == "openai":
            return "HiESG-AutoFill/OpenAI"
        try:
            parsed = urlparse(self._normalized_api_base_url())
            host = (parsed.hostname or "custom").lower()
            if parsed.port:
                host = f"{host}_{parsed.port}"
        except Exception:
            host = "custom"
        return f"HiESG-AutoFill/API/{host}"

    def _load_stored_api_key(self) -> str:
        try:
            if os.name != "nt":
                return ""
            import win32cred

            credential = win32cred.CredRead(self._credential_target(), win32cred.CRED_TYPE_GENERIC, 0)
            blob = credential.get("CredentialBlob", b"")
            return blob.decode("utf-16-le") if isinstance(blob, bytes) else str(blob)
        except Exception:
            return ""

    def _update_api_provider_ui(self) -> None:
        custom = self._api_provider_code() == "custom"
        self.api_base_url_input.setReadOnly(not custom)
        if custom:
            self.api_provider_notice.setText(
                "安全提醒：API Key 和请求内容会发送给此外接服务商。只使用该服务商签发的 Key；"
                "不要把 OpenAI 官方 Key 填给不受信任的第三方。图片工具是否可用取决于服务商实际转发能力。"
            )
        else:
            self.api_provider_notice.setText("当前直连 OpenAI 官方 API；OPENAI_API_KEY 环境变量仅在此模式读取。")

    def _reset_api_session_state(self, message: str = "") -> None:
        self.api_conversation_id = None
        self.api_conversation_history.clear()
        self.api_pending_message = None
        if message and hasattr(self, "api_chat_status"):
            self.api_chat_status.setText(f"状态：{message}")

    def _reload_api_key_for_endpoint(self) -> None:
        self.api_key_input.clear()
        key = self._environment_api_key() or self._load_stored_api_key()
        if key:
            self.api_key_input.setText(key)

    def _on_api_provider_changed(self) -> None:
        if self._api_provider_code() == "openai":
            current = self.api_base_url_input.text().strip()
            if current and "api.openai.com" not in current:
                self._custom_api_base_url = current
            self.api_base_url_input.setText("https://api.openai.com/v1")
        else:
            self.api_base_url_input.setText(self._custom_api_base_url or "https://")
        self._update_api_provider_ui()
        self._reload_api_key_for_endpoint()
        self._reset_api_session_state("服务商已切换，已开启新对话并载入该端点的独立凭据。")

    def _on_api_base_url_edited(self) -> None:
        if self._api_provider_code() != "custom":
            return
        self._custom_api_base_url = self.api_base_url_input.text().strip()
        self._reload_api_key_for_endpoint()
        self._reset_api_session_state("Base URL 已变化，已开启新对话并重新读取独立凭据。")

    def save_api_settings(self) -> bool:
        model = self.api_model_input.currentText().strip()
        image_model = self.api_image_model_input.currentText().strip()
        key = self.api_key_input.text().strip()
        try:
            base_url = self._normalized_api_base_url()
        except ValueError as error:
            QMessageBox.warning(self, "Base URL 无效", str(error))
            return False
        self._api_settings_path().write_text(
            json.dumps(
                {
                    "provider": self._api_provider_code(),
                    "baseUrl": base_url,
                    "model": model,
                    "imageModel": image_model,
                    "reasoningEffort": self.api_reasoning_input.currentData() or "medium",
                    "networkMode": self.api_network_mode.currentData() or "auto",
                    "disableResponseStorage": self.api_disable_storage.isChecked(),
                    "imageSize": self.api_image_size.currentData(),
                    "imageQuality": self.api_image_quality.currentData(),
                },
                ensure_ascii=False,
                indent=2,
            ) + "\n",
            encoding="utf-8",
        )
        if key:
            try:
                if os.name != "nt":
                    raise RuntimeError("当前系统不支持 Windows 凭据库")
                import win32cred

                win32cred.CredWrite(
                    {
                        "Type": win32cred.CRED_TYPE_GENERIC,
                        "TargetName": self._credential_target(),
                        "CredentialBlob": key,
                        "Persist": win32cred.CRED_PERSIST_LOCAL_MACHINE,
                        "UserName": f"API Key ({urlparse(base_url).hostname})",
                    },
                    0,
                )
            except Exception as error:
                QMessageBox.warning(self, "保存失败", f"无法写入 Windows 凭据库：{error}")
                return False
        self.api_status.setText(
            f"API 配置已保存在本机；服务商：{self.api_provider_input.currentText()}；"
            f"对话模型：{model or '未配置'}；图片模型：{image_model or '未配置'}；"
            f"推理：{self.api_reasoning_input.currentData()}。"
        )
        return True

    def _current_api_key(self) -> str:
        return self.api_key_input.text().strip() or self._environment_api_key() or self._load_stored_api_key()

    def _api_job_environment(self, key: str) -> dict[str, str]:
        return {
            "OPENAI_API_KEY": key,
            "OPENAI_BASE_URL": self._normalized_api_base_url(),
            "OPENAI_REASONING_EFFORT": str(self.api_reasoning_input.currentData() or "medium"),
            "OPENAI_DISABLE_RESPONSE_STORAGE": "1" if self.api_disable_storage.isChecked() else "0",
            "HIESG_NETWORK_MODE": str(self.api_network_mode.currentData() or "auto"),
        }

    def _api_flow_target_context(self) -> dict:
        page = self._selected_flow_page()
        disclosure = self.flow_item.currentData() or self.flow_item.currentText().strip()
        if not page or not disclosure:
            return {}
        return {
            "pageIndex": int(page.get("pageIndex", 0)),
            "section": str(page.get("section", "")),
            "disclosureItem": str(disclosure),
        }

    def test_api_connection(self) -> None:
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请填写当前服务商签发的新 API Key，并安全保存后重试。")
            return
        model = self.api_model_input.currentText().strip()
        if not model:
            QMessageBox.warning(self, "缺少模型", "请选择或输入要测试的 Responses API 模型。")
            return
        if not self.save_api_settings():
            return
        self.api_last_error = ""
        self.api_output_buffer = ""
        self.api_chat_status.setText("状态：正在检查鉴权并刷新真实模型；仅在发现文本模型时执行最小文本调用……")
        self.begin_run(
            "API连接诊断",
            [{
                "title": "API端点与文本能力测试",
                "program": str(self.node),
                "args": [str(API_DIAGNOSTIC), "--model", model],
                "env": self._api_job_environment(key),
            }],
        )

    def _run_api_assistant(self, mode: str) -> None:
        if self.process and self.process.state() != QProcess.NotRunning:
            QMessageBox.warning(self, "任务正在运行", "请先停止当前任务，或等待任务结束。")
            return
        if not API_ASSISTANT.exists():
            QMessageBox.critical(self, "缺少API组件", f"未找到：{API_ASSISTANT}")
            return
        prompt = self.api_chat_prompt.toPlainText().strip()
        if not prompt:
            QMessageBox.information(self, "请输入内容", "请先输入问题或图片生成要求。")
            return
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请填写当前服务商签发的 API Key，或安全保存后重试。")
            return
        chat_model = self.api_model_input.currentText().strip()
        image_model = self.api_image_model_input.currentText().strip()
        model = image_model if mode == "image" else chat_model
        if not model:
            QMessageBox.warning(
                self,
                "缺少模型",
                "请填写图片模型（例如 gpt-image-2）。" if mode == "image" else "请填写服务商实际开放的对话模型。",
            )
            return
        if not self.save_api_settings():
            return
        self.api_output_buffer = ""
        self.api_last_error = ""
        disable_storage = self.api_disable_storage.isChecked()
        request = {
            "mode": mode,
            "model": chat_model,
            "imageModel": image_model,
            "input": prompt,
            "reasoningEffort": self.api_reasoning_input.currentData() or "medium",
            "store": not disable_storage,
            "previousResponseId": None if disable_storage else self.api_conversation_id,
            "history": self.api_conversation_history if disable_storage else [],
            "includeScanContext": bool(
                self.api_include_scan.isChecked()
                and not self.api_conversation_id
                and not self.api_conversation_history
            ),
            "scanFile": str(PAGES),
            "targetContext": self._api_flow_target_context(),
            "lastImagePath": (
                str(self.api_last_image_path)
                if mode == "image" and self.api_last_image_path and self.api_last_image_path.is_file()
                else None
            ),
            "image": {
                "apiMode": "images" if image_model.lower().startswith("gpt-image") else "responses",
                "size": self.api_image_size.currentData() or "1536x1024",
                "quality": self.api_image_quality.currentData() or "low",
                "action": "auto" if self.api_last_image_path else "generate",
            },
        }
        API_ASSISTANT_REQUEST.write_text(
            json.dumps(request, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        try:
            API_ASSISTANT_RESPONSE.unlink(missing_ok=True)
        except OSError:
            pass
        mode_label = "图片要求" if mode == "image" else "你"
        self.api_chat_history.appendPlainText(f"{mode_label}：{prompt}\n")
        self.api_pending_message = {"role": "user", "content": prompt, "mode": mode}
        self.api_chat_prompt.clear()
        self.api_chat_status.setText(
            f"状态：正在调用 Images API；图片模型：{image_model}，通常需要几十秒到数分钟……"
            if mode == "image"
            else f"状态：正在等待 API 回复；对话模型：{chat_model}……"
        )
        title = "OpenAI API图片生成" if mode == "image" else "OpenAI API智能对话"
        self.begin_run(
            "API图片生成" if mode == "image" else "API智能对话",
            [
                {
                    "title": title,
                    "program": str(self.node),
                    "args": [
                        str(API_ASSISTANT),
                        "--request",
                        str(API_ASSISTANT_REQUEST),
                        "--output",
                        str(API_ASSISTANT_RESPONSE),
                        "--image-dir",
                        str(API_IMAGE_DIR),
                    ],
                    "env": self._api_job_environment(key),
                }
            ],
        )

    def send_api_chat(self) -> None:
        self._run_api_assistant("chat")

    def generate_api_image(self) -> None:
        self._run_api_assistant("image")

    def reset_api_conversation(self) -> None:
        if self.process and self.process.state() != QProcess.NotRunning:
            QMessageBox.information(self, "任务正在运行", "请等待当前 API 请求结束后再开始新对话。")
            return
        self.api_conversation_id = None
        self.api_conversation_history.clear()
        self.api_pending_message = None
        self.api_last_image_path = None
        self.api_chat_history.clear()
        self.api_image_preview.clear()
        self.api_image_preview.setText("尚未通过 API 生成图片")
        self.api_use_image_button.setEnabled(False)
        self.api_chat_status.setText("状态：已开始新对话；后续消息不会沿用上一段上下文。")

    def _refresh_api_assistant_result(self) -> None:
        result = load_json(API_ASSISTANT_RESPONSE, {})
        if not result:
            self.api_chat_status.setText("状态：API 请求结束，但没有生成可读取的结果文件。")
            return
        response_id = str(result.get("responseId", "")).strip()
        storage_enabled = bool(result.get("store", True))
        if response_id and storage_enabled:
            self.api_conversation_id = response_id
        elif not storage_enabled:
            self.api_conversation_id = None
        answer = str(result.get("text", "")).strip()
        images = [Path(item) for item in result.get("images", []) if str(item).strip()]
        if answer:
            self.api_chat_history.appendPlainText(f"助手：{answer}\n")
        elif images:
            self.api_chat_history.appendPlainText("助手：图片已生成，可继续输入修改要求。\n")
        if not storage_enabled and self.api_pending_message:
            self.api_conversation_history.append(
                {"role": "user", "content": self.api_pending_message.get("content", "")}
            )
            assistant_context = answer or ("已按要求生成图片。" if images else "请求已完成。")
            self.api_conversation_history.append({"role": "assistant", "content": assistant_context})
            self.api_conversation_history = self.api_conversation_history[-20:]
        self.api_pending_message = None
        if images and images[-1].is_file():
            candidate = images[-1]
            pixmap = QPixmap(str(candidate))
            if not pixmap.isNull():
                self.api_last_image_path = candidate
                self.api_image_preview.setPixmap(
                    pixmap.scaled(430, 235, Qt.KeepAspectRatio, Qt.SmoothTransformation)
                )
                self.api_use_image_button.setEnabled(True)
            else:
                self.api_chat_history.appendPlainText(f"系统：图片文件无法读取：{candidate}\n")
                self.api_use_image_button.setEnabled(False)
        usage = result.get("usage", {})
        tokens = usage.get("total_tokens") or usage.get("totalTokens")
        suffix = f"；本次总 Token：{tokens}" if tokens else ""
        if self.api_last_image_path and self.api_last_image_path.is_file():
            self.api_chat_status.setText(
                f"状态：完成{suffix}；图片：{self.api_last_image_path.name}。"
                "可继续描述修改，或导入流程图上传区复核。"
            )
        else:
            self.api_chat_status.setText(f"状态：对话回复完成{suffix}。")

    def use_api_image_for_flowchart(self) -> None:
        image_path = self.api_last_image_path
        page = self._selected_flow_page()
        disclosure = self.flow_item.currentData() or self.flow_item.currentText().strip()
        if not image_path or not image_path.is_file():
            QMessageBox.warning(self, "尚无图片", "请先通过 API 生成并预览图片。")
            return
        if not page or not disclosure:
            QMessageBox.warning(self, "缺少上传目标", "请先扫描 HiESG，并在“流程图”页选择报告页和披露项。")
            return
        title = self.flow_title.text().strip() or "API 生成 ESG 图表"
        identifier = f"api_image_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
        manifest = {
            "version": 1,
            "generatedAt": datetime.now().isoformat(timespec="seconds"),
            "pageIndex": int(page.get("pageIndex", 0)),
            "section": str(page.get("section", "")),
            "disclosureItem": str(disclosure),
            "title": title,
            "template": "OpenAI API 图片",
            "steps": [],
            "pngFile": str(image_path),
            "svgFile": "",
            "reviewed": False,
        }
        section = str(page.get("section", "")).split("（", 1)[0].strip()
        plan = {
            "version": 1,
            "description": "由 OpenAI API 生成并导入；必须在桌面软件中预览确认后方可上传。",
            "operations": [
                {
                    "id": identifier,
                    "enabled": False,
                    "pageIndex": int(page.get("pageIndex", 0)),
                    "sectionContains": section,
                    "disclosureItemContains": str(disclosure),
                    "type": "flowchart_upload",
                    "title": title,
                    "file": str(image_path),
                    "reviewStatus": "待审核",
                    "evidence": "用户通过 OpenAI API 生成并在桌面软件中预览的原创图片",
                    "notes": "必须核对图片中的文字、流程、数字与企业实际情况；默认不覆盖已有图片。",
                }
            ],
        }
        FLOWCHART_MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        FLOWCHART_PLAN.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self._show_flowchart_preview()
        self.sidebar.setCurrentIndex(2)
        self.flow_status.setText(
            f"API 图片已导入待审核上传区：第 {manifest['pageIndex']} 页 → {disclosure}。\n"
            "请核对图片文字、数据与企业事实；确认后再点击上传。"
        )

    def _load_company_facts_editor(self) -> None:
        profile = load_json(COMPANY_FACTS, {"facts": {}})
        facts = profile.get("facts", {})
        preferred = (
            "公司名称", "法律形式", "主营业务", "核心产品与服务", "主要经营环节",
            "主要运营地", "组织与职责", "已实施制度和流程", "环境管理实践",
            "员工与安全实践", "客户与供应链实践", "资料来源",
        )
        lines = []
        used = set()
        for key in preferred:
            lines.append(f"{key}：{facts.get(key, '')}")
            used.add(key)
        for key, value in facts.items():
            if key not in used:
                lines.append(f"{key}：{value}")
        self.company_facts_editor.setPlainText("\n".join(lines))

    def _company_facts_from_editor(self) -> dict[str, str]:
        facts: dict[str, str] = {}
        for raw_line in self.company_facts_editor.toPlainText().splitlines():
            line = raw_line.strip()
            if not line:
                continue
            parts = re.split(r"[：:]", line, maxsplit=1)
            if len(parts) != 2:
                continue
            key, value = (item.strip() for item in parts)
            if key and value and not re.search(r"待填写|待核验|请补充|TBD|TODO", value, re.I):
                facts[key] = value
        return facts

    def save_company_facts(self) -> bool:
        facts = self._company_facts_from_editor()
        if not facts.get("公司名称"):
            QMessageBox.warning(self, "缺少企业名称", "企业事实库必须包含“公司名称：实际名称”。")
            return False
        profile = {
            "version": 1,
            "updatedAt": datetime.now().isoformat(timespec="seconds"),
            "facts": facts,
            "sourceNote": "由用户在桌面软件中根据营业执照、制度、台账及业务资料逐项填写并确认。",
        }
        COMPANY_FACTS.write_text(json.dumps(profile, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.api_status.setText(f"企业事实库已保存：{len(facts)} 项。只有非空、无占位词的事实会发送给API。")
        return True

    def scan_case_style_range(self) -> None:
        if not PAGES.exists():
            QMessageBox.warning(self, "尚未扫描", "请先执行“仅扫描HiESG”，再扫描优秀案例风格。")
            return
        start, end = self.from_page.value(), self.to_page.value()
        if start > end:
            QMessageBox.warning(self, "页码范围错误", "起始页不能大于结束页。")
            return
        reply = QMessageBox.question(
            self,
            "确认扫描优秀案例风格",
            f"将只读扫描第 {start}–{end} 页的“查看优秀案例”，提取段落结构和语气并保存到本机。\n\n"
            "不会复制案例到报告，不调用API，也不会填写或保存网页。是否开始？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.Yes,
        )
        if reply != QMessageBox.Yes:
            return
        self.api_status.setText(f"正在只读扫描第 {start}–{end} 页优秀案例风格；已扫描页面会复用缓存。")
        self.begin_run(
            "扫描优秀案例写作风格",
            [self.node_job(
                f"只读扫描第 {start}–{end} 页优秀案例风格",
                str(CASE_STYLE_SCANNER), "--from-page", str(start), "--to-page", str(end),
            )],
        )

    def _style_generation_counts(self, mode: str, start: int, end: int) -> tuple[int, int]:
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        targets = 0
        target_pages = set()
        for page in pages:
            page_index = int(page.get("pageIndex", 0))
            if not start <= page_index <= end:
                continue
            for card in page.get("cards", []):
                existing = [normalize_ui_text(value) for value in card.get("textBlocks", []) if normalize_ui_text(value)]
                if mode == "all_text":
                    eligible = len(existing) <= 1
                elif mode == "rewrite_existing":
                    eligible = len(existing) == 1
                else:
                    eligible = len(existing) == 0
                if eligible and normalize_ui_text(card.get("item", "")):
                    targets += 1
                    target_pages.add(page_index)
        return targets, len(target_pages)

    def _generate_style_texts(self, mode: str) -> None:
        if not PAGES.exists():
            QMessageBox.warning(self, "尚未扫描", "请先完成网站扫描。重写功能依赖最新正文缓存。")
            return
        if not CASE_STYLE_CORPUS.exists():
            QMessageBox.warning(self, "尚无优秀案例风格库", "请先点击“扫描当前页码范围的优秀案例风格”。")
            return
        facts = self._company_facts_from_editor()
        if len(facts) < 4 or not facts.get("主营业务") or not facts.get("主要经营环节"):
            QMessageBox.warning(
                self,
                "企业事实不足",
                "请至少填写并保存4项真实信息，且必须包括“主营业务”和“主要经营环节”。\n"
                "否则无法做到具体、贴合企业，又不编造事实。",
            )
            return
        if not self.save_company_facts():
            return
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请先安全保存可用的 API Key。")
            return
        model = self.api_model_input.currentText().strip()
        start, end = self.from_page.value(), self.to_page.value()
        targets, api_calls = self._style_generation_counts(mode, start, end)
        if not targets:
            QMessageBox.information(self, "没有目标", "当前页码范围没有符合条件的正文。")
            return
        action_map = {
            "rewrite_existing": "重写现有正文",
            "draft_empty": "生成空白项正文",
            "all_text": "重写现有正文并补齐空白项",
        }
        action = action_map.get(mode, "生成正文")
        reply = QMessageBox.question(
            self,
            f"确认API{action}",
            f"范围：第 {start}–{end} 页\n目标正文：{targets} 项\n预计最多API调用：{api_calls} 次（按页生成）\n\n"
            "API将使用企业事实库和本机优秀案例风格缓存。事实不足的事故、处罚、目标、认证和量化项会跳过，"
            "不会编造。生成结果默认待审核，不会立即修改网站。是否继续？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        if not self.save_api_settings():
            return
        args = [
            str(API_GENERATOR), "--model", model,
            "--from-page", str(start), "--to-page", str(end),
            "--profile", str(COMPANY_FACTS), "--style-corpus", str(CASE_STYLE_CORPUS),
        ]
        if mode == "rewrite_existing":
            args.append("--rewrite-existing")
        elif mode == "all_text":
            args.append("--all-text")
        title_map = {
            "rewrite_existing": "API优秀案例风格重写正文",
            "draft_empty": "API优秀案例风格生成空白正文",
            "all_text": "API优秀案例风格一键重写补齐正文",
        }
        title = title_map.get(mode, "API优秀案例风格生成正文")
        self.api_status.setText(f"正在{action}：按页调用API，逐项检查案例长句重复、模板话术和无依据数字……")
        self.begin_run(
            action,
            [{
                "title": title,
                "program": str(self.node),
                "args": args,
                "env": self._api_job_environment(key),
            }],
        )

    def rewrite_existing_with_style(self) -> None:
        self._generate_style_texts("rewrite_existing")

    def rewrite_all_text_with_style(self) -> None:
        self._generate_style_texts("all_text")

    def generate_with_api(self) -> None:
        self._generate_style_texts("draft_empty")

    def scan_only(self) -> None:
        self.begin_run(
            "仅扫描HiESG",
            [self.node_job("扫描HiESG全部页面", str(AGENT), "inspect")],
        )

    def _latest_api_chunk_dir(self) -> Path | None:
        build_dir = ROOT / "build"
        if not build_dir.exists():
            return None
        candidates = [
            item for item in build_dir.iterdir()
            if item.is_dir() and item.name.startswith("hiesg-text-chunks-")
        ]
        if not candidates:
            return None
        return max(candidates, key=lambda item: item.stat().st_mtime)

    def _api_chunk_jobs(self, apply_after_merge: bool) -> list[dict]:
        start, end = self.from_page.value(), self.to_page.value()
        jobs = [
            self.node_job("合并已生成API正文片段", str(API_CHUNK_MERGER), "--approve"),
            self.node_job(
                "校验合并后的API正文计划",
                str(AGENT), "validate", "--plan", str(PLAN),
                "--from-page", str(start), "--to-page", str(end),
            ),
            self.node_job(
                "离线预演合并后的API正文计划",
                str(AGENT), "preflight", "--plan", str(PLAN),
                "--from-page", str(start), "--to-page", str(end),
            ),
        ]
        if apply_after_merge:
            jobs.append(
                self.node_job(
                    f"填报已生成API正文第 {start}–{end} 页",
                    str(AGENT), "run", "--plan", str(PLAN), "--apply", "--save",
                    "--from-page", str(start), "--to-page", str(end),
                )
            )
        return jobs

    def merge_api_chunks_plan(self) -> None:
        if not API_CHUNK_MERGER.exists():
            QMessageBox.warning(self, "缺少合并器", "未找到 api-chunk-plan-merger.mjs，请先更新软件文件。")
            return
        latest = self._latest_api_chunk_dir()
        if not latest:
            QMessageBox.warning(self, "没有已生成片段", "未找到 build/hiesg-text-chunks-* 目录。请先完成一次 API 分批生成。")
            return
        reply = QMessageBox.question(
            self,
            "合并已生成API内容",
            f"将使用最近的 API 分批生成目录：\n{latest}\n\n"
            "只合并已经由 API 成功生成的正文，不重新调用 API，不包含兜底文本。\n"
            "合并后会自动设置为已审核并启用，然后执行校验与离线预演。是否继续？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.Yes,
        )
        if reply != QMessageBox.Yes:
            return
        self.api_status.setText("正在合并已生成API正文片段；本步骤不重新调用API。")
        self.begin_run("合并已生成API正文", self._api_chunk_jobs(False))

    def merge_and_apply_api_chunks(self) -> None:
        if not API_CHUNK_MERGER.exists():
            QMessageBox.warning(self, "缺少合并器", "未找到 api-chunk-plan-merger.mjs，请先更新软件文件。")
            return
        latest = self._latest_api_chunk_dir()
        if not latest:
            QMessageBox.warning(self, "没有已生成片段", "未找到 build/hiesg-text-chunks-* 目录。请先完成一次 API 分批生成。")
            return
        start, end = self.from_page.value(), self.to_page.value()
        if start > end:
            QMessageBox.warning(self, "页码范围错误", "起始页不能大于结束页。")
            return
        reply = QMessageBox.question(
            self,
            "合并并直接填报",
            f"将使用最近的 API 分批生成目录：\n{latest}\n\n"
            f"随后自动校验、离线预演，并正式填报保存第 {start}–{end} 页范围内已生成的 API 正文。\n"
            "本流程不重新调用 API，不包含兜底文本，不提交或发布报告。是否开始？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        self.regenerate.setChecked(False)
        self.api_status.setText(f"正在合并并填报已生成API正文：第 {start}–{end} 页。")
        self.begin_run("合并并填报已生成API正文", self._api_chunk_jobs(True))

    def approve_api_plan(self) -> None:
        plan = load_json(PLAN, {})
        operations = plan.get("operations", [])
        if not operations or not all(str(item.get("id", "")).startswith("api_") for item in operations):
            QMessageBox.warning(self, "没有API初稿", "当前计划不是 API 生成的初稿。")
            return
        replace_count = sum(item.get("type") == "replace_text" for item in operations)
        change_note = (
            f"其中 {replace_count} 条将替换网页现有正文；执行时若原文与生成时不同会自动停止，避免覆盖人工修改。\n\n"
            if replace_count else ""
        )
        reply = QMessageBox.question(
            self,
            "确认批准API初稿",
            f"请确认你已阅读复核文件，并核对全部 {len(operations)} 条内容。\n\n"
            f"{change_note}"
            "批准后这些内容将可以进入离线预演和正式填报。是否继续？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        for operation in operations:
            operation["enabled"] = True
            operation["reviewStatus"] = "已审核"
        PLAN.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.regenerate.setChecked(False)
        self.api_status.setText(f"已批准 {len(operations)} 条API初稿；请先执行“校验与离线预演”。")
        self.refresh_metrics()

    @staticmethod
    def _normalize_site_url(value: str) -> str:
        candidate = value.strip()
        redirect_prefixes = ("service=", "redirect_uri=", "redirecturl=", "returnurl=", "target=", "url=")
        if candidate.lower().startswith(redirect_prefixes) and "=" in candidate:
            candidate = candidate.split("=", 1)[1]
        for _ in range(3):
            decoded = unquote(candidate)
            if decoded == candidate:
                break
            candidate = decoded
        if candidate.startswith("//"):
            candidate = f"https:{candidate}"
        parsed = urlparse(candidate)
        if not parsed.scheme and "." in candidate.split("/", 1)[0]:
            candidate = f"https://{candidate}"
        return candidate

    def analyze_site(self) -> None:
        if self.process and self.process.state() != QProcess.NotRunning:
            QMessageBox.warning(self, "任务正在运行", "请先停止当前任务，或等待任务结束。")
            return
        value = self._normalize_site_url(self.site_url_input.text())
        parsed = urlparse(value)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            QMessageBox.warning(
                self,
                "网址错误",
                "请输入完整网址、未带协议的域名，或完整的 service/redirect_uri 跳转参数。",
            )
            return
        self.site_url_input.setText(value)
        self.site_waiting_login = False
        self.site_output_buffer = ""
        self.site_continue_button.setEnabled(False)
        self.site_public_button.setEnabled(False)
        self.site_status.setText("状态：阶段 1/4，准备启动分析浏览器")
        self.site_result.setPlainText(
            "阶段 1/4：启动独立分析浏览器\n"
            "阶段 2/4：检查跳转与登录状态\n"
            "阶段 3/4：读取页面结构\n"
            "阶段 4/4：生成可行性结论\n\n"
            "如果弹出的浏览器停在登录页，请先完成登录，再点击本页的“已登录，继续分析”。"
        )
        try:
            SITE_ANALYSIS.unlink(missing_ok=True)
        except OSError:
            pass
        self.begin_run(
            "网站可行性分析",
            [
                self.node_job(
                    "只读扫描网站结构",
                    str(SITE_ANALYZER),
                    "--url",
                    value,
                    "--output",
                    str(SITE_ANALYSIS),
                    "--interactive",
                )
            ],
        )

    def _refresh_flow_pages(self) -> None:
        selected = self.flow_page.currentData() if self.flow_page.count() else None
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        self.flow_page.blockSignals(True)
        self.flow_page.clear()
        for page in pages:
            index = int(page.get("pageIndex", 0))
            self.flow_page.addItem(f"{index}. {page.get('section', '-')}", index)
        self.flow_page.blockSignals(False)
        if selected is not None:
            found = self.flow_page.findData(selected)
            if found >= 0:
                self.flow_page.setCurrentIndex(found)
        self._refresh_flow_items()

    def _refresh_flow_items(self) -> None:
        selected = self.flow_item.currentData() if self.flow_item.count() else None
        page_index = self.flow_page.currentData()
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        page = next((item for item in pages if int(item.get("pageIndex", 0)) == page_index), {})
        self.flow_item.clear()
        for card in page.get("cards", []):
            item = str(card.get("item", "")).strip()
            if item:
                self.flow_item.addItem(item, item)
        if selected is not None:
            found = self.flow_item.findData(selected)
            if found < 0:
                found = next((index for index in range(self.flow_item.count()) if normalize_ui_text(self.flow_item.itemData(index)) == normalize_ui_text(selected)), -1)
            if found >= 0:
                self.flow_item.setCurrentIndex(found)

    def _refresh_management_pages(self) -> None:
        selected = self.management_page.currentData() if self.management_page.count() else None
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        self.management_page.blockSignals(True)
        self.management_page.clear()
        for page in pages:
            index = int(page.get("pageIndex", 0))
            self.management_page.addItem(f"{index}. {page.get('section', '-')}", index)
        self.management_page.blockSignals(False)
        if selected is not None:
            found = self.management_page.findData(selected)
            if found >= 0:
                self.management_page.setCurrentIndex(found)
        self._refresh_management_items()

    def _refresh_management_items(self) -> None:
        selected = self.management_item.currentData() if self.management_item.count() else None
        page_index = self.management_page.currentData()
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        page = next((item for item in pages if int(item.get("pageIndex", 0)) == page_index), {})
        self.management_item.clear()
        for card in page.get("cards", []):
            disclosure = str(card.get("item", "")).strip()
            if disclosure:
                self.management_item.addItem(disclosure, disclosure)
        if selected is not None:
            found = self.management_item.findData(selected)
            if found < 0:
                found = next((index for index in range(self.management_item.count()) if normalize_ui_text(self.management_item.itemData(index)) == normalize_ui_text(selected)), -1)
            if found >= 0:
                self.management_item.setCurrentIndex(found)

    @staticmethod
    def _artifact_context(page_index, disclosure: str) -> dict:
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        page = next((item for item in pages if int(item.get("pageIndex", 0)) == int(page_index or 0)), {})
        card = next((item for item in page.get("cards", []) if normalize_ui_text(item.get("item", "")) == normalize_ui_text(disclosure)), {})
        if not page or not card:
            return {}
        source_blocks = [str(value).strip() for value in card.get("textBlocks", []) if str(value).strip()]
        source_tables = []
        for table in card.get("tables", []):
            matrix = table.get("matrix", []) if isinstance(table, dict) else []
            if not isinstance(matrix, list):
                continue
            rows = [[str(cell).strip() for cell in row] for row in matrix if isinstance(row, list) and any(str(cell).strip() for cell in row)]
            if rows:
                source_tables.append({"title": str(table.get("title", "")).strip(), "matrix": rows})
        return {
            "pageIndex": int(page.get("pageIndex", 0)),
            "section": str(page.get("section", "")),
            "disclosureItem": str(card.get("item", "")).strip(),
            "guidance": str(card.get("guidance", "")).strip(),
            "sourceContent": "\n".join(source_blocks)[:16000],
            "sourceTables": source_tables[:8],
            "sourceFlowcharts": card.get("flowcharts", [])[:4] if isinstance(card.get("flowcharts", []), list) else [],
        }

    def _apply_flow_template(self, name: str) -> None:
        templates = {
            "数据采集与复核": ("ESG 数据采集、复核与披露流程", ["明确指标口径与责任部门", "业务部门收集原始数据", "责任人执行一级复核", "归口部门交叉校验", "异常数据退回整改", "管理层审定后披露"]),
            "风险识别与闭环": ("ESG 风险识别与闭环管理流程", ["识别风险来源", "开展风险评估", "确定风险等级", "制定应对措施", "跟踪整改进展", "复核成效并闭环"]),
            "事件响应与整改": ("事件响应、调查与整改流程", ["事件发现与报告", "启动分级响应", "调查原因与影响", "制定整改措施", "落实并跟踪整改", "复盘验证与归档"]),
            "供应商准入与评价": ("供应商准入与评价流程", ["供应商信息收集", "资质与合规审查", "ESG 风险评估", "准入审批与建档", "履约绩效评价", "整改、退出或续用"]),
            "利益相关方沟通": ("利益相关方沟通与反馈流程", ["识别利益相关方", "收集关注议题", "制定沟通计划", "开展沟通与意见征询", "归集分析反馈", "回应改进并持续跟踪"]),
            "合规管理闭环": ("合规要求识别、执行与改进流程", ["识别适用法规与要求", "评估合规义务与风险", "分解责任与控制措施", "开展执行检查", "整改发现的问题", "复核成效并持续改进"]),
            "员工权益保障": ("员工诉求沟通与权益保障流程", ["收集员工意见与诉求", "登记并分类问题", "评估影响与处理等级", "责任部门调查处理", "向员工反馈处理结果", "跟踪验证并归档"]),
            "职业健康安全": ("职业健康安全风险管控流程", ["识别作业活动与危险源", "评估职业健康安全风险", "制定分级管控措施", "开展培训与现场执行", "检查隐患并落实整改", "复核效果并更新清单"]),
            "供应链 ESG 管理": ("供应链 ESG 全生命周期管理流程", ["建立供应商 ESG 要求", "准入尽调与风险分级", "合同嵌入责任条款", "履约监测与定期评价", "推动高风险事项整改", "复评并决定续用或退出"]),
            "数据安全事件响应": ("数据安全事件响应与恢复流程", ["监测并识别异常事件", "报告并启动分级响应", "隔离风险与控制影响", "调查原因并修复漏洞", "恢复业务并验证安全", "复盘改进与记录归档"]),
            "生态影响管理": ("生态影响识别与减缓流程", ["识别项目生态敏感因素", "评估潜在影响与风险", "制定避让减缓措施", "落实现场保护要求", "监测生态影响变化", "评估成效并持续改进"]),
            "客户投诉处理": ("客户投诉受理与闭环改进流程", ["多渠道受理客户投诉", "登记分类并确认诉求", "调查原因与责任环节", "制定并实施解决方案", "回访客户确认结果", "分析共性问题并改进"]),
            "培训发展管理": ("员工培训与职业发展管理流程", ["识别岗位能力需求", "制定年度培训计划", "组织实施培训项目", "记录参与与完成情况", "评估培训应用效果", "优化课程与发展计划"]),
        }
        if name in {"网站内容自动提取（API推荐）", "自定义"} or name not in templates:
            return
        title, steps = templates[name]
        self.flow_title.setText(title)
        self.flow_steps.setPlainText("\n".join(steps))

    def _selected_flow_page(self) -> dict:
        page_index = self.flow_page.currentData()
        return next(
            (item for item in load_json(PAGES, {"pages": []}).get("pages", []) if int(item.get("pageIndex", 0)) == page_index),
            {},
        )

    def _api_artifact_job(self, request: dict, status_target: str) -> None:
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请先在“API生成”页签填写并安全保存可用的 API Key。")
            return
        model = self.api_model_input.currentText().strip()
        if not model:
            QMessageBox.warning(self, "缺少模型", "请选择服务商真实开放的 Responses API 对话模型。")
            return
        if not self.save_api_settings():
            return
        API_ARTIFACT_REQUEST.write_text(
            json.dumps(request, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        try:
            API_ARTIFACT_RESULT.unlink(missing_ok=True)
        except OSError:
            pass
        self.api_output_buffer = ""
        self.api_last_error = ""
        title = "API按网站内容生成流程图" if request.get("mode") == "flowchart" else "API按披露项生成管理表"
        if status_target == "flow":
            self.flow_status.setText("API正在读取网站当前正文、管理表和填报指引，提炼实际业务动作并生成流程……")
        else:
            self.management_status.setText("API正在按当前披露项生成2–5列、2–6行的管理表草案……")
        self.begin_run(
            title,
            [{
                "title": title,
                "program": str(self.node),
                "args": [
                    str(API_ARTIFACT_GENERATOR),
                    "--request", str(API_ARTIFACT_REQUEST),
                    "--model", model,
                ],
                "env": self._api_job_environment(key),
            }],
        )

    def generate_api_flowchart(self) -> None:
        disclosure = self.flow_item.currentData() or self.flow_item.currentText().strip()
        context = self._artifact_context(self.flow_page.currentData(), str(disclosure))
        if not context:
            QMessageBox.warning(self, "缺少扫描数据", "请先扫描 HiESG，再选择要生成流程图的报告页和披露项。")
            return
        timeline_index = self.flow_visual_style.findData("timeline")
        if timeline_index >= 0:
            self.flow_visual_style.setCurrentIndex(timeline_index)
        request = {
            **context,
            "mode": "flowchart",
            "userInstructions": "以网站当前披露正文和表格为主要依据，提取其中实际出现的业务或管理动作，生成简洁单线流程；下方手工步骤不作为约束，来源未出现的事实不要新增。",
            "visualStyle": "timeline",
            "colorTheme": str(self.flow_color_theme.currentData() or "esg"),
        }
        self._api_artifact_job(request, "flow")

    def generate_management_table(self) -> None:
        disclosure = self.management_item.currentData() or self.management_item.currentText().strip()
        context = self._artifact_context(self.management_page.currentData(), str(disclosure))
        if not context:
            QMessageBox.warning(self, "缺少扫描数据", "请先扫描 HiESG，再选择要生成管理表的报告页和披露项。")
            return
        request = {
            **context,
            "mode": "table",
            "userInstructions": self.management_requirement.toPlainText().strip(),
            "visualStyle": "timeline",
            "colorTheme": "esg",
        }
        self._api_artifact_job(request, "management")

    @staticmethod
    def _split_management_headers(value: str) -> list[str]:
        return [item.strip() for item in re.split(r"[|｜,，;；]", value) if item.strip()]

    def _apply_management_headers(self) -> None:
        headers = self._split_management_headers(self.management_headers.text())
        if not headers:
            return
        existing = [
            [
                self.management_preview.item(row, column).text()
                if self.management_preview.item(row, column) else ""
                for column in range(self.management_preview.columnCount())
            ]
            for row in range(self.management_preview.rowCount())
        ]
        self.management_preview.setColumnCount(len(headers))
        self.management_preview.setHorizontalHeaderLabels(headers)
        for row, values in enumerate(existing):
            for column, value in enumerate(values[:len(headers)]):
                self.management_preview.setItem(row, column, QTableWidgetItem(value))

    def _show_management_table_preview(self) -> None:
        result = load_json(API_ARTIFACT_RESULT, {})
        table = result.get("managementTable", {})
        if not table.get("enabled"):
            return
        headers = [str(item) for item in table.get("headers", [])]
        rows = [[str(cell) for cell in row] for row in table.get("rows", [])]
        self.management_title.setText(str(table.get("title", "")))
        self.management_headers.setText("｜".join(headers))
        self.management_preview.clear()
        self.management_preview.setColumnCount(len(headers))
        self.management_preview.setRowCount(len(rows))
        self.management_preview.setHorizontalHeaderLabels(headers)
        for row_index, row in enumerate(rows):
            for column_index, cell in enumerate(row):
                self.management_preview.setItem(row_index, column_index, QTableWidgetItem(cell))
        self.management_preview.resizeRowsToContents()
        request = result.get("request", {})
        self.management_status.setText(
            f"管理表草案已生成：第 {request.get('pageIndex', '-')} 页 → {request.get('disclosureItem', '-')}。\n"
            "可以直接修改表名、表头和单元格；逐格核对后再确认添加。"
        )

    def add_management_row(self) -> None:
        if self.management_preview.rowCount() >= 6:
            QMessageBox.information(self, "已达到上限", "简洁管理表最多保留6行内容。")
            return
        self.management_preview.insertRow(self.management_preview.rowCount())

    def remove_management_row(self) -> None:
        if self.management_preview.rowCount() <= 2:
            QMessageBox.information(self, "至少保留两行", "简洁管理表至少需要2行内容。")
            return
        row = self.management_preview.currentRow()
        self.management_preview.removeRow(row if row >= 0 else self.management_preview.rowCount() - 1)

    def apply_management_table(self) -> None:
        result = load_json(API_ARTIFACT_RESULT, {})
        plan = load_json(API_ARTIFACT_PLAN, {})
        request = result.get("request", {})
        operation = next((item for item in plan.get("operations", []) if item.get("type") == "management_table"), None)
        if not operation or not result.get("managementTable", {}).get("enabled"):
            QMessageBox.warning(self, "尚无管理表草案", "请先点击“API按当前披露项生成管理表”。")
            return
        selected_disclosure = self.management_item.currentData() or self.management_item.currentText().strip()
        if int(request.get("pageIndex", 0)) != int(self.management_page.currentData() or 0) or normalize_ui_text(request.get("disclosureItem", "")) != normalize_ui_text(selected_disclosure):
            QMessageBox.warning(self, "目标已经变化", "当前选择与草案生成时的披露项不一致，请重新生成管理表。")
            return
        self._apply_management_headers()
        title = self.management_title.text().strip()
        headers = self._split_management_headers(self.management_headers.text())
        rows = []
        for row_index in range(self.management_preview.rowCount()):
            row = [
                self.management_preview.item(row_index, column_index).text().strip()
                if self.management_preview.item(row_index, column_index) else ""
                for column_index in range(self.management_preview.columnCount())
            ]
            if any(row):
                rows.append(row)
        if not title or not 2 <= len(headers) <= 5 or not 2 <= len(rows) <= 6:
            QMessageBox.warning(self, "表格结构不完整", "表名不能为空；管理表需要2–5列表头和2–6行内容。")
            return
        if self.management_preview.columnCount() != len(headers) or any(len(row) != len(headers) or any(not cell for cell in row) for row in rows):
            QMessageBox.warning(self, "存在空白单元格", "请确保每一行的列数与表头一致，并补全所有单元格。")
            return
        if any(re.search(r"请填写|请替换|待核验|待补充|TBD|TODO", cell, re.I) for cell in [title, *headers, *[cell for row in rows for cell in row]]):
            QMessageBox.warning(self, "仍有占位文字", "请删除“请填写、待核验、TBD”等占位内容后再添加。")
            return
        reply = QMessageBox.question(
            self,
            "确认添加管理表",
            f"目标：HiESG 第 {request.get('pageIndex')} 页\n"
            f"披露项：{request.get('disclosureItem')}\n"
            f"表名：{title}\n"
            f"尺寸：{len(rows) + 1} 行 × {len(headers)} 列\n\n"
            "确认你已逐格核对公司制度和实际情况。软件将点击网页“新建管理表”、填写、保存并回读；不提交、不发布报告。",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        for item in plan.get("operations", []):
            item["enabled"] = False
        operation.update({
            "id": f"api_table_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')}",
            "enabled": True,
            "title": title,
            "headers": headers,
            "rows": rows,
            "reviewStatus": "已审核",
            "evidence": "用户在桌面软件中逐格复核并确认的API管理表草案",
        })
        API_ARTIFACT_PLAN.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        page_index = str(operation.get("pageIndex"))
        jobs = [
            self.node_job("校验管理表执行计划", str(AGENT), "validate", "--plan", str(API_ARTIFACT_PLAN)),
            self.node_job("离线匹配管理表目标", str(AGENT), "preflight", "--plan", str(API_ARTIFACT_PLAN)),
            self.node_job(
                f"新建并保存第 {page_index} 页管理表",
                str(AGENT), "run", "--plan", str(API_ARTIFACT_PLAN), "--apply", "--save",
                "--from-page", page_index, "--to-page", page_index,
            ),
        ]
        self.management_status.setText("已确认表格；正在复用扫描缓存直达目标页、新建管理表并保存……")
        self.begin_run("管理表添加", jobs)

    @staticmethod
    def _card_has_existing_table(card: dict) -> bool:
        for table in card.get("tables", []):
            if normalize_ui_text(table.get("title", "")):
                return True
            if any(normalize_ui_text(cell) for row in table.get("matrix", []) for cell in row):
                return True
        return False

    def _batch_target_summary(self, mode: str, start: int, end: int) -> tuple[int, int, list[str]]:
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        pending = 0
        existing = 0
        samples: list[str] = []
        for page in pages:
            page_index = int(page.get("pageIndex", 0))
            if not start <= page_index <= end:
                continue
            for card in page.get("cards", []):
                disclosure = normalize_ui_text(card.get("item", ""))
                if not disclosure:
                    continue
                already_exists = (
                    self._card_has_existing_table(card)
                    if mode == "table"
                    else bool(card.get("flowcharts", []))
                )
                if already_exists:
                    existing += 1
                else:
                    pending += 1
                    if len(samples) < 5:
                        samples.append(f"第 {page_index} 页｜{disclosure}")
        return pending, existing, samples

    def _run_batch_artifacts(self, mode: str) -> None:
        start = self.batch_from_page.value()
        end = self.batch_to_page.value()
        if start > end:
            QMessageBox.warning(self, "页码范围错误", "起始页不能大于结束页。")
            return
        if not PAGES.exists():
            QMessageBox.warning(self, "尚未扫描", "请先完成一次HiESG扫描；批量任务会直接复用该缓存。")
            return
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请先在“API生成”页签安全保存可用的 API Key。")
            return
        model = self.api_model_input.currentText().strip()
        if not model:
            QMessageBox.warning(self, "缺少模型", "请选择服务商真实开放的 Responses API 对话模型。")
            return
        if not API_BATCH_GENERATOR.exists():
            QMessageBox.critical(self, "缺少批量组件", f"找不到：{API_BATCH_GENERATOR}")
            return
        pending, existing, samples = self._batch_target_summary(mode, start, end)
        if pending <= 0:
            QMessageBox.information(
                self,
                "无需批量处理",
                f"第 {start}–{end} 页的披露项均已有{'管理表' if mode == 'table' else '流程图'}，没有新增目标。",
            )
            return
        type_label = "管理表" if mode == "table" else "流程图"
        sample_text = "\n".join(f"• {item}" for item in samples)
        reply = QMessageBox.question(
            self,
            f"确认批量生成并填写{type_label}",
            f"页码：第 {start}–{end} 页\n"
            f"预计API生成：{pending} 项（最多 {pending} 次文本模型调用）\n"
            f"扫描缓存已识别并跳过已有{type_label}：{existing} 项\n\n"
            f"部分目标：\n{sample_text}\n\n"
            "流程图以网站当前内容为依据；程序仅拦截占位词及网站来源中未出现的量化、认证、事故、处罚或绩效结论，来源已有信息可保留；"
            "生成后直接按页写入、保存并回读。实时发现已有内容或断点成功项会跳过。\n"
            "该操作会产生API费用并修改HiESG草稿，但不会提交或发布报告。是否继续？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        if not self.save_api_settings():
            return
        args = [
            str(API_BATCH_GENERATOR),
            "--mode", mode,
            "--from-page", str(start),
            "--to-page", str(end),
            "--model", model,
            "--visual-style", str(self.batch_visual_style.currentData() or "timeline"),
            "--color-theme", str(self.batch_color_theme.currentData() or "esg"),
        ]
        requirement = self.batch_requirement.toPlainText().strip()
        if requirement:
            args.extend(["--instructions", requirement])
        generate_title = f"API批量生成{type_label}计划"
        jobs = [
            {
                "title": generate_title,
                "program": str(self.node),
                "args": args,
                "env": self._api_job_environment(key),
            },
            self.node_job(f"校验批量{type_label}计划", str(AGENT), "validate", "--plan", str(API_BATCH_PLAN)),
            self.node_job(f"离线匹配批量{type_label}目标", str(AGENT), "preflight", "--plan", str(API_BATCH_PLAN)),
            self.node_job(
                f"批量填报并保存第 {start}–{end} 页{type_label}",
                str(AGENT), "run", "--plan", str(API_BATCH_PLAN), "--apply", "--save",
                "--from-page", str(start), "--to-page", str(end),
            ),
        ]
        self.batch_status.setPlainText(
            f"批量{type_label}任务已启动：第 {start}–{end} 页，预计 {pending} 项。\n"
            "API结果会逐项缓存；中断后重试可复用已生成内容。网站写入按页保存，失败会停止在当前页。"
        )
        self.begin_run(f"一键批量{type_label}", jobs)

    def batch_management_tables(self) -> None:
        self._run_batch_artifacts("table")

    def batch_flowcharts(self) -> None:
        self._run_batch_artifacts("flowchart")

    def _refresh_case_pages(self) -> None:
        selected = self.case_page.currentData() if self.case_page.count() else None
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        self.case_page.blockSignals(True)
        self.case_page.clear()
        for page in pages:
            index = int(page.get("pageIndex", 0))
            self.case_page.addItem(f"{index}. {page.get('section', '-')}", index)
        self.case_page.blockSignals(False)
        if selected is not None:
            found = self.case_page.findData(selected)
            if found >= 0:
                self.case_page.setCurrentIndex(found)
        self._refresh_case_items()

    def _refresh_case_items(self) -> None:
        selected = self.case_item.currentData() if self.case_item.count() else None
        page_index = self.case_page.currentData()
        pages = load_json(PAGES, {"pages": []}).get("pages", [])
        page = next((item for item in pages if int(item.get("pageIndex", 0)) == page_index), {})
        self.case_item.clear()
        for card in page.get("cards", []):
            item = str(card.get("item", "")).strip()
            if item:
                self.case_item.addItem(item, item)
        if selected is not None:
            found = self.case_item.findData(selected)
            if found < 0:
                found = next((index for index in range(self.case_item.count()) if normalize_ui_text(self.case_item.itemData(index)) == normalize_ui_text(selected)), -1)
            if found >= 0:
                self.case_item.setCurrentIndex(found)

    def scan_case_reference(self) -> None:
        page_index = self.case_page.currentData()
        disclosure = self.case_item.currentData() or self.case_item.currentText().strip()
        if not page_index or not disclosure:
            QMessageBox.warning(self, "缺少扫描数据", "请先扫描 HiESG，再选择报告页和披露项。")
            return
        self.case_status.setPlainText("正在读取优秀案例页签、只读说明和高分辨率图片……")
        self.begin_run(
            "扫描优秀案例",
            [self.node_job("读取并保存优秀案例参考", str(CASE_SCANNER), "--page-index", str(page_index), "--disclosure-item", disclosure)],
        )

    def generate_from_case(self) -> None:
        reference = load_json(CASE_REFERENCE, {})
        if not reference.get("cases"):
            QMessageBox.warning(self, "尚无案例参考", "请先执行“扫描当前优秀案例”。")
            return
        key = self._current_api_key()
        if not key:
            QMessageBox.warning(self, "缺少API Key", "请先在“API生成”页签填写或安全保存当前服务商的 API Key。")
            return
        selected_page = self.case_page.currentData()
        selected_item = self.case_item.currentData() or self.case_item.currentText().strip()
        if int(reference.get("pageIndex", 0)) != int(selected_page or 0) or normalize_ui_text(reference.get("disclosureItem")) != normalize_ui_text(selected_item):
            QMessageBox.warning(self, "案例目标已变化", "当前选择与上次案例扫描目标不一致，请重新扫描案例。")
            return
        model = self.api_model_input.currentText().strip()
        if not self.save_api_settings():
            return
        mode = str(self.case_mode.currentData() or "auto")
        self.case_status.setPlainText("正在分析案例的抽象结构并生成原创草案……\n不会复制案例原图、原句、企业名称或案例数据。")
        self.begin_run(
            "案例参考生成原创图表",
            [{
                "title": "API视觉分析案例并生成原创图表",
                "program": str(self.node),
                "args": [str(CASE_GENERATOR), "--model", model, "--mode", mode],
                "env": self._api_job_environment(key),
            }],
        )

    def apply_case_artifacts(self) -> None:
        plan = load_json(CASE_PLAN, {})
        operations = plan.get("operations", [])
        if not operations:
            QMessageBox.warning(self, "尚无图表草案", "请先扫描案例并用 API 生成原创图表。")
            return
        result = load_json(CASE_RESULT, {})
        summary = []
        for operation in operations:
            if operation.get("type") == "flowchart_upload":
                summary.append(f"• 上传流程图：{operation.get('title', '-')}")
            elif operation.get("type") == "management_table":
                summary.append(f"• 新建管理表：{operation.get('title', '-')}")
        reply = QMessageBox.question(
            self,
            "确认插入案例参考图表",
            f"目标：第 {result.get('source', {}).get('pageIndex', '-')} 页\n"
            f"披露项：{result.get('source', {}).get('disclosureItem', '-')}\n\n"
            + "\n".join(summary)
            + "\n\n确认你已阅读复核文件，并逐项核对企业实际制度和事实。程序将插入/上传、保存并回读校验；不提交、不发布。",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        for operation in operations:
            operation["enabled"] = True
            operation["reviewStatus"] = "已审核"
        CASE_PLAN.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        page_index = str(operations[0].get("pageIndex"))
        jobs = [
            self.node_job("校验案例原创图表计划", str(AGENT), "validate", "--plan", str(CASE_PLAN)),
            self.node_job("离线唯一匹配案例图表目标", str(AGENT), "preflight", "--plan", str(CASE_PLAN)),
            self.node_job(
                f"插入并保存第 {page_index} 页案例原创图表",
                str(AGENT), "run", "--plan", str(CASE_PLAN), "--apply", "--save",
                "--from-page", page_index, "--to-page", page_index,
            ),
        ]
        self.case_status.setPlainText("已批准原创图表；正在校验目标并插入/上传……")
        self.begin_run("案例原创图表填报", jobs)

    def _flowchart_request_from_form(self) -> dict | None:
        page = self._selected_flow_page()
        disclosure = self.flow_item.currentData() or self.flow_item.currentText().strip()
        title = self.flow_title.text().strip()
        steps = [line.strip() for line in self.flow_steps.toPlainText().splitlines() if line.strip()]
        if not page or not disclosure:
            QMessageBox.warning(self, "缺少扫描数据", "请先扫描 HiESG，再选择报告页和披露项。")
            return None
        if not title:
            QMessageBox.warning(self, "缺少标题", "请输入流程图标题。")
            return None
        if not 2 <= len(steps) <= 12:
            QMessageBox.warning(self, "步骤数量错误", "流程图必须包含 2–12 个步骤，每行一个步骤。")
            return None
        if any(len(step) > 36 for step in steps):
            QMessageBox.warning(self, "步骤文字过长", "单个步骤不能超过 36 个字符，请拆分或精简后再生成。")
            return None
        return {
            "pageIndex": int(page.get("pageIndex", 0)),
            "section": str(page.get("section", "")),
            "disclosureItem": disclosure,
            "template": self.flow_template.currentText(),
            "visualStyle": str(self.flow_visual_style.currentData() or "timeline"),
            "colorTheme": str(self.flow_color_theme.currentData() or "esg"),
            "title": title,
            "steps": steps,
        }

    def generate_flowchart(self) -> None:
        request = self._flowchart_request_from_form()
        if request is None:
            return
        FLOWCHART_REQUEST.write_text(json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.flow_status.setText(
            f"正在本地生成 PNG 与 SVG……\n"
            f"版式：{self.flow_visual_style.currentText()}；配色：{self.flow_color_theme.currentText()}。"
        )
        self.begin_run(
            "生成流程图预览",
            [self.node_job("本地生成流程图 PNG/SVG", str(FLOWCHART_GENERATOR), str(FLOWCHART_REQUEST))],
        )

    def generate_flowchart_gallery(self) -> None:
        request = self._flowchart_request_from_form()
        if request is None:
            return
        FLOWCHART_REQUEST.write_text(json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.flow_status.setText(
            f"正在生成同一流程的 6 种版式对比图……\n配色：{self.flow_color_theme.currentText()}。"
        )
        self.begin_run(
            "生成流程图版式画廊",
            [self.node_job(
                "本地生成六种流程图版式画廊",
                str(FLOWCHART_GENERATOR), str(FLOWCHART_REQUEST), "--gallery",
            )],
        )

    def _show_flowchart_preview(self) -> None:
        manifest = load_json(FLOWCHART_MANIFEST, {})
        png_file = Path(manifest.get("pngFile", ""))
        if not png_file.is_file():
            return
        pixmap = QPixmap(str(png_file))
        if pixmap.isNull():
            self.flow_preview.setText("预览图片读取失败，请打开流程图文件夹检查 PNG。")
            return
        self._flow_preview_source = pixmap
        self._scale_flow_preview()
        self.flow_status.setText(
            f"预览已生成：第 {manifest.get('pageIndex', '-')} 页 → {manifest.get('disclosureItem', '-')}。\n"
            f"版式：{FLOW_STYLE_LABELS.get(manifest.get('visualStyle', 'timeline'), manifest.get('visualStyle', 'timeline'))}；"
            f"配色：{FLOW_THEME_LABELS.get(manifest.get('colorTheme', 'esg'), manifest.get('colorTheme', 'esg'))}。\n"
            "请逐项核对标题、步骤顺序和企业实际制度；确认后再上传。"
        )

    def _scale_flow_preview(self) -> None:
        if self._flow_preview_source is None or self._flow_preview_source.isNull():
            return
        available_width = self.flow_preview.width() - 14 if hasattr(self, "flow_preview") else 430
        target_width = max(240, min(430, available_width if available_width > 40 else 430))
        target_height = max(135, round(target_width * 900 / 1600))
        self.flow_preview.setPixmap(
            self._flow_preview_source.scaled(target_width, target_height, Qt.KeepAspectRatio, Qt.SmoothTransformation)
        )

    def upload_flowchart(self) -> None:
        manifest = load_json(FLOWCHART_MANIFEST, {})
        plan = load_json(FLOWCHART_PLAN, {})
        operations = plan.get("operations", [])
        png_file = Path(manifest.get("pngFile", ""))
        if not operations or not png_file.is_file():
            QMessageBox.warning(self, "尚无流程图", "请先生成并预览流程图。")
            return
        operation = operations[0]
        reply = QMessageBox.question(
            self,
            "确认上传流程图",
            f"目标：HiESG 第 {operation.get('pageIndex')} 页\n"
            f"披露项：{operation.get('disclosureItemContains')}\n"
            f"图片：{png_file.name}\n\n"
            "确认你已核对图中全部流程步骤与公司实际制度一致。程序将上传该 PNG、点击保存并回读校验；不提交、不发布。",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        operation["enabled"] = True
        operation["reviewStatus"] = "已审核"
        manifest["reviewed"] = True
        manifest["reviewedAt"] = datetime.now().isoformat(timespec="seconds")
        FLOWCHART_PLAN.write_text(json.dumps(plan, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        FLOWCHART_MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        page_index = str(operation.get("pageIndex"))
        jobs = [
            self.node_job("校验流程图上传计划", str(AGENT), "validate", "--plan", str(FLOWCHART_PLAN)),
            self.node_job("离线匹配流程图目标", str(AGENT), "preflight", "--plan", str(FLOWCHART_PLAN)),
            self.node_job(
                f"上传并保存第 {page_index} 页流程图",
                str(AGENT), "run", "--plan", str(FLOWCHART_PLAN), "--apply", "--save",
                "--from-page", page_index, "--to-page", page_index,
            ),
        ]
        self.flow_status.setText(
            "已批准预览；正在复用页面缓存并直达目标页。文件选择将由程序接管；"
            "HiESG 上传可能需要约 1 分钟，成功后才会保存并回读。"
        )
        self.begin_run("流程图上传", jobs)

    def _refresh_sidebar_results(self) -> None:
        current_title = self.current_job.get("title", "") if self.current_job else ""
        if self.current_job and (
            "API生成结构化初稿" in self.current_job.get("title", "")
            or "API优秀案例风格" in self.current_job.get("title", "")
        ) and PLAN.exists():
            operations = load_json(PLAN, {"operations": []}).get("operations", [])
            result = load_json(STYLE_REWRITE_RESULT, {})
            self.api_status.setText(
                f"API 已生成 {len(operations)} 条待审核正文；"
                f"事实不足跳过 {len(result.get('skippedMissingFacts', []))} 条，"
                f"无案例风格跳过 {len(result.get('skippedNoStyle', []))} 条。\n"
                "请打开复核文件逐项检查，确认后再批准。"
            )
        if self.current_job and self.current_job.get("title", "").startswith("只读扫描第 ") and CASE_STYLE_CORPUS.exists():
            corpus = load_json(CASE_STYLE_CORPUS, {"topics": []})
            covered = sum(item.get("status") == "ok" for item in corpus.get("topics", []))
            paragraphs = sum(
                len(case.get("descriptions", []))
                for topic in corpus.get("topics", [])
                for case in topic.get("cases", [])
            )
            self.api_status.setText(
                f"优秀案例风格扫描完成：覆盖 {covered} 页，提取 {paragraphs} 段写作参考。\n"
                "案例仅用于结构和语气；下一步可生成空白项或重写现有正文。"
            )
        if self.current_job and self.current_job.get("title", "") in ("OpenAI API智能对话", "OpenAI API图片生成"):
            self._refresh_api_assistant_result()
        if self.current_job and "网站结构" in self.current_job.get("title", "") and SITE_ANALYSIS.exists():
            result = load_json(SITE_ANALYSIS, {})
            feasibility = result.get("feasibility", {})
            authentication = result.get("authentication", {})
            read_scan = result.get("capabilities", {}).get("readAndScan", "-")
            if isinstance(read_scan, bool):
                read_scan = "可读取" if read_scan else "当前不可读取"
            lines = [
                f"可行性：{feasibility.get('level', '-')}（{feasibility.get('score', '-')}/100）",
                f"页面：{result.get('title', '-')}",
                f"登录状态：{authentication.get('state', '未记录')}",
                f"最终地址：{result.get('finalUrl', '-')}",
                f"读取扫描：{read_scan}",
                f"字段填写：{result.get('capabilities', {}).get('fieldFilling', '-')}",
                f"保存验证：{result.get('capabilities', {}).get('saveAndVerify', '-')}",
                "",
                "优势：",
                *[f"- {item}" for item in result.get("advantages", [])],
                "",
                "限制：",
                *[f"- {item}" for item in result.get("blockers", [])],
                "",
                f"建议：{result.get('recommendation', '-')}",
                "",
                "下一步：",
                *[f"- {item}" for item in result.get("nextSteps", [])],
            ]
            self.site_result.setPlainText("\n".join(lines))
            self.site_status.setText("状态：分析完成，已生成可行性结论")
            self.site_waiting_login = False
            self.site_continue_button.setEnabled(False)
            self.site_public_button.setEnabled(False)
        if current_title == "API按网站内容生成流程图" and API_ARTIFACT_RESULT.exists():
            result = load_json(API_ARTIFACT_RESULT, {})
            flow = result.get("flowchart", {})
            if flow.get("enabled"):
                custom_index = self.flow_template.findText("自定义")
                if custom_index >= 0:
                    self.flow_template.setCurrentIndex(custom_index)
                self.flow_title.setText(str(flow.get("title", "")))
                self.flow_steps.setPlainText("\n".join(str(item) for item in flow.get("steps", [])))
                self._show_flowchart_preview()
                request_context = result.get("request", {})
                source_chars = len(str(request_context.get("sourceContent", "")).strip())
                source_tables = len(request_context.get("sourceTables", []) or [])
                self.flow_status.setText(
                    f"API已读取网站正文 {source_chars} 字、现有表格 {source_tables} 张，生成 {len(flow.get('steps', []))} 步流程。\n"
                    "下方标题和步骤可继续修改；修改后请重新生成预览，确认无误后再上传。"
                )
        elif current_title == "API按披露项生成管理表" and API_ARTIFACT_RESULT.exists():
            self._show_management_table_preview()
        elif self.current_job and "流程图版式画廊" in self.current_job.get("title", "") and FLOWCHART_GALLERY.exists():
            gallery = load_json(FLOWCHART_GALLERY, {})
            self.flow_status.setText(
                f"版式画廊已完成：共 {len(gallery.get('files', []))} 种版式。\n"
                "点击“打开流程图文件夹”，进入 template-gallery 查看大图；"
                "再在“视觉版式”中选择满意的样式并生成正式预览。"
            )
        elif self.current_job and "流程图" in self.current_job.get("title", ""):
            self._show_flowchart_preview()
            if "上传并保存" in self.current_job.get("title", ""):
                manifest = load_json(FLOWCHART_MANIFEST, {})
                self.flow_status.setText(
                    f"流程图已上传、保存并通过回读校验：第 {manifest.get('pageIndex', '-')} 页 → "
                    f"{manifest.get('disclosureItem', '-')}。程序未提交、未发布报告。"
                )
        if self.current_job and "优秀案例参考" in self.current_job.get("title", "") and CASE_REFERENCE.exists():
            reference = load_json(CASE_REFERENCE, {})
            cases = reference.get("cases", [])
            images = sum(len(item.get("images", [])) for item in cases)
            self.case_status.setPlainText(
                f"案例扫描完成：{len(cases)} 个页签，保存 {images} 张参考图片。\n"
                f"目标：第 {reference.get('pageIndex', '-')} 页 → {reference.get('disclosureItem', '-')}\n\n"
                "下一步点击“API分析并生成原创图表”。参考图片不会直接上传。"
            )
        if self.current_job and "API视觉分析案例" in self.current_job.get("title", "") and CASE_RESULT.exists():
            result = load_json(CASE_RESULT, {})
            plan = load_json(CASE_PLAN, {"operations": []})
            kinds = ["流程图" if item.get("type") == "flowchart_upload" else "管理表" for item in plan.get("operations", [])]
            self.case_status.setPlainText(
                f"已生成原创草案：{' + '.join(kinds) or '-'}。\n"
                f"结构分析：{result.get('referenceAnalysis', '-')}\n\n"
                "当前全部待审核、未启用。请打开复核文件，确认后再插入/上传。"
            )
            self._show_flowchart_preview()
        if self.current_job and "案例原创图表" in self.current_job.get("title", "") and "插入并保存" in self.current_job.get("title", ""):
            self.case_status.setPlainText("原创图表已插入/上传、保存并通过回读校验。程序未提交、未发布报告。")
        if current_title.startswith("新建并保存第 ") and current_title.endswith(" 页管理表"):
            self.management_status.setText(
                "管理表已新建、保存并通过回读校验。程序未提交、未发布报告；"
                "可以更换披露项继续生成下一张表。"
            )
        if current_title.startswith("API批量生成") and API_BATCH_RESULT.exists():
            result = load_json(API_BATCH_RESULT, {})
            type_label = "管理表" if result.get("mode") == "table" else "流程图"
            self.batch_status.setPlainText(
                f"API批量{type_label}已生成：{result.get('completed', 0)}/{result.get('total', 0)} 项。\n"
                f"扫描缓存排除已有内容：{len(result.get('skippedExisting', []))} 项。\n"
                "正在执行计划校验、离线匹配和网站逐页写入。"
            )
        if current_title.startswith("批量填报并保存第 "):
            result = load_json(API_BATCH_RESULT, {})
            type_label = "管理表" if result.get("mode") == "table" else "流程图"
            self.batch_status.setPlainText(
                f"批量{type_label}已完成：计划 {result.get('total', 0)} 项。\n"
                "已按页保存并回读；已有内容与断点成功项未重复处理。程序未提交、未发布报告。\n"
                f"复核记录：{API_BATCH_REVIEW}"
            )

    @staticmethod
    def _clear_layout(layout) -> None:
        while layout.count():
            layout.takeAt(0)

    def _apply_responsive_layout(self, width: int) -> None:
        mode = "wide" if width >= 1040 else "medium" if width >= 760 else "compact"
        if mode == self._layout_mode:
            return
        self._layout_mode = mode
        self._clear_layout(self.metrics_layout)
        metric_columns = 4 if mode == "wide" else 2
        for index, card in enumerate(self.metric_cards):
            self.metrics_layout.addWidget(card, index // metric_columns, index % metric_columns)
        for column in range(metric_columns):
            self.metrics_layout.setColumnStretch(column, 1)

        self._clear_layout(self.controls_layout)
        layout = self.controls_layout
        if mode == "wide":
            layout.addWidget(self.doctor_button, 0, 0)
            layout.addWidget(self.scan_button, 0, 1)
            layout.addWidget(self.validate_button, 0, 2)
            layout.addWidget(self.apply_button, 0, 3)
            layout.addWidget(self.current_page_apply_button, 1, 0, 1, 2)
            layout.addWidget(self.continue_button, 1, 2)
            layout.addWidget(self.stop_button, 1, 3)
            for col in range(4):
                layout.setColumnStretch(col, 1)
        elif mode == "medium":
            layout.addWidget(self.doctor_button, 0, 0, 1, 2)
            layout.addWidget(self.scan_button, 0, 2, 1, 2)
            layout.addWidget(self.validate_button, 1, 0, 1, 2)
            layout.addWidget(self.apply_button, 1, 2, 1, 2)
            layout.addWidget(self.current_page_apply_button, 2, 0, 1, 2)
            layout.addWidget(self.continue_button, 2, 2, 1, 2)
            layout.addWidget(self.stop_button, 3, 0, 1, 4)
            for col in range(4):
                layout.setColumnStretch(col, 1)
        else:
            layout.addWidget(self.doctor_button, 0, 0, 1, 2)
            layout.addWidget(self.scan_button, 1, 0, 1, 2)
            layout.addWidget(self.validate_button, 2, 0, 1, 2)
            layout.addWidget(self.apply_button, 3, 0, 1, 2)
            layout.addWidget(self.current_page_apply_button, 4, 0, 1, 2)
            layout.addWidget(self.continue_button, 5, 0, 1, 2)
            layout.addWidget(self.stop_button, 6, 0, 1, 2)
            for col in range(2):
                layout.setColumnStretch(col, 1)

    def resizeEvent(self, event) -> None:  # noqa: N802
        super().resizeEvent(event)
        if hasattr(self, "metrics_layout"):
            sidebar_width = self.sidebar.width() if hasattr(self, "sidebar") and self.sidebar.isVisible() else 0
            self._apply_responsive_layout(max(560, event.size().width() - sidebar_width))
        if hasattr(self, "flow_preview"):
            QTimer.singleShot(0, self._scale_flow_preview)

    def _apply_style(self) -> None:
        self.setStyleSheet(
            """
            QMainWindow, QWidget, QScrollArea { background: #f0f3f8; color: #1a2740; }

            /* ── 主面板与侧边栏分区 ── */
            QWidget#mainPanel { background: #ffffff; }
            QWidget#headerBar {
                background: qlineargradient(x1:0, y1:0, x2:1, y2:0,
                    stop:0 #1565d8, stop:1 #0e4fb0);
            }
            QWidget#sidebarWrap {
                background: #f7f9fc; border-left: 1px solid #dde4ef;
            }

            /* ── 标题与说明 ── */
            QLabel#pageTitle { font-size: 26px; font-weight: 700; color: #ffffff; padding: 2px 0; }
            QLabel#subtitle { color: #b8cce8; font-size: 13px; margin-bottom: 4px; }
            QLabel#sidebarHelp {
                background: #eef2f9; color: #4a5a72; font-size: 12px;
                border: 1px solid #d5ddee; border-radius: 6px; padding: 8px 10px;
            }
            QLabel#sidebarResult { color: #3d5a80; font-size: 12px; padding: 2px 0; }
            QLabel#notice {
                background: #fff8e6; color: #7a5610; font-size: 12px;
                border: 1px solid #f0d699; border-radius: 7px; padding: 10px 12px;
            }
            QLabel#taskLabel { color: #33445f; font-weight: 600; }

            /* ── 指标卡片 ── */
            QFrame#metricCard {
                background: white; border: 1px solid #dde4ef; border-radius: 10px;
                border-left: 4px solid #1565d8;
            }
            QLabel#metricTitle { color: #7a8699; font-size: 11px; }
            QLabel#metricValue { color: #1263d6; font-size: 22px; font-weight: 700; }

            /* ── 主面板分组 ── */
            QGroupBox {
                background: white; border: 1px solid #dde4ef; border-radius: 10px;
                margin-top: 14px; padding: 14px; font-weight: 600; font-size: 13px;
                color: #2a3b58;
            }
            QGroupBox::title {
                subcontrol-origin: margin; left: 14px; padding: 0 6px;
                color: #2a3b58;
            }

            /* ── 侧边栏分组（SectionGroup）── */
            QGroupBox#sectionGroup {
                background: #fafbfd; border: 1px solid #e2e8f1; border-radius: 8px;
                margin-top: 10px; padding: 12px 12px 10px 12px;
                font-weight: 600; font-size: 12px; color: #4a5a72;
            }
            QGroupBox#sectionGroup::title {
                subcontrol-origin: margin; left: 10px; padding: 0 4px;
                color: #4a5a72;
            }

            /* ── 预览区 ── */
            QLabel#flowPreview {
                background: white; border: 1px dashed #a5b4cc; border-radius: 8px;
                color: #7a8699; padding: 6px;
            }

            /* ── 标签页 ── */
            QTabWidget::pane {
                border: 1px solid #dde4ef; border-radius: 8px;
                background: #f7f9fc; top: -1px;
            }
            QTabBar::tab {
                background: #e8ecf4; color: #5d6b85;
                border: 1px solid #dde4ef; border-bottom: none;
                border-top-left-radius: 7px; border-top-right-radius: 7px;
                padding: 7px 14px; margin-right: 2px; font-weight: 600; font-size: 12px;
            }
            QTabBar::tab:selected {
                background: #f7f9fc; color: #1263d6;
                border-color: #dde4ef; border-bottom: 2px solid #1263d6;
            }
            QTabBar::tab:hover:!selected { background: #dde6f3; color: #33445f; }

            /* ── 按钮 ── */
            QPushButton {
                background: #edf2fa; border: 1px solid #c8d4e6; border-radius: 7px;
                padding: 8px 14px; font-weight: 600; font-size: 12px; color: #2a3b58;
            }
            QPushButton:hover { background: #e0e9f7; border-color: #a5b8d6; }
            QPushButton:pressed { background: #d4def0; }
            QPushButton:disabled { color: #a0aab8; background: #eef0f4; border-color: #dde2ea; }
            QPushButton#primaryButton {
                background: #1565d8; color: white; border-color: #1565d8;
            }
            QPushButton#primaryButton:hover { background: #0f54c0; }
            QPushButton#primaryButton:pressed { background: #0a4aab; }
            QPushButton#continueButton {
                background: #e7f7ee; color: #13733c; border-color: #9ed7b4;
            }
            QPushButton#continueButton:hover { background: #d9f1e3; }
            QPushButton#dangerButton {
                background: #fef0f0; color: #b42318; border-color: #f1b1ad;
            }
            QPushButton#dangerButton:hover { background: #fde0e0; }

            /* ── 输入控件 ── */
            QSpinBox {
                background: white; border: 1px solid #c8d4e6; border-radius: 6px;
                padding: 6px 8px; font-size: 13px;
            }
            QSpinBox:focus { border-color: #1263d6; }
            QLineEdit {
                background: white; border: 1px solid #c8d4e6; border-radius: 6px;
                padding: 7px 8px; font-size: 12px;
            }
            QLineEdit:focus { border-color: #1263d6; }
            QComboBox {
                background: white; border: 1px solid #c8d4e6; border-radius: 6px;
                padding: 6px 8px; font-size: 12px; min-height: 20px;
            }
            QComboBox:focus { border-color: #1263d6; }
            QComboBox::drop-down { border: none; width: 22px; }
            QComboBox QAbstractItemView {
                background: white; border: 1px solid #c8d4e6; border-radius: 4px;
                selection-background-color: #e0e9f7; selection-color: #1263d6;
                padding: 4px;
            }
            QCheckBox { color: #33445f; font-size: 12px; spacing: 6px; }
            QCheckBox::indicator {
                width: 16px; height: 16px; border: 1px solid #c8d4e6;
                border-radius: 4px; background: white;
            }
            QCheckBox::indicator:checked {
                background: #1565d8; border-color: #1565d8;
            }

            /* ── 文本编辑器 ── */
            QPlainTextEdit {
                background: #101621; color: #d7e0ed; border: 1px solid #2a3548;
                border-radius: 7px; padding: 8px; font-size: 12px;
            }
            QPlainTextEdit[readOnly="true"] {
                background: #f5f7fb; color: #33445f; border: 1px solid #dde4ef;
            }

            /* ── 表格 ── */
            QTableWidget {
                background: white; alternate-background-color: #f4f8f7;
                border: 1px solid #dde4ef; gridline-color: #e0e6f0;
                border-radius: 6px;
            }
            QHeaderView::section {
                background: #e6f0ee; color: #174a47; border: 1px solid #cfdfdc;
                padding: 6px; font-weight: 600; font-size: 12px;
            }

            /* ── 进度条 ── */
            QProgressBar {
                background: white; border: 1px solid #c8d4e6; border-radius: 6px;
                text-align: center; min-height: 22px; font-size: 12px; font-weight: 600;
            }
            QProgressBar::chunk { background: #2f7ae5; border-radius: 5px; }

            /* ── 滚动条 ── */
            QScrollBar:vertical {
                background: #e8ecf4; width: 10px; border: none; border-radius: 5px;
            }
            QScrollBar::handle:vertical {
                background: #b8c5d9; border-radius: 5px; min-height: 30px;
            }
            QScrollBar::handle:vertical:hover { background: #9aabc5; }
            QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical { height: 0; }
            QScrollBar:horizontal {
                background: #e8ecf4; height: 10px; border: none; border-radius: 5px;
            }
            QScrollBar::handle:horizontal {
                background: #b8c5d9; border-radius: 5px; min-width: 30px;
            }
            QScrollBar::handle:horizontal:hover { background: #9aabc5; }
            QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal { width: 0; }

            /* ── 状态栏 ── */
            QStatusBar { background: #e8ecf4; color: #4a5a72; font-size: 12px; }
            """
        )

    def refresh_metrics(self) -> None:
        scan = load_json(PAGES, {"pages": []})
        pages = scan.get("pages", [])
        cards = [card for page in pages for card in page.get("cards", [])]
        plan = load_json(PLAN, {"operations": []})
        checkpoint = load_json(CHECKPOINT, {"completed": {}})
        self.pages_card.set_value(str(len(pages)) if pages else "未扫描")
        self.items_card.set_value(str(len(cards)) if cards else "-")
        self.plan_card.set_value(str(len(plan.get("operations", []))) if PLAN.exists() else "未生成")
        self.checkpoint_card.set_value(str(len(checkpoint.get("completed", {}))))
        if "Responses API" in str(plan.get("description", "")):
            self.regenerate.setChecked(False)
        if pages:
            last_page = max(int(page.get("pageIndex", 1)) for page in pages)
            self.to_page.setMaximum(max(1, last_page))
            self.from_page.setMaximum(max(1, last_page))
            if self.to_page.value() > last_page:
                self.to_page.setValue(last_page)
            if hasattr(self, "batch_from_page"):
                self.batch_from_page.setMaximum(max(1, last_page))
                self.batch_to_page.setMaximum(max(1, last_page))
                if self.batch_to_page.value() > last_page:
                    self.batch_to_page.setValue(last_page)
        if hasattr(self, "flow_page"):
            self._refresh_flow_pages()
        if hasattr(self, "management_page"):
            self._refresh_management_pages()
        if hasattr(self, "case_page"):
            self._refresh_case_pages()

    def open_path(self, path: Path) -> None:
        path.mkdir(parents=True, exist_ok=True)
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(path)))

    def open_file(self, path: Path) -> None:
        if not path.exists():
            QMessageBox.information(self, "文件尚未生成", "请先使用 API 生成初稿。")
            return
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(path)))

    def append_log(self, text: str) -> None:
        if not text:
            return
        normalized = text.replace("\r\n", "\n").replace("\r", "\n")
        self.log_view.moveCursor(QTextCursor.End)
        self.log_view.insertPlainText(normalized)
        self.log_view.moveCursor(QTextCursor.End)
        if self.log_handle:
            self.log_handle.write(normalized)
            self.log_handle.flush()

    def begin_run(self, name: str, jobs: list[dict]) -> None:
        if self.process and self.process.state() != QProcess.NotRunning:
            QMessageBox.warning(self, "任务正在运行", "请先等待当前任务结束，或点击“停止当前任务”。")
            return
        if not self.node:
            QMessageBox.critical(self, "缺少Node.js", "未找到Node.js运行环境。请先运行 install-gui.ps1。")
            return
        if not jobs:
            QMessageBox.information(self, "无需执行", "当前选择范围内没有可执行任务。")
            return
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        self.current_log_path = LOG_DIR / f"{timestamp}-{name}.log"
        self.log_handle = self.current_log_path.open("a", encoding="utf-8")
        self.queue = list(jobs)
        self.total_jobs = len(jobs)
        self.done_jobs = 0
        self.progress.setRange(0, self.total_jobs)
        self.progress.setValue(0)
        self.log_view.clear()
        self.append_log(f"[{datetime.now().isoformat(timespec='seconds')}] {name}\n")
        self.append_log(f"日志文件：{self.current_log_path}\n\n")
        self.set_running(True)
        self._start_next_job()

    def _start_next_job(self) -> None:
        if not self.queue:
            self.append_log("\n全部任务完成。请刷新HiESG核对完成数。程序未提交或发布报告。\n")
            self.task_label.setText("当前任务：全部完成")
            self.statusBar().showMessage("执行完成")
            self.set_running(False)
            self.refresh_metrics()
            self._close_log()
            return

        self.current_job = self.queue.pop(0)
        title = self.current_job["title"]
        program = str(self.current_job.get("program", self.node))
        arguments = [str(item) for item in self.current_job.get("args", [])]
        self.task_label.setText(f"当前任务：{title}")
        self.statusBar().showMessage(title)
        self.append_log(f"\n=== {title} ===\n")

        self.process = QProcess(self)
        self.process.setWorkingDirectory(str(ROOT))
        self.process.setProcessChannelMode(QProcess.MergedChannels)
        environment = QProcessEnvironment.systemEnvironment()
        environment.insert("PYTHONIOENCODING", "utf-8")
        environment.insert("NODE_NO_WARNINGS", "1")
        network_mode = str(self.current_job.get("env", {}).get("HIESG_NETWORK_MODE", ""))
        if network_mode:
            network_message = configure_api_network_environment(environment, network_mode)
            self.append_log(f"[网络] {network_message}\n")
        for key, value in self.current_job.get("env", {}).items():
            environment.insert(str(key), str(value))
        self.process.setProcessEnvironment(environment)
        self.process.readyReadStandardOutput.connect(self._read_output)
        self.process.finished.connect(self._process_finished)
        self.process.errorOccurred.connect(self._process_error)
        self.process.start(program, arguments)

    def _handle_site_output_line(self, line: str) -> None:
        line = line.strip()
        if not line:
            return
        visible_prefixes = ("[PHASE", "[REDIRECT]", "[WAIT_LOGIN]", "[ACTION]", "[WARNING]", "[RESULT]")
        if line.startswith(visible_prefixes):
            display = line
            for prefix in ("[REDIRECT] ", "[WAIT_LOGIN] ", "[ACTION] ", "[WARNING] ", "[RESULT] "):
                display = display.replace(prefix, "", 1) if display.startswith(prefix) else display
            self.site_result.appendPlainText(display)
            cursor = self.site_result.textCursor()
            cursor.movePosition(QTextCursor.End)
            self.site_result.setTextCursor(cursor)
        if line.startswith("[PHASE"):
            phase = line.split("]", 1)[0].removeprefix("[PHASE ")
            message = line.split("]", 1)[1].strip() if "]" in line else line
            self.site_status.setText(f"状态：阶段 {phase}，{message}")
        elif line.startswith("[WAIT_LOGIN]"):
            self.site_waiting_login = True
            self.site_status.setText("状态：等待你在浏览器完成登录；此时扫描已暂停，不会从头重来")
            self.site_continue_button.setEnabled(True)
            self.site_public_button.setEnabled(True)
        elif line.startswith("[RESULT]"):
            self.site_status.setText("状态：正在整理分析结果")

    def _handle_api_output_line(self, line: str) -> None:
        line = line.strip()
        if not line:
            return
        lowered = line.lower()
        if line.startswith("[API_CHAT]"):
            self.api_chat_status.setText("状态：网络和认证请求已发出，正在生成对话回复……")
        elif line.startswith("[API_IMAGE]"):
            detail = line.removeprefix("[API_IMAGE]").strip()
            self.api_chat_status.setText(f"状态：{detail or '正在调用图片接口并保存 PNG……'}")
        elif line.startswith("[API_MODELS]"):
            try:
                models = json.loads(line.removeprefix("[API_MODELS]").strip())
                models = [str(item).strip() for item in models if str(item).strip()]
            except Exception:
                models = []
            if models:
                image_models = [
                    item for item in models
                    if any(token in item.lower() for token in ("gpt-image", "dall-e", "flux"))
                ]
                text_models = [item for item in models if item not in image_models]
                current = self.api_model_input.currentText().strip()
                preferred = current if current in text_models else (
                    "gpt-5.5" if "gpt-5.5" in text_models else next(
                        (item for item in text_models if item.startswith("gpt-5.5")),
                        text_models[0] if text_models else current,
                    )
                )
                if text_models:
                    self.api_model_input.blockSignals(True)
                    self.api_model_input.clear()
                    self.api_model_input.addItems(text_models)
                    self.api_model_input.setCurrentText(preferred)
                    self.api_model_input.blockSignals(False)
                if image_models:
                    current_image = self.api_image_model_input.currentText().strip()
                    preferred_image = current_image if current_image in image_models else image_models[0]
                    self.api_image_model_input.blockSignals(True)
                    self.api_image_model_input.clear()
                    self.api_image_model_input.addItems(image_models)
                    self.api_image_model_input.setCurrentText(preferred_image)
                    self.api_image_model_input.blockSignals(False)
                self.save_api_settings()
                if text_models and image_models:
                    summary = f"对话 {len(text_models)} 个、图片 {len(image_models)} 个"
                elif image_models:
                    summary = f"只有图片模型 {', '.join(image_models)}；当前密钥不能进行普通对话"
                else:
                    summary = f"只有对话模型 {len(text_models)} 个；未发现独立图片模型"
                self.api_chat_status.setText(f"状态：已读取服务商模型列表：{summary}。")
        elif line.startswith("[API_CAPABILITY]"):
            try:
                capabilities = json.loads(line.removeprefix("[API_CAPABILITY]").strip())
                text_models = [str(item) for item in capabilities.get("textModels", [])]
                image_models = [str(item) for item in capabilities.get("imageModels", [])]
            except Exception:
                text_models, image_models = [], []
            if image_models and not text_models:
                self.api_chat_status.setText(
                    f"状态：这把密钥当前只开放图片模型（{', '.join(image_models)}）；"
                    "可以生图，但不能用 gpt-5.5 对话。"
                )
        elif line.startswith("[API_MODEL_SWITCH]"):
            selected = line.removeprefix("[API_MODEL_SWITCH]").strip()
            if selected:
                if any(token in selected.lower() for token in ("gpt-image", "dall-e", "flux")):
                    self.api_image_model_input.setCurrentText(selected)
                else:
                    self.api_model_input.setCurrentText(selected)
                self.save_api_settings()
                self.api_chat_status.setText(f"状态：原模型不可用，已按能力分类切换并保存：{selected}。")
        elif line.startswith("[API_DIAG_RESULT]"):
            self.api_chat_status.setText(f"状态：{line.removeprefix('[API_DIAG_RESULT]').strip()}")
        elif line.startswith("[API_DIAG]"):
            self.api_chat_status.setText(f"状态：{line.removeprefix('[API_DIAG]').strip()}")
        elif line.startswith("[STYLE_RESULT]"):
            self.api_status.setText(f"优秀案例风格正文已生成：{line.removeprefix('[STYLE_RESULT]').strip()} 请打开复核文件检查。")
        elif line.startswith("[MERGE_API_CHUNKS]"):
            self.api_status.setText(f"已生成正文片段合并进填报计划：{line.removeprefix('[MERGE_API_CHUNKS]').strip()}")
        elif "http 429" in lowered and ("no credits" in lowered or "credit" in lowered):
            self.api_last_error = "API 已连通且凭据已被服务器识别，但项目没有可用额度。请充值或为该项目配置预算后重试。"
            self.api_chat_status.setText(f"状态：{self.api_last_error}")
        elif "http 401" in lowered or "incorrect api key" in lowered:
            self.api_last_error = "API Key 无效、已撤销或保存内容不完整。请创建新 Key 并重新安全保存。"
            self.api_chat_status.setText(f"状态：{self.api_last_error}")
        elif "http 403" in lowered and ("verif" in lowered or "organization" in lowered):
            self.api_last_error = "当前组织可能尚未完成图片模型所需验证，或 Key 缺少接口权限。"
            self.api_chat_status.setText(f"状态：{self.api_last_error}")
        elif "http 404" in lowered and "model" in lowered and "not supported" in lowered:
            is_image_job = bool(
                self.current_job and self.current_job.get("title", "") == "OpenAI API图片生成"
            )
            selected = (
                self.api_image_model_input.currentText().strip()
                if is_image_job else self.api_model_input.currentText().strip()
            )
            self.api_last_error = (
                f"服务商没有为当前密钥开放{'图片' if is_image_job else '对话'}模型 {selected}。"
                "请点击“测试API连接”刷新服务商真实模型列表；软件不会再猜测并自动改成另一个不存在的模型。"
            )
            self.api_chat_status.setText(f"状态：{self.api_last_error}")
        elif "fetch failed" in lowered or "connect timeout" in lowered or "网络连接连续 3 次失败" in line:
            self.api_last_error = (
                "网络连接连续重试仍失败。请检查本机代理是否运行、HTTPS_PROXY 配置以及日志中的底层错误码；"
                "诊断器会跳过非关键的模型列表错误，继续验证 Responses 端点。"
            )
            self.api_chat_status.setText(f"状态：{self.api_last_error}")
        elif line.startswith("错误："):
            self.api_last_error = line[:500]
            self.api_chat_status.setText(f"状态：{self.api_last_error}")

    def _read_output(self) -> None:
        if not self.process:
            return
        data = bytes(self.process.readAllStandardOutput())
        decoded = data.decode("utf-8", errors="replace")
        self.append_log(decoded)
        if self.current_job and "网站结构" in self.current_job.get("title", ""):
            self.site_output_buffer += decoded
            while "\n" in self.site_output_buffer:
                line, self.site_output_buffer = self.site_output_buffer.split("\n", 1)
                self._handle_site_output_line(line)
        if self.current_job and self.current_job.get("title", "") in (
            "OpenAI API智能对话",
            "OpenAI API图片生成",
            "API端点与文本能力测试",
            "API按网站内容生成流程图",
            "API按披露项生成管理表",
            "API批量生成管理表计划",
            "API批量生成流程图计划",
            "API优秀案例风格重写正文",
            "API优秀案例风格生成空白正文",
            "API优秀案例风格一键重写补齐正文",
            "合并已生成API正文片段",
        ):
            self.api_output_buffer += decoded
            while "\n" in self.api_output_buffer:
                line, self.api_output_buffer = self.api_output_buffer.split("\n", 1)
                self._handle_api_output_line(line)

    def _process_finished(self, exit_code: int, exit_status: QProcess.ExitStatus) -> None:
        self._read_output()
        title = self.current_job["title"] if self.current_job else "任务"
        if exit_code != 0 or exit_status != QProcess.NormalExit:
            self.append_log(f"\n[失败] {title}，退出码：{exit_code}\n")
            self.task_label.setText(f"当前任务：失败 - {title}")
            self.statusBar().showMessage("执行失败，请查看日志")
            if "网站结构" in title:
                self.site_status.setText("状态：分析失败")
                log_path = str(self.current_log_path) if self.current_log_path else "实时日志"
                self.site_result.appendPlainText(f"\n分析失败。请检查网址、网络或登录状态。\n日志：{log_path}")
            if title in ("OpenAI API智能对话", "OpenAI API图片生成", "API端点与文本能力测试"):
                log_path = str(self.current_log_path) if self.current_log_path else "实时日志"
                if self.api_last_error:
                    self.api_chat_status.setText(f"状态：{self.api_last_error}\n日志：{log_path}")
                else:
                    self.api_chat_status.setText(f"状态：API 请求失败；请查看日志：{log_path}")
            if title == "API按网站内容生成流程图":
                detail = self.api_last_error or f"请查看日志：{self.current_log_path or '实时日志'}"
                self.flow_status.setText(f"API简洁流程生成失败：{detail}")
            if title == "API按披露项生成管理表":
                detail = self.api_last_error or f"请查看日志：{self.current_log_path or '实时日志'}"
                self.management_status.setText(f"API管理表生成失败：{detail}")
            if title.startswith("API优秀案例风格"):
                detail = self.api_last_error or f"请查看日志：{self.current_log_path or '实时日志'}"
                self.api_status.setText(f"优秀案例风格正文生成失败：{detail}")
            if title == "合并已生成API正文片段":
                detail = self.api_last_error or f"请查看日志：{self.current_log_path or '实时日志'}"
                self.api_status.setText(f"已生成正文合并失败：{detail}")
            if title.startswith("API批量生成"):
                detail = self.api_last_error or f"请查看日志：{self.current_log_path or '实时日志'}"
                self.batch_status.setPlainText(f"批量API生成失败：{detail}\n已成功生成的单项缓存会保留，下次可从断点继续。")
            elif "批量" in title:
                self.batch_status.setPlainText(
                    f"批量任务在“{title}”阶段停止。已保存的网页内容不会回退，也不会重复处理；\n"
                    f"请查看日志：{self.current_log_path or '实时日志'}"
                )
            self.queue.clear()
            self.set_running(False)
            self.refresh_metrics()
            self._close_log()
            return
        self.done_jobs += 1
        self.progress.setValue(self.done_jobs)
        self.append_log(f"[完成] {title}\n")
        self._refresh_sidebar_results()
        self.refresh_metrics()
        QTimer.singleShot(150, self._start_next_job)

    def _process_error(self, error: QProcess.ProcessError) -> None:
        self.append_log(f"\n[进程错误] {error}\n")

    def _close_log(self) -> None:
        if self.log_handle:
            self.log_handle.close()
            self.log_handle = None

    def set_running(self, running: bool) -> None:
        for button in (
            self.doctor_button,
            self.scan_button,
            self.validate_button,
            self.apply_button,
            self.current_page_apply_button,
            self.api_generate_button,
            self.save_company_facts_button,
            self.style_scan_button,
            self.style_rewrite_button,
            self.style_all_text_button,
            self.merge_api_chunks_button,
            self.apply_api_chunks_button,
            self.open_api_chunk_review_button,
            self.api_scan_button,
            self.test_api_button,
            self.api_chat_button,
            self.api_image_button,
            self.api_new_chat_button,
            self.api_use_image_button,
            self.site_analyze_button,
            self.approve_api_button,
            self.flow_api_button,
            self.flow_generate_button,
            self.flow_gallery_button,
            self.flow_upload_button,
            self.management_generate_button,
            self.management_apply_button,
            self.management_add_row_button,
            self.management_remove_row_button,
            self.batch_table_button,
            self.batch_flow_button,
            self.case_scan_button,
            self.case_generate_button,
            self.case_apply_button,
        ):
            button.setDisabled(running)
        self.from_page.setDisabled(running)
        self.to_page.setDisabled(running)
        self.regenerate.setDisabled(running)
        self.management_page.setDisabled(running)
        self.management_item.setDisabled(running)
        self.company_facts_editor.setDisabled(running)
        self.batch_from_page.setDisabled(running)
        self.batch_to_page.setDisabled(running)
        self.batch_visual_style.setDisabled(running)
        self.batch_color_theme.setDisabled(running)
        self.batch_requirement.setDisabled(running)
        self.continue_button.setEnabled(running)
        self.stop_button.setEnabled(running)
        self.site_continue_button.setEnabled(running and self.site_waiting_login)
        self.site_public_button.setEnabled(running and self.site_waiting_login)
        self.site_stop_button.setEnabled(running)
        if not running:
            self.site_waiting_login = False
            self.api_use_image_button.setEnabled(bool(self.api_last_image_path and self.api_last_image_path.is_file()))

    def node_job(self, title: str, *args: str) -> dict:
        return {"title": title, "program": str(self.node), "args": list(args)}

    def run_doctor(self) -> None:
        self.begin_run("环境自检", [self.node_job("检查运行环境", str(AGENT), "doctor")])

    def scan_and_generate(self) -> None:
        jobs = [
            self.node_job("扫描HiESG全部页面", str(AGENT), "inspect"),
            self.node_job("根据扫描结果生成审慎初稿", str(GENERATOR)),
            self.node_job("校验初稿计划", str(AGENT), "validate", "--plan", str(PLAN)),
            self.node_job("离线唯一匹配预演", str(AGENT), "preflight", "--plan", str(PLAN)),
        ]
        self.begin_run("扫描并生成初稿", jobs)

    def validate_and_preflight(self) -> None:
        if not PLAN.exists():
            QMessageBox.warning(self, "尚无执行计划", "请先点击“扫描并生成初稿”。")
            return
        jobs = [
            self.node_job("校验初稿计划", str(AGENT), "validate", "--plan", str(PLAN)),
            self.node_job("离线唯一匹配预演", str(AGENT), "preflight", "--plan", str(PLAN)),
        ]
        self.begin_run("校验与离线预演", jobs)

    def one_click_apply(self, single_page: bool = False) -> None:
        start = self.from_page.value()
        end = start if single_page else self.to_page.value()
        if start > end:
            QMessageBox.warning(self, "页码范围错误", "起始页不能大于结束页。")
            return
        if not PAGES.exists():
            QMessageBox.warning(self, "尚未扫描", "请先点击“扫描并生成初稿”。")
            return
        try:
            plan_data = json.loads(PLAN.read_text(encoding="utf-8-sig"))
            enabled_pages = {
                int(item.get("pageIndex", 0))
                for item in (plan_data.get("operations") or [])
                if item.get("enabled")
            }
            if not any(start <= page <= end for page in enabled_pages):
                QMessageBox.warning(
                    self,
                    "指定范围没有待执行项",
                    f"当前计划在第 {start}–{end} 页没有启用操作。\n"
                    "请把页码改为计划中的启用页，或勾选“填报前重新生成初稿”后重试。",
                )
                return
        except Exception:
            # The subsequent validate stage will show a detailed plan error.
            pass

        reply = QMessageBox.question(
            self,
            "确认当前页自动填报" if single_page else "确认自动填报",
            f"将处理指定的第 {start} 页：\n\n" if single_page else f"将处理第 {start}–{end} 页：\n\n"
            "• 已有正文不覆盖\n"
            "• 每页填写后点击保存并回读校验\n"
            "• 不提交、不发布报告\n\n"
            "是否开始？",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return

        jobs: list[dict] = []
        if self.regenerate.isChecked() or not PLAN.exists():
            generator_args = [str(GENERATOR)]
            if single_page:
                # 生成器也必须收到当前页范围；否则它会重建全量计划，
                # 而页面级执行随后可能在选定页找不到 enabled 操作。
                generator_args.extend(["--from-page", str(start), "--to-page", str(end)])
            jobs.append(self.node_job("重新生成当前页审慎初稿" if single_page else "重新生成审慎初稿", *generator_args))
        jobs.extend(
            [
                self.node_job("校验初稿计划", str(AGENT), "validate", "--plan", str(PLAN)),
                self.node_job("离线唯一匹配预演", str(AGENT), "preflight", "--plan", str(PLAN)),
            ]
        )

        jobs.append(
            self.node_job(
                f"单会话连续填报第 {start}–{end} 页",
                str(AGENT),
                "run",
                "--plan",
                str(PLAN),
                "--apply",
                "--save",
                "--delay",
                "450",
                "--from-page",
                str(start),
                "--to-page",
                str(end),
            )
        )
        self.begin_run("一键自动填报", jobs)

    def apply_current_page(self) -> None:
        """Fill only the page selected as the start/current page."""
        self.to_page.setValue(self.from_page.value())
        self.one_click_apply(single_page=True)

    def _send_site_decision(self, decision: str, label: str) -> None:
        if not self.process or self.process.state() == QProcess.NotRunning:
            QMessageBox.information(self, "没有等待中的任务", "当前没有运行中的网站分析任务。")
            return
        self.process.write(f"{decision}\n".encode("utf-8"))
        self.process.waitForBytesWritten(1000)
        self.site_waiting_login = False
        self.site_continue_button.setEnabled(False)
        self.site_public_button.setEnabled(False)
        self.site_status.setText(f"状态：已选择“{label}”，正在读取当前页面")
        self.site_result.appendPlainText(f"\n已选择：{label}。扫描将从当前页面继续，不会从头打开。")
        self.append_log(f"\n[界面操作] 已发送“{label}”。\n")

    def site_continue_after_login(self) -> None:
        self._send_site_decision("continue", "已登录，继续分析")

    def site_analyze_current_page(self) -> None:
        self._send_site_decision("public", "分析当前页")

    def continue_after_login(self) -> None:
        if not self.process or self.process.state() == QProcess.NotRunning:
            QMessageBox.information(self, "没有等待中的任务", "当前没有运行中的浏览器任务。")
            return
        self.process.write(b"continue\n")
        self.process.waitForBytesWritten(1000)
        self.append_log("\n[界面操作] 已发送“登录完成，继续”。\n")
        if self.current_job and "网站结构" in self.current_job.get("title", ""):
            self.site_waiting_login = False
            self.site_continue_button.setEnabled(False)
            self.site_public_button.setEnabled(False)
            self.site_status.setText("状态：已确认登录，正在读取当前页面")

    def stop_task(self) -> None:
        if not self.process or self.process.state() == QProcess.NotRunning:
            return
        reply = QMessageBox.question(
            self,
            "停止任务",
            "确定停止当前任务吗？已通过网站保存的页面不会回退。",
            QMessageBox.Yes | QMessageBox.No,
            QMessageBox.No,
        )
        if reply != QMessageBox.Yes:
            return
        pid = int(self.process.processId())
        self.queue.clear()
        if os.name == "nt" and pid:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                check=False,
            )
        else:
            self.process.kill()
        self.append_log("\n[用户操作] 当前任务已停止。\n")
        self.task_label.setText("当前任务：已停止")
        self.statusBar().showMessage("任务已停止")
        if self.current_job and "网站结构" in self.current_job.get("title", ""):
            self.site_status.setText("状态：已停止；可以修改网址后重新分析")
            self.site_result.appendPlainText("\n任务已停止。此前未执行填写、保存或提交。")
        self.set_running(False)
        self._close_log()

    def closeEvent(self, event) -> None:  # noqa: N802
        if self.process and self.process.state() != QProcess.NotRunning:
            reply = QMessageBox.question(
                self,
                "退出软件",
                "自动化任务正在运行。退出会停止当前任务，确定退出吗？",
                QMessageBox.Yes | QMessageBox.No,
                QMessageBox.No,
            )
            if reply != QMessageBox.Yes:
                event.ignore()
                return
            pid = int(self.process.processId())
            if os.name == "nt" and pid:
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    check=False,
                )
        self._close_log()
        event.accept()


def main() -> int:
    self_test = "--self-test" in sys.argv
    if self_test:
        os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    if sys.platform == "win32":
        os.environ.setdefault("QT_AUTO_SCREEN_SCALE_FACTOR", "1")
    QApplication.setAttribute(Qt.AA_EnableHighDpiScaling, True)
    QApplication.setAttribute(Qt.AA_UseHighDpiPixmaps, True)
    app = QApplication(sys.argv)
    app.setApplicationName(APP_TITLE)
    app.setStyle("Fusion")
    window = HiESGWindow()
    if self_test:
        if API_ARTIFACT_RESULT.exists():
            window._show_management_table_preview()
        management_selection_preserved = None
        page_nine_index = window.management_page.findData(9)
        if page_nine_index >= 0:
            window.management_page.setCurrentIndex(page_nine_index)
            if window.management_item.count() > 1:
                window.management_item.setCurrentIndex(1)
                selected_before_refresh = normalize_ui_text(window.management_item.currentData())
                window.refresh_metrics()
                management_selection_preserved = selected_before_refresh == normalize_ui_text(window.management_item.currentData())
        result = {
            "status": "ok",
            "root": str(ROOT),
            "node": str(window.node) if window.node else None,
            "agentExists": AGENT.exists(),
            "planExists": PLAN.exists(),
            "pagesExists": PAGES.exists(),
            "apiGeneratorExists": API_GENERATOR.exists(),
            "apiChunkMergerExists": API_CHUNK_MERGER.exists(),
            "caseStyleScannerExists": CASE_STYLE_SCANNER.exists(),
            "companyFactsFileExists": COMPANY_FACTS.exists(),
            "apiAssistantExists": API_ASSISTANT.exists(),
            "apiDiagnosticExists": API_DIAGNOSTIC.exists(),
            "apiArtifactGeneratorExists": API_ARTIFACT_GENERATOR.exists(),
            "apiBatchGeneratorExists": API_BATCH_GENERATOR.exists(),
            "apiChatControlsReady": bool(window.api_chat_button and window.api_image_button),
            "styleRewriteControlsReady": bool(window.save_company_facts_button and window.style_scan_button and window.style_rewrite_button and window.style_all_text_button),
            "apiArtifactControlsReady": bool(window.flow_api_button and window.management_generate_button and window.management_apply_button),
            "currentPageApplyReady": bool(window.current_page_apply_button and callable(window.apply_current_page)),
            "apiBatchControlsReady": bool(window.batch_table_button and window.batch_flow_button and window.batch_review_button),
            "apiChunkMergeControlsReady": bool(window.merge_api_chunks_button and window.apply_api_chunks_button and window.open_api_chunk_review_button),
            "batchTargetSummary": window._batch_target_summary("flowchart", 3, 3)[:2],
            "managementPreviewRows": window.management_preview.rowCount(),
            "managementPreviewColumns": window.management_preview.columnCount(),
            "managementSelectionPreserved": management_selection_preserved,
            "whitespaceTargetComparisonReady": normalize_ui_text("披露项\n央") == normalize_ui_text("披露项 央"),
            "apiProvider": window._api_provider_code(),
            "apiBaseUrl": window._normalized_api_base_url(),
            "apiModel": window.api_model_input.currentText(),
            "apiImageModel": window.api_image_model_input.currentText(),
            "apiReasoningEffort": window.api_reasoning_input.currentData(),
            "apiNetworkMode": window.api_network_mode.currentData(),
            "apiResponseStorageDisabled": window.api_disable_storage.isChecked(),
            "externalEnvironmentKeyBlocked": not bool(window._environment_api_key()) if window._api_provider_code() == "custom" else None,
            "siteAnalyzerExists": SITE_ANALYZER.exists(),
            "flowchartGeneratorExists": FLOWCHART_GENERATOR.exists(),
            "flowchartManifestExists": FLOWCHART_MANIFEST.exists(),
            "flowchartPreviewReady": bool(window.flow_preview.pixmap()),
            "caseScannerExists": CASE_SCANNER.exists(),
            "caseGeneratorExists": CASE_GENERATOR.exists(),
            "sidebarTabs": window.sidebar.count(),
            "credentialBackend": "win32cred" if os.name == "nt" else "environment-only",
        }
        print(json.dumps(result, ensure_ascii=False))
        window.close()
        return 0
    window.showMaximized()
    return app.exec_()


if __name__ == "__main__":
    raise SystemExit(main())
