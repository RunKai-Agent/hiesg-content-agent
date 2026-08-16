import os
import sys
from pathlib import Path

os.environ["QT_QPA_PLATFORM"] = "offscreen"

from PyQt5.QtCore import QEventLoop, QTimer
from PyQt5.QtWidgets import QApplication

import hiesg_demo

assert not __import__("shutil").which("node"), "test requires no node in PATH"

app = QApplication([])
node = hiesg_demo.DemoWindow._locate_node()
print("node:", node)
dlg = hiesg_demo.ApiLiveDialog(None, node)

dlg.page_box.setCurrentIndex(18)
dlg.item_box.setCurrentIndex(4)
print("page:", dlg.page_box.currentText())
print("item:", dlg.item_box.currentText())
print("mode:", dlg.mode_box.currentText())
print("auto_write:", dlg.auto_write.isChecked())

dlg.start_generate()

loop = QEventLoop()
elapsed = {"ms": 0}


def tick():
    elapsed["ms"] += 500
    busy = (dlg.process is not None and dlg.process.state() != 0) or (
        getattr(dlg, "write_process", None) is not None and dlg.write_process.state() != 0
    )
    if not busy or elapsed["ms"] > 360_000:
        loop.quit()


timer = QTimer()
timer.setInterval(500)
timer.timeout.connect(tick)
timer.start()
loop.exec_()

print("--- progress log ---")
print(dlg.progress_view.toPlainText())
print("--- stage:", getattr(dlg, "stage_index", "n/a"), "of", len(getattr(dlg, "write_stages", [])))
app.quit()
