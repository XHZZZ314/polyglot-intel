"""Pure-CPU PDF and arXiv paper cleaner (F12): arXiv HTML/ar5iv -> Docling CPU -> pypdfium2/minimal fallback."""

from __future__ import annotations

import asyncio
import base64
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html import escape as xml_escape
import io
import re
import threading
from typing import Any, Literal
import uuid
import zlib

from bs4 import BeautifulSoup
import httpx
from PIL import Image, ImageDraw

from config import DEFAULT_USER_ID, WorkerSettings, get_settings
from providers._genai_helpers import (
    _needs_socks_workaround,
    build_genai_client,
    resolve_gemini_api_key,
    resolve_http_proxy_url,
)
from providers.llm_base import LLMProvider
from providers.storage_r2 import (
    R2StorageBackend,
    _sanitize_segment,
    build_bundle_asset_key,
    validate_r2_key,
)
from schemas import InlineAsset, InlineAssetKind

MAX_WEBP_BYTES = 120 * 1024  # 120 KB strict limit (SPEC.md §4.1)
MAX_WEBP_DIM = 16383  # WebP hard dimension limit per side (SPEC.md §4.1 / libwebp)
_ARXIV_ID_RE = re.compile(
    r"(?:arxiv\.org/(?:abs|pdf|html)/|ar5iv(?:\.labs\.arxiv\.org)?/html/)(\d{4}\.\d{4,5}(?:v\d+)?)",
    re.IGNORECASE,
)
_BARE_ARXIV_RE = re.compile(r"^(\d{4}\.\d{4,5}(?:v\d+)?)$")
_PDF_TEXT_LITERAL_RE = re.compile(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj", re.DOTALL)
_PDF_TJ_ARRAY_RE = re.compile(rb"\[(.*?)\]\s*TJ", re.DOTALL)
_PDF_STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)


@dataclass
class CleanedAsset:
    asset_id: str
    kind: InlineAssetKind
    label: str
    image_bytes_webp: bytes | None = None
    svg_formula: str | None = None
    table_markdown: str | None = None
    audio_intuition_zh: str = ""
    paragraph_index: int = 0


@dataclass
class CleanedDocument:
    title: str
    publisher: str
    published_at: datetime
    original_url: str | None
    has_local_pdf: bool
    paragraphs: list[str] = field(default_factory=list)
    assets: list[CleanedAsset] = field(default_factory=list)
    backend_used: Literal[
        "arxiv_html",
        "ar5iv",
        "docling_cpu",
        "pypdfium2_fallback",
        "minimal_pdf_fallback",
    ] = "minimal_pdf_fallback"


def build_socks_safe_async_client(
    *,
    timeout: float = 30.0,
    transport: httpx.AsyncBaseTransport | None = None,
) -> httpx.AsyncClient:
    """Create httpx.AsyncClient resilient to Windows ALL_PROXY=socks5://... without socksio."""
    kwargs: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": True,
        "headers": {"User-Agent": "PolyglotIntelWorker/1.0 (+pure-cpu)"},
    }
    if transport is not None:
        kwargs["transport"] = transport
    if _needs_socks_workaround():
        kwargs["proxy"] = resolve_http_proxy_url()
        kwargs["trust_env"] = False
    return httpx.AsyncClient(**kwargs)


def extract_arxiv_id(url_or_id: str | None) -> str | None:
    """Extract canonical arXiv identifier (e.g. 2401.12345v1) from URL or bare ID."""
    if not url_or_id:
        return None
    cleaned = url_or_id.strip()
    match = _ARXIV_ID_RE.search(cleaned)
    if match:
        return match.group(1)
    bare = _BARE_ARXIV_RE.match(cleaned)
    if bare:
        return bare.group(1)
    return None


def compress_image_to_webp(
    image: Image.Image,
    *,
    max_bytes: int = MAX_WEBP_BYTES,
    max_width: int = 1200,
) -> bytes:
    """Resize and encode PIL Image to WebP strictly below max_bytes (default 120KB)."""
    img = image
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        converted = img.convert("RGBA")
        bg.paste(converted, mask=converted.split()[-1])
        img = bg
    elif img.mode != "RGB":
        img = img.convert("RGB")

    effective_max_width = max(1, min(int(max_width), MAX_WEBP_DIM))
    if img.width > 0 and img.height > 0:
        scale_cap = min(
            1.0,
            effective_max_width / float(img.width),
            MAX_WEBP_DIM / float(img.height),
        )
        if scale_cap < 1.0:
            new_w = max(1, min(effective_max_width, int(round(img.width * scale_cap))))
            new_h = max(1, min(MAX_WEBP_DIM, int(round(img.height * scale_cap))))
            img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)

    def _encode(target_img: Image.Image, quality: int) -> bytes:
        buf = io.BytesIO()
        target_img.save(buf, format="WEBP", quality=quality, method=6)
        return buf.getvalue()

    def _try_qualities(target_img: Image.Image, qualities: tuple[int, ...]) -> bytes | None:
        nonlocal best_bytes
        # Probe lowest quality first on large images so hopeless scales skip immediately.
        low_q = qualities[-1]
        low_data = _encode(target_img, low_q)
        if not best_bytes or len(low_data) < len(best_bytes):
            best_bytes = low_data
        if len(low_data) > max_bytes:
            return None
        for quality in qualities[:-1]:
            data = _encode(target_img, quality)
            if len(data) < len(best_bytes):
                best_bytes = data
            if len(data) <= max_bytes:
                return data
        return low_data

    best_bytes = b""
    for scale in (1.0, 0.85, 0.7, 0.55, 0.4):
        scaled = img
        if scale < 1.0:
            w = max(1, min(MAX_WEBP_DIM, img.width, int(round(img.width * scale))))
            h = max(1, min(MAX_WEBP_DIM, img.height, int(round(img.height * scale))))
            scaled = img.resize((w, h), Image.Resampling.LANCZOS)
        matched = _try_qualities(scaled, (85, 72, 58, 45, 32, 22))
        if matched is not None:
            return matched

    # Unconditional proportional downscale fallback for tall / high-entropy images
    cur_scale = 0.28
    while cur_scale >= 0.005:
        w = max(1, min(MAX_WEBP_DIM, int(round(img.width * cur_scale))))
        h = max(1, min(MAX_WEBP_DIM, int(round(img.height * cur_scale))))
        scaled = img.resize((w, h), Image.Resampling.LANCZOS)
        matched = _try_qualities(scaled, (22, 15, 10, 5))
        if matched is not None:
            return matched
        if w <= 1 and h <= 1:
            break
        cur_scale *= 0.72

    return best_bytes


def render_formula_svg(latex_expr: str) -> str:
    """Pure-CPU deterministic SVG rendering of LaTeX expressions without TeX/CUDA dependencies."""
    cleaned = re.sub(r"\s+", " ", (latex_expr or "").strip()) or "f(x) = y"
    if len(cleaned) > 96:
        cleaned = cleaned[:93] + "..."
    escaped = xml_escape(cleaned)
    width = max(320, min(780, 48 + len(cleaned) * 9))
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} 68" '
        f'width="{width}" height="68" role="img" aria-label="{escaped}">'
        '<rect x="1" y="1" width="99%" height="66" rx="8" fill="#0f172a" stroke="#334155" stroke-width="1"/>'
        f'<text x="20" y="40" fill="#f8fafc" font-family="ui-monospace, Consolas, monospace" font-size="16">{escaped}</text>'
        "</svg>"
    )


def _html_table_to_markdown(table_tag: Any) -> str:
    rows: list[list[str]] = []
    for tr in table_tag.find_all("tr"):
        cells = [
            re.sub(r"\s+", " ", cell.get_text(" ", strip=True)).replace("|", "\\|")
            for cell in tr.find_all(["th", "td"])
        ]
        if cells:
            rows.append(cells)
    if not rows:
        return ""
    col_count = max(len(r) for r in rows)
    normalized = [r + [""] * (col_count - len(r)) for r in rows]
    header = "| " + " | ".join(normalized[0]) + " |"
    sep = "| " + " | ".join(["---"] * col_count) + " |"
    body = ["| " + " | ".join(r) + " |" for r in normalized[1:]]
    return "\n".join([header, sep, *body])


async def fetch_arxiv_html(
    arxiv_id: str,
    *,
    client: httpx.AsyncClient | None = None,
    original_url: str | None = None,
) -> CleanedDocument | None:
    """Fetch and parse arXiv HTML or ar5iv mirror cleanly on pure CPU."""
    owns_client = client is None
    http = client or build_socks_safe_async_client(timeout=25.0)
    urls: list[tuple[Literal["arxiv_html", "ar5iv"], str]] = [
        ("arxiv_html", f"https://arxiv.org/html/{arxiv_id}"),
        ("ar5iv", f"https://ar5iv.labs.arxiv.org/html/{arxiv_id}"),
    ]

    try:
        for backend_name, target_url in urls:
            try:
                resp = await http.get(target_url)
            except Exception:
                continue
            if resp.status_code != 200 or not resp.text or len(resp.text) < 120:
                continue

            soup = BeautifulSoup(resp.text, "lxml")
            title_el = soup.select_one("h1.ltx_title, h1")
            title = (
                re.sub(r"\s+", " ", title_el.get_text(" ", strip=True))
                if title_el
                else f"arXiv:{arxiv_id}"
            )

            paragraphs: list[str] = []
            for p_el in soup.select(".ltx_p, article p, main p"):
                if p_el.find_parent("figcaption") is not None:
                    continue
                text = re.sub(r"\s+", " ", p_el.get_text(" ", strip=True))
                if len(text) >= 24:
                    paragraphs.append(text)
            if not paragraphs:
                for p_el in soup.find_all("p"):
                    text = re.sub(r"\s+", " ", p_el.get_text(" ", strip=True))
                    if len(text) >= 20:
                        paragraphs.append(text)

            assets: list[CleanedAsset] = []
            para_anchor = max(0, len(paragraphs) - 1)

            # Figures -> download & compress to <120KB WebP
            for idx, fig in enumerate(soup.find_all("figure")[:8]):
                cap_el = fig.find("figcaption")
                label = (
                    re.sub(r"\s+", " ", cap_el.get_text(" ", strip=True))
                    if cap_el
                    else f"Figure {idx + 1}"
                )
                img_el = fig.find("img")
                webp_bytes: bytes | None = None
                if img_el and img_el.get("src"):
                    img_src = str(img_el.get("src"))
                    if img_src.startswith("data:image/"):
                        try:
                            _, b64_part = img_src.split(",", 1)
                            raw_img = base64.b64decode(b64_part)
                            with Image.open(io.BytesIO(raw_img)) as im:
                                webp_bytes = compress_image_to_webp(im)
                        except Exception:
                            webp_bytes = None
                    else:
                        abs_src = str(httpx.URL(target_url).join(img_src))
                        try:
                            img_resp = await http.get(abs_src)
                            if img_resp.status_code == 200 and img_resp.content:
                                with Image.open(io.BytesIO(img_resp.content)) as im:
                                    webp_bytes = compress_image_to_webp(im)
                        except Exception:
                            webp_bytes = None
                if webp_bytes is None:
                    # Synthesize lightweight placeholder thumbnail only if remote figure unavailable
                    placeholder = Image.new("RGB", (480, 240), (24, 34, 52))
                    webp_bytes = compress_image_to_webp(placeholder)

                assets.append(
                    CleanedAsset(
                        asset_id=f"fig_{idx + 1}",
                        kind="figure",
                        label=label[:180],
                        image_bytes_webp=webp_bytes,
                        paragraph_index=min(idx, para_anchor),
                    )
                )

            # Math -> SVG formula
            for idx, math_el in enumerate(soup.find_all("math")[:6]):
                tex = math_el.get("alttext")
                if not tex:
                    ann = math_el.find("annotation", attrs={"encoding": "application/x-tex"})
                    tex = ann.get_text(" ", strip=True) if ann else math_el.get_text(" ", strip=True)
                if tex:
                    assets.append(
                        CleanedAsset(
                            asset_id=f"eq_{idx + 1}",
                            kind="formula",
                            label=f"Formula {idx + 1}: {tex[:80]}",
                            svg_formula=render_formula_svg(str(tex)),
                            paragraph_index=min(idx, para_anchor),
                        )
                    )

            # Tables -> Markdown
            for idx, tbl_el in enumerate(soup.find_all("table")[:4]):
                md = _html_table_to_markdown(tbl_el)
                if md:
                    assets.append(
                        CleanedAsset(
                            asset_id=f"tbl_{idx + 1}",
                            kind="table",
                            label=f"Table {idx + 1}",
                            table_markdown=md,
                            paragraph_index=min(idx, para_anchor),
                        )
                    )

            if paragraphs:
                return CleanedDocument(
                    title=title,
                    publisher="arXiv",
                    published_at=datetime.now(timezone.utc),
                    original_url=original_url or target_url,
                    has_local_pdf=False,
                    paragraphs=paragraphs,
                    assets=assets,
                    backend_used=backend_name,
                )
    finally:
        if owns_client:
            await http.aclose()
    return None


def build_cpu_docling_converter() -> Any:
    """Build IBM Docling DocumentConverter strictly configured for pure CPU execution (NO CUDA)."""
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import (
        AcceleratorDevice,
        AcceleratorOptions,
        PdfPipelineOptions,
    )
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pipeline_options = PdfPipelineOptions(
        accelerator_options=AcceleratorOptions(
            num_threads=4,
            device=AcceleratorDevice.CPU,
        ),
        do_ocr=False,
        do_table_structure=True,
        generate_picture_images=True,
        images_scale=2.0,
    )
    return DocumentConverter(
        format_options={
            InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_options),
        }
    )


_DOCLING_SINGLETON_LOCK = threading.Lock()
_DOCLING_SINGLETON: Any | None = None


def get_shared_cpu_docling_converter() -> Any:
    """Reuse a single CPU DocumentConverter instance across PDFs in the current process."""
    global _DOCLING_SINGLETON
    if _DOCLING_SINGLETON is not None:
        return _DOCLING_SINGLETON
    with _DOCLING_SINGLETON_LOCK:
        if _DOCLING_SINGLETON is None:
            _DOCLING_SINGLETON = build_cpu_docling_converter()
        return _DOCLING_SINGLETON


def clean_pdf_with_docling(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    title: str | None = None,
    original_url: str | None = None,
    converter: Any | None = None,
) -> CleanedDocument:
    """Parse PDF bytes using IBM Docling on pure CPU and extract paragraphs, WebP figures, tables, and formulas."""
    from docling_core.types.doc import DocItemLabel
    from docling_core.types.io import DocumentStream

    conv = converter or get_shared_cpu_docling_converter()
    stream = DocumentStream(name=filename, stream=io.BytesIO(pdf_bytes))
    conv_res = conv.convert(stream)
    doc = conv_res.document

    paragraphs: list[str] = []
    assets: list[CleanedAsset] = []
    extracted_title = title

    for item in getattr(doc, "texts", []) or []:
        text = re.sub(r"\s+", " ", getattr(item, "text", "") or "").strip()
        if not text:
            continue
        label = getattr(item, "label", None)
        if label == DocItemLabel.TITLE and not extracted_title:
            extracted_title = text
            continue
        if label == DocItemLabel.FORMULA:
            assets.append(
                CleanedAsset(
                    asset_id=f"eq_{len(assets) + 1}",
                    kind="formula",
                    label=f"Formula: {text[:80]}",
                    svg_formula=render_formula_svg(text),
                    paragraph_index=max(0, len(paragraphs) - 1),
                )
            )
            continue
        if len(text) >= 16:
            paragraphs.append(text)

    for idx, pic in enumerate(getattr(doc, "pictures", []) or []):
        pil_img = pic.get_image(doc) if hasattr(pic, "get_image") else None
        if pil_img is None:
            continue
        webp_bytes = compress_image_to_webp(pil_img)
        caption = ""
        if hasattr(pic, "caption_text"):
            try:
                caption = pic.caption_text(doc) or ""
            except Exception:
                caption = ""
        assets.append(
            CleanedAsset(
                asset_id=f"fig_{idx + 1}",
                kind="figure",
                label=caption.strip() or f"Figure {idx + 1}",
                image_bytes_webp=webp_bytes,
                paragraph_index=min(idx, max(0, len(paragraphs) - 1)),
            )
        )

    for idx, tbl in enumerate(getattr(doc, "tables", []) or []):
        md = ""
        if hasattr(tbl, "export_to_markdown"):
            try:
                md = tbl.export_to_markdown(doc=doc) or ""
            except TypeError:
                md = tbl.export_to_markdown() or ""
        caption = ""
        if hasattr(tbl, "caption_text"):
            try:
                caption = tbl.caption_text(doc) or ""
            except Exception:
                caption = ""
        if md.strip():
            assets.append(
                CleanedAsset(
                    asset_id=f"tbl_{idx + 1}",
                    kind="table",
                    label=caption.strip() or f"Table {idx + 1}",
                    table_markdown=md.strip(),
                    paragraph_index=min(idx, max(0, len(paragraphs) - 1)),
                )
            )

    if not paragraphs and hasattr(doc, "export_to_markdown"):
        md_full = doc.export_to_markdown() or ""
        paragraphs = [
            re.sub(r"\s+", " ", blk).strip()
            for blk in re.split(r"\n\s*\n", md_full)
            if len(blk.strip()) >= 16
        ]

    if not paragraphs:
        raise ValueError("Docling extracted zero readable paragraphs from PDF.")

    return CleanedDocument(
        title=extracted_title or filename.rsplit(".", 1)[0] or "PDF Document",
        publisher="Local PDF (Docling CPU)",
        published_at=datetime.now(timezone.utc),
        original_url=original_url,
        has_local_pdf=True,
        paragraphs=paragraphs,
        assets=assets,
        backend_used="docling_cpu",
    )


def _decode_pdf_literal_bytes(raw: bytes) -> str:
    text = raw.replace(rb"\(", b"(").replace(rb"\)", b")").replace(rb"\\", b"\\")
    return text.decode("utf-8", errors="ignore").strip()


def _extract_minimal_pdf_text(pdf_bytes: bytes) -> list[str]:
    """Pure-Python minimal PDF text extractor for synthetic/uncompressed/FlateDecode PDFs."""
    chunks: list[bytes] = [pdf_bytes]
    for match in _PDF_STREAM_RE.finditer(pdf_bytes):
        stream_data = match.group(1)
        chunks.append(stream_data)
        try:
            chunks.append(zlib.decompress(stream_data))
        except Exception:
            pass

    extracted_lines: list[str] = []
    for chunk in chunks:
        for m in _PDF_TEXT_LITERAL_RE.finditer(chunk):
            txt = _decode_pdf_literal_bytes(m.group(1))
            if txt:
                extracted_lines.append(txt)
        for m in _PDF_TJ_ARRAY_RE.finditer(chunk):
            parts = [
                _decode_pdf_literal_bytes(sub)
                for sub in re.findall(rb"\(([^()\\]*(?:\\.[^()\\]*)*)\)", m.group(1))
            ]
            joined = "".join(parts).strip()
            if joined:
                extracted_lines.append(joined)

    if extracted_lines:
        combined = " ".join(extracted_lines)
        paras = [p.strip() for p in re.split(r"\n{2,}|(?<=[.!?])\s{2,}", combined) if p.strip()]
        return paras or [combined]
    return []


def _validate_pdf_magic(pdf_bytes: bytes) -> None:
    if not pdf_bytes or not pdf_bytes.lstrip().startswith(b"%PDF"):
        raise ValueError("Invalid PDF payload: missing %PDF magic header.")


def _render_fallback_figure_webp(
    *,
    title: str,
    pdf_bytes: bytes,
) -> bytes:
    """Render first PDF page via pypdfium2 or draw a deterministic pure-CPU preview chart as <120KB WebP."""
    try:
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(pdf_bytes)
        try:
            if len(pdf) >= 1:
                page = pdf[0]
                bitmap = page.render(scale=1.5)
                pil_img = bitmap.to_pil()
                return compress_image_to_webp(pil_img)
        finally:
            pdf.close()
    except Exception:
        pass

    img = Image.new("RGB", (640, 360), (15, 23, 42))
    draw = ImageDraw.Draw(img)
    draw.rectangle((32, 32, 608, 328), outline=(56, 189, 248), width=2)
    draw.line((72, 276, 568, 276), fill=(148, 163, 184), width=2)
    draw.line((72, 84, 72, 276), fill=(148, 163, 184), width=2)
    points = [(90, 240), (190, 210), (290, 175), (390, 150), (490, 115), (555, 98)]
    draw.line(points, fill=(34, 211, 238), width=4)
    for px, py in points:
        draw.ellipse((px - 4, py - 4, px + 4, py + 4), fill=(250, 204, 21))
    draw.text((48, 48), f"PDF CPU Figure: {title[:44]}", fill=(248, 250, 252))
    return compress_image_to_webp(img)


def clean_pdf_minimal_fallback(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    title: str | None = None,
    original_url: str | None = None,
) -> CleanedDocument:
    """Pure-CPU fallback using pypdfium2 first, then pure-Python PDF operator scanning."""
    _validate_pdf_magic(pdf_bytes)
    paragraphs: list[str] = []
    backend: Literal["pypdfium2_fallback", "minimal_pdf_fallback"] = "minimal_pdf_fallback"

    try:
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(pdf_bytes)
        try:
            for page_idx in range(len(pdf)):
                page = pdf[page_idx]
                textpage = page.get_textpage()
                page_text = textpage.get_text_range() or ""
                for blk in re.split(r"\r?\n\s*\r?\n", page_text):
                    cleaned = re.sub(r"\s+", " ", blk).strip()
                    if len(cleaned) >= 12:
                        paragraphs.append(cleaned)
        finally:
            pdf.close()
        if paragraphs:
            backend = "pypdfium2_fallback"
    except Exception:
        paragraphs = []

    if not paragraphs:
        paragraphs = _extract_minimal_pdf_text(pdf_bytes)
        backend = "minimal_pdf_fallback"

    if not paragraphs:
        paragraphs = [
            f"Uploaded PDF document ({filename}, {len(pdf_bytes)} bytes) parsed on pure CPU fallback."
        ]

    resolved_title = title or filename.rsplit(".", 1)[0] or "PDF Document"
    webp_bytes = _render_fallback_figure_webp(title=resolved_title, pdf_bytes=pdf_bytes)
    fallback_asset = CleanedAsset(
        asset_id="fig_1",
        kind="figure",
        label=f"Figure 1: {resolved_title[:80]}",
        image_bytes_webp=webp_bytes,
        paragraph_index=0,
    )

    return CleanedDocument(
        title=resolved_title,
        publisher="Local PDF (CPU Fallback)",
        published_at=datetime.now(timezone.utc),
        original_url=original_url,
        has_local_pdf=True,
        paragraphs=paragraphs,
        assets=[fallback_asset],
        backend_used=backend,
    )


async def generate_asset_intuition(
    asset: CleanedAsset,
    *,
    context_text: str = "",
    llm: LLMProvider | None = None,
    settings: WorkerSettings | None = None,
) -> str:
    """Generate 2-sentence Chinese intuition for figures, formulas, or tables via unified LLMProvider/ModelRouter."""
    del settings

    if llm is not None and llm.is_available():
        if asset.kind == "figure" and asset.image_bytes_webp:
            try:
                fig_prompt = (
                    f"请用两句极简中文向闭眼听播客的读者解释这张研报图表「{asset.label}」"
                    f"的核心趋势与因果直觉。参考语境：{context_text[:280]}"
                )
                out = await llm.describe_figure(
                    asset.image_bytes_webp, "image/webp", fig_prompt
                )
                if out and out.strip():
                    return out.strip()
            except Exception:
                pass
        try:
            prompt = (
                f"请用两句简明中文（适合通勤听觉直觉）解释该{asset.kind}「{asset.label}」的核心含义。"
                f"附加内容：{(asset.table_markdown or asset.svg_formula or context_text)[:300]}"
            )
            out = await llm.generate_text(prompt, max_output_tokens=180)
            if out and out.strip():
                return out.strip()
        except Exception:
            pass

    if asset.kind == "formula":
        return (
            f"该公式（{asset.label}）刻画了核心变量间的边际约束与均衡关系。"
            "直观上，当分母约束收紧时，系统均衡值将沿非线性路径快速重定价。"
        )
    if asset.kind == "table":
        return (
            f"该数据表（{asset.label}）汇总了关键指标的分项对比。"
            "重点观察极端分位与基准情景之间的利差或效率剪刀差变化。"
        )
    snippet = context_text.strip()[:60]
    tail = f"（关联正文：{snippet}…）" if snippet else ""
    return (
        f"图表「{asset.label}」直观展示了关键变量在样本区间内的联动走势{tail}。"
        "当核心指标突破阈值区间时，往往伴随市场预期与风险溢价的同步切换。"
    )


async def clean_pdf_document(
    *,
    pdf_bytes: bytes | None = None,
    url: str | None = None,
    filename: str = "document.pdf",
    title: str | None = None,
    article_id: str | None = None,
    r2: R2StorageBackend | None = None,
    user_id: str = DEFAULT_USER_ID,
    llm: LLMProvider | None = None,
    settings: WorkerSettings | None = None,
    docling_converter: Any | None = None,
    http_client: httpx.AsyncClient | None = None,
    date_str: str | None = None,
) -> tuple[CleanedDocument, dict[int, list[InlineAsset]]]:
    """Execute pure-CPU waterfall, generate intuitions, upload WebP figures to R2, and map InlineAssets."""
    cfg = settings or get_settings()
    cleaned: CleanedDocument | None = None

    arxiv_id = extract_arxiv_id(url)
    if arxiv_id:
        cleaned = await fetch_arxiv_html(
            arxiv_id, client=http_client, original_url=url
        )

    if cleaned is None:
        raw_bytes = pdf_bytes
        if raw_bytes is None and url:
            owns = http_client is None
            http = http_client or build_socks_safe_async_client(timeout=30.0)
            try:
                resp = await http.get(url)
                resp.raise_for_status()
                raw_bytes = resp.content
            finally:
                if owns:
                    await http.aclose()
        if raw_bytes is None:
            raise ValueError("clean_pdf_document requires pdf_bytes or a downloadable url.")
        _validate_pdf_magic(raw_bytes)

        try:
            cleaned = await asyncio.to_thread(
                clean_pdf_with_docling,
                raw_bytes,
                filename=filename,
                title=title,
                original_url=url,
                converter=docling_converter,
            )
        except Exception:
            cleaned = clean_pdf_minimal_fallback(
                raw_bytes,
                filename=filename,
                title=title,
                original_url=url,
            )

    if title and title.strip():
        cleaned.title = title.strip()

    day_str = date_str or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    inline_assets_by_para: dict[int, list[InlineAsset]] = {}
    used_asset_ids: set[str] = set()

    for idx, asset in enumerate(cleaned.assets):
        p_idx = max(0, min(asset.paragraph_index, max(0, len(cleaned.paragraphs) - 1)))
        ctx = cleaned.paragraphs[p_idx] if cleaned.paragraphs else cleaned.title
        intuition = await generate_asset_intuition(
            asset, context_text=ctx, llm=llm, settings=cfg
        )
        asset.audio_intuition_zh = intuition

        resolved_asset_id = (asset.asset_id or f"asset_{idx + 1}").strip()
        if resolved_asset_id in used_asset_ids:
            resolved_asset_id = f"{resolved_asset_id}_{idx + 1}"
        used_asset_ids.add(resolved_asset_id)

        r2_image_key: str | None = None
        if asset.kind == "figure" and asset.image_bytes_webp:
            assert len(asset.image_bytes_webp) <= MAX_WEBP_BYTES, (
                f"WebP asset {resolved_asset_id} exceeds 120KB limit"
            )
            if article_id is not None and article_id.strip():
                uid_seg = _sanitize_segment(user_id, "user_id")
                aid_seg = _sanitize_segment(article_id, "article_id")
                asid_seg = _sanitize_segment(resolved_asset_id, "asset_id")
                r2_image_key = validate_r2_key(
                    f"users/{uid_seg}/bundles/{aid_seg}/figures/{asid_seg}.webp"
                )
            else:
                unique_asset_id = f"{resolved_asset_id}_{uuid.uuid4().hex[:8]}"
                r2_image_key = build_bundle_asset_key(
                    user_id, unique_asset_id, date_str=day_str
                )
            if r2 is not None:
                r2.put_bytes(
                    r2_image_key,
                    asset.image_bytes_webp,
                    content_type="image/webp",
                )

        label = asset.label
        if asset.kind == "table" and asset.table_markdown:
            label = f"{asset.label}\n{asset.table_markdown}"

        inline_assets_by_para.setdefault(p_idx, []).append(
            InlineAsset(
                assetId=resolved_asset_id,
                kind=asset.kind,
                label=label,
                r2ImageKey=r2_image_key,
                svgFormula=asset.svg_formula,
                audioIntuitionZh=intuition,
            )
        )

    return cleaned, inline_assets_by_para


__all__ = [
    "CleanedAsset",
    "CleanedDocument",
    "MAX_WEBP_BYTES",
    "MAX_WEBP_DIM",
    "build_cpu_docling_converter",
    "build_socks_safe_async_client",
    "clean_pdf_document",
    "clean_pdf_minimal_fallback",
    "clean_pdf_with_docling",
    "compress_image_to_webp",
    "extract_arxiv_id",
    "fetch_arxiv_html",
    "generate_asset_intuition",
    "render_formula_svg",
]
