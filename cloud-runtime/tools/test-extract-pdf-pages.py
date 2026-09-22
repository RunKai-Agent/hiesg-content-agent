"""Focused tests for the non-MinerU page-level PDF adapter."""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("extract-pdf-pages.py")
SPEC = importlib.util.spec_from_file_location("extract_pdf_pages", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
if SPEC.loader is not None:
    SPEC.loader.exec_module(MODULE)


class PdfPageAdapterTests(unittest.TestCase):
    def _fixture_pdf(self) -> Path:
        """Create a two-page PDF with only the standard library."""

        objects = {
            1: b"<< /Type /Catalog /Pages 2 0 R >>",
            2: b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
            3: (
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                b"/Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>"
            ),
            4: (
                b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                b"/Resources << /XObject << /Im1 8 0 R >> >> /Contents 7 0 R >>"
            ),
            5: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            6: b"STREAM\nBT /F1 12 Tf 72 720 Td (Page one readable text.) Tj ET\nENDSTREAM",
            7: b"STREAM\n\nENDSTREAM",
            8: b"IMAGE\n\xff\xff\xff",
        }
        # Expand stream/image objects into valid PDF stream dictionaries.
        objects[6] = b"<< /Length 49 >>\nstream\nBT /F1 12 Tf 72 720 Td (Page one readable text.) Tj ET\nendstream"
        objects[7] = b"<< /Length 0 >>\nstream\n\nendstream"
        objects[8] = (
            b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 "
            b"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 3 >>\n"
            b"stream\n\xff\xff\xff\nendstream"
        )
        body = bytearray(b"%PDF-1.4\n%\xff\xff\xff\xff\n")
        offsets = {0: 0}
        for object_id in range(1, 9):
            offsets[object_id] = len(body)
            body.extend(f"{object_id} 0 obj\n".encode("ascii"))
            body.extend(objects[object_id])
            body.extend(b"\nendobj\n")
        xref_offset = len(body)
        body.extend(f"xref\n0 9\n0000000000 65535 f \n".encode("ascii"))
        for object_id in range(1, 9):
            body.extend(f"{offsets[object_id]:010d} 00000 n \n".encode("ascii"))
        body.extend(
            f"trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode("ascii")
        )
        handle = tempfile.NamedTemporaryFile(suffix=".pdf", delete=False)
        handle.close()
        path = Path(handle.name)
        path.write_bytes(bytes(body))
        return path

    def test_extract_pages_preserves_identity_and_native_pdf_flag(self) -> None:
        path = self._fixture_pdf()
        try:
            pages = MODULE.extract_pages(path, "RS-test", "制造业", "测试公司")
        finally:
            path.unlink(missing_ok=True)
        self.assertEqual(len(pages), 2)
        self.assertEqual([page["page_no"] for page in pages], [1, 2])
        self.assertTrue(all(page["report_source_id"] == "RS-test" for page in pages))
        self.assertTrue(all(page["total_pages"] == 2 for page in pages))
        self.assertTrue(pages[0]["text"])
        self.assertFalse(pages[0]["native_pdf_required"])

    def test_image_only_page_requires_native_pdf(self) -> None:
        path = self._fixture_pdf()
        try:
            pages = MODULE.extract_pages(path, "RS-image", "制造业", "图片公司")
        finally:
            path.unlink(missing_ok=True)
        self.assertEqual(len(pages), 2)
        image_page = pages[1]
        self.assertEqual(image_page["page_no"], 2)
        self.assertGreaterEqual(image_page["image_count"], 1)
        self.assertTrue(image_page["native_pdf_required"])
        self.assertEqual(image_page["text"], "")


if __name__ == "__main__":
    unittest.main()
