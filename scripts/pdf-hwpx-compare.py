"""원본 PDF ↔ HWPX 한/글 출력의 대응 줄과 국소 위치를 잰다. docs/PDF_HWPX_ALIGNMENT.md 참고."""

import argparse
import csv
from collections import defaultdict, Counter
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import statistics
import subprocess
import tempfile
import unicodedata
from zipfile import ZipFile
from xml.etree import ElementTree as ET

import pymupdf as pdf

ROOT = Path(__file__).resolve().parents[1]
MARKS = "•●○◦▪▫■□◆◇▶▷❍❑❏✓"
HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"
HH = "{http://www.hancom.co.kr/hwpml/2011/head}"


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def structure(path):
    """구조 손실 판단용. 문단 수에는 셀 안·글상자 안 문단도 포함한다."""
    with ZipFile(path) as z:
        if z.testzip():
            raise ValueError("ZIP 무결성 검사 실패")
        head = ET.fromstring(z.read("Contents/header.xml"))
        bullets = {
            b.get("id"): b.get("useImage") == "1" for b in head.iter(HH + "bullet")
        }
        labels = {}
        for p in head.iter(HH + "paraPr"):
            h = p.find(HH + "heading")
            if h is not None and h.get("type") == "BULLET":
                labels[p.get("id")] = (
                    "image_bullet" if bullets.get(h.get("idRef")) else "char_bullet"
                )
        counts = Counter()
        style_names = {s.get("id"): s.get("name") for s in head.iter(HH + "style")}
        for n in z.namelist():
            if not (n.startswith("Contents/section") and n.endswith(".xml")):
                continue
            sec = ET.fromstring(z.read(n))
            counts["sections"] += 1
            counts["body_paragraphs"] += len(sec.findall(HP + "p"))
            counts["body_text_paragraphs"] += sum(
                bool(
                    "".join(
                        t.text or "" for t in p.findall(HP + "run/" + HP + "t")
                    ).strip()
                )
                for p in sec.findall(HP + "p")
            )
            counts["header_footer_drawText"] += sum(
                sum(1 for _ in part.iter(HP + "drawText"))
                for tag in ("header", "footer")
                for part in sec.iter(HP + tag)
            )
            for tag in (
                "tbl",
                "tc",
                "p",
                "pic",
                "drawText",
                "tab",
                "lineBreak",
                "lineseg",
            ):
                counts[tag] += sum(1 for _ in sec.iter(HP + tag))
            for tc in sec.iter(HP + "tc"):
                sub = tc.find(HP + "subList")
                if sub is not None:
                    counts["valign_" + str(sub.get("vertAlign"))] += 1
            for p in sec.iter(HP + "p"):
                style = style_names.get(p.get("styleIDRef"))
                if style in ("절 제목", "리드문"):
                    counts[style] += 1
                role = labels.get(p.get("paraPrIDRef"))
                if role:
                    counts[role] += 1
        if not counts["sections"]:
            raise ValueError("본문 구역을 찾지 못했습니다.")
        counts["body_drawText"] = counts["drawText"] - counts["header_footer_drawText"]
        return dict(counts)


def render(hwpx, work):
    # 한/글은 임시 경로의 사본만 연다. 차례 업데이트나 재저장본으로 원본 교체를 하지 않는다.
    os.environ["HWPX_HANGUL_DESKTOP"] = "HwpxCoworkHidden"
    owned = runpy.run_path(str(ROOT / "tests/helpers/hangul_com.py"))["owned_hwp"]
    info = {}
    with tempfile.TemporaryDirectory(prefix="hwpx-measure-") as tmp:
        t = Path(tmp)
        shutil.copyfile(hwpx, t / "in.hwpx")
        try:
            with owned(info) as app:
                if info.get("hwp_desktop") != "HwpxCoworkHidden" or not app.Open(
                    str(t / "in.hwpx"), "HWPX", "forceopen:true"
                ):
                    raise RuntimeError("별도 데스크톱에서 HWPX 열기 실패")
                info["pages"] = int(app.PageCount)
                for fmt, filename in [("PDF", "print.pdf"), ("HWPX", "resaved.hwpx")]:
                    if not app.SaveAs(str(t / filename), fmt, ""):
                        raise RuntimeError(f"{filename} 저장 실패")
        finally:
            save(work / "hangul.json", info)
            for fn in ("print.pdf", "resaved.hwpx"):
                if (t / fn).is_file():
                    shutil.copyfile(t / fn, work / fn)
    return info


def extract(pg):
    """PDF의 원래 줄 경계를 유지한다. 같은 y의 이웃 셀을 합치지 않는다."""
    result = []
    skipped = 0
    raw = pg.get_text(
        "rawdict", flags=pdf.TEXTFLAGS_RAWDICT & ~pdf.TEXT_PRESERVE_IMAGES
    )
    for block in raw["blocks"]:
        for row in block.get("lines", []):
            chars = [(c, s) for s in row["spans"] for c in s["chars"] if c["c"].strip()]
            if not chars:
                continue
            if row["dir"][0] < 0.999:
                skipped += 1
                continue
            first = chars[0][0]
            marker = first["c"] if len(chars) > 1 and first["c"] in MARKS else ""
            body = chars[1:] if marker else chars
            c, s = body[0]
            x, y = c["origin"]
            right = body[-1][0]["bbox"][2]
            text = "".join(t["c"] for t, _ in chars)
            key = unicodedata.normalize("NFC", text[len(marker) :])
            result.append(
                dict(
                    text=text,
                    key=key,
                    x=x,
                    y=y,
                    width=right - x,
                    cx=(x + right) / 2,
                    marker=marker,
                    gap=x - first["origin"][0] if marker else None,
                    font=s["font"],
                    size=s["size"],
                )
            )
    return result, skipped


def match(left, right):
    """유일한 전체 문자열부터 연결한다. 반복 문자열은 서로 가장 가까운 줄만 허용한다."""
    groups = defaultdict(list)
    for row in right:
        groups[row["key"]].append(row)
    others = defaultdict(list)
    for row in left:
        others[row["key"]].append(row)

    def nearest(a, rows):
        ranked = sorted(
            (
                (abs(a["x"] - r["x"]) + abs(a["y"] - r["y"]), i)
                for i, r in enumerate(rows)
            )
        )
        if not ranked or (len(ranked) > 1 and ranked[1][0] - ranked[0][0] < 1):
            return None
        if ranked[0][0] > max(12, 2 * a["size"]):
            return None
        return rows[ranked[0][1]]

    used = set()
    for a in sorted(left, key=lambda r: (r["y"], r["x"])):
        pool = groups[a["key"]]
        same = others[a["key"]]
        if len(pool) == len(same) == 1:
            b, kind = pool[0], "unique"
        else:
            b = nearest(a, pool)
            if b is not None and nearest(b, same) is not a:
                b = None
            kind = "repeated" if b else ("ambiguous" if pool else "source_only")
        if b:
            used.add(id(b))
        yield a, b, kind
    for b in right:
        if id(b) not in used:
            yield None, b, "output_only"


def delta(a, b):
    diffs = {}
    for k in ("x", "y", "cx", "width", "size", "gap"):
        if a[k] is not None and b[k] is not None:
            diffs["d" + k] = round(b[k] - a[k], 4)
    return diffs


def page_rows(n, a, b):
    data = []
    summary = {"page": n}
    for k, pg in [("source", a), ("output", b)]:
        if pg is not None:
            summary[k] = dict(
                width=pg.rect.width,
                height=pg.rect.height,
                rotation=pg.rotation,
                cropbox=list(pg.cropbox),
                mediabox=list(pg.mediabox),
            )
    if any(pg is not None and pg.rotation for pg in [a, b]):
        return [], {**summary, "state": "ROTATED_REVIEW"}
    left, ls = extract(a) if a is not None else ([], 0)
    right, rs = extract(b) if b is not None else ([], 0)
    summary["skipped_direction"] = [ls, rs]
    summary["line_counts"] = [len(left), len(right)]
    for u, v, kind in match(left, right):
        row = {"page": n, "match": kind}
        for key, obj in [("src_", u), ("out_", v)]:
            if obj:
                row.update({key + k: val for k, val in obj.items() if k != "key"})
        if u and v:
            row.update(delta(u, v))
        data.append(row)
    summary["matches"] = dict(Counter(d["match"] for d in data))
    paired = [d for d in data if "dy" in d]
    if a is None or b is None:
        state = "MISSING_PAGE"
    elif not left or not right:
        state = "NO_TEXT"
    elif not paired:
        state = "NO_MATCH"
    else:
        state = "REVIEW"
        for k in ("dx", "dy", "dcx", "dwidth", "dsize", "dgap"):
            vals = [r[k] for r in paired if k in r]
            if vals:
                summary[k] = dict(
                    n=len(vals),
                    median=round(statistics.median(vals), 4),
                    mean_abs=round(statistics.mean(map(abs, vals)), 4),
                    max_abs=max(map(abs, vals)),
                )
        for d in paired:
            d["dy_minus_page_median"] = round(d["dy"] - summary["dy"]["median"], 4)
    return data, {**summary, "state": state}


def region_center(pg, spec, scale):
    # 사용자가 확정한 국소 영역. 칸 경계는 box, 실제 색칠된 부분은 ink.
    import numpy as np

    rect = pdf.Rect(spec["rect"])
    if rect.is_empty or not pg.rect.contains(rect) or pg.rotation:
        raise ValueError(f"영역 범위 또는 회전 확인 필요 {rect}")
    method = spec["method"]
    if method == "box":
        return dict(
            center=[(rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2], bounds=list(rect)
        )
    if method != "ink":
        raise ValueError("method는 ink 또는 box입니다.")
    if rect.get_area() * scale**2 > 12000000:
        raise ValueError("잉크 측정 영역을 줄이거나 scale을 낮추세요.")
    pm = pg.get_pixmap(
        clip=rect, matrix=pdf.Matrix(scale, scale), colorspace=pdf.csGRAY
    )
    a = np.frombuffer(pm.samples, dtype=np.uint8).reshape((pm.height, pm.width))
    threshold = spec["threshold"]
    mask = a > threshold if spec.get("light", False) else a < threshold
    ys, xs = np.where(mask)
    if (
        not len(xs)
        or xs.min() == 0
        or ys.min() == 0
        or xs.max() + 1 == pm.width
        or ys.max() + 1 == pm.height
    ):
        raise ValueError(
            f"잉크가 비었거나 경계에 닿았습니다. 영역과 임계값을 확인하세요 {rect}"
        )
    x0, y0, x1, y1 = [
        float(v) / scale
        for v in (
            pm.x + xs.min(),
            pm.y + ys.min(),
            pm.x + xs.max() + 1,
            pm.y + ys.max() + 1,
        )
    ]
    return dict(center=[(x0 + x1) / 2, (y0 + y1) / 2], bounds=[x0, y0, x1, y1])


def regions(items, source, out):
    if not items:
        raise ValueError("측정 영역이 비었습니다.")
    result = []
    for r in items:
        n = r["page"]
        if not 1 <= n <= min(len(source), len(out)):
            raise ValueError("영역 쪽 번호가 잘못되었습니다.")
        scale = r.get("scale", 12)
        if not 1 <= scale <= 48:
            raise ValueError("scale은 1~48 사이여야 합니다.")
        rec = dict(name=r["name"], page=n, scale=scale)
        for key, doc in [("source", source), ("output", out)]:
            pair = r.get(key, r["source"])
            target = region_center(doc[n - 1], pair["target"], scale)
            anchor = region_center(doc[n - 1], pair["anchor"], scale)
            rec[key] = dict(
                target=target,
                anchor=anchor,
                relative=[s - t for s, t in zip(target["center"], anchor["center"])],
            )
        rec["error_pt"] = [
            round(o - s, 5)
            for s, o in zip(rec["source"]["relative"], rec["output"]["relative"])
        ]
        result.append(rec)
    return result


def csv_value(v):
    # PDF 속 수식 모양 문자열이 스프레드시트로 열 때 실행되지 않도록 한다.
    return "'" + v if isinstance(v, str) and v.startswith(("=", "+", "-", "@")) else v


def compare(args, work, report):
    src = args.pdf.resolve(strict=True)
    report["source"] = {"path": str(src), "sha256": sha(src)}
    if args.convert:
        target = work / "draft.hwpx"
        p = subprocess.run(
            ["node", ROOT / "scripts/pdf-hwpx-draft.mjs", src, target],
            cwd=ROOT,
            timeout=420,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
        )
        (work / "conversion.log").write_text(p.stdout + p.stderr, encoding="utf-8")
        if p.returncode or not target.is_file():
            raise RuntimeError("PDF 변환 실패. conversion.log를 확인하세요.")
        report["conversion"] = json.loads(p.stdout.strip().splitlines()[-1])
    else:
        target = args.candidate.resolve(strict=True)
    report["candidate"] = {"path": str(target), "sha256": sha(target)}
    if target.suffix.lower() == ".hwpx":
        report["structure"] = structure(target)
        if args.reference_hwpx:
            # 독립 변환이 끝난 다음에만 참조본을 열어 구조를 센다.
            ref = args.reference_hwpx.resolve(strict=True)
            report["reference"] = {
                "path": str(ref),
                "sha256": sha(ref),
                "structure": structure(ref),
            }
            for label, counts in [
                ("대조", report["reference"]["structure"]),
                ("후보", report["structure"]),
            ]:
                print(label, counts)
        report["hangul"] = render(target, work)
        report["resaved_structure"] = structure(work / "resaved.hwpx")
        target = work / "print.pdf"
    elif target.suffix.lower() != ".pdf":
        raise ValueError("후보 파일 형식은 .hwpx 또는 .pdf입니다.")
    elif args.reference_hwpx:
        raise ValueError("구조 대조에는 후보 HWPX 또는 --convert가 필요합니다.")
    report["print_sha256"] = sha(target)
    with pdf.open(src) as a, pdf.open(target) as b:
        if a.needs_pass or b.needs_pass:
            raise ValueError("암호로 잠긴 문서입니다.")
        report["page_counts"] = [len(a), len(b)]
        if "hangul" in report and report["hangul"]["pages"] != len(b):
            raise ValueError("한/글과 인쇄 PDF의 쪽수가 다릅니다.")
        limit = max(len(a), len(b))
        selected = sorted(set(args.pages)) if args.pages else list(range(1, limit + 1))
        if selected[0] < 1 or selected[-1] > limit:
            raise ValueError("쪽 번호 범위를 확인하세요.")
        report["pages"] = []
        headers = [
            "page",
            "match",
            "dx",
            "dy",
            "dcx",
            "dwidth",
            "dsize",
            "dgap",
            "dy_minus_page_median",
        ]
        headers += [
            prefix + k
            for prefix in ("src_", "out_")
            for k in ("text", "x", "y", "width", "cx", "size", "font", "marker", "gap")
        ]
        with (work / "lines.csv").open("x", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=headers)
            writer.writeheader()
            for n in selected:
                rows, s = page_rows(
                    n,
                    a[n - 1] if n <= len(a) else None,
                    b[n - 1] if n <= len(b) else None,
                )
                report["pages"].append(s)
                for row in rows:
                    writer.writerow({k: csv_value(v) for k, v in row.items()})
                print(
                    n,
                    s["state"],
                    s.get("matches", {}),
                    "dy 중앙값",
                    s.get("dy", {}).get("median"),
                )
        if args.regions:
            definitions = json.loads(args.regions.read_text(encoding="utf-8-sig"))
            save(work / "regions-input.json", definitions)
            report["regions"] = regions(definitions, a, b)
            for obj in report["regions"]:
                print(obj["name"], "상대 중심 오차 x,y (pt)", obj["error_pt"])
    report["state"] = "REVIEW"
    if report["page_counts"][0] != report["page_counts"][1]:
        report["state"] = "PAGE_COUNT_MISMATCH"
    elif any(p["state"] != "REVIEW" for p in report["pages"]):
        report["state"] = "PARTIAL_OR_UNMEASURED"
    print(report["state"], report["page_counts"], "측정 완료. 성공 판정은 별도입니다.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, help="원본 PDF")
    parser.add_argument(
        "candidate", type=Path, nargs="?", help="후보 HWPX 또는 출력 PDF"
    )
    parser.add_argument(
        "--convert",
        action="store_true",
        help="기존 후보 대신 로컬 PDF 엔진으로 초안 만들기",
    )
    parser.add_argument("--pages", type=int, nargs="+", help="분석할 쪽 번호들 (1부터)")
    parser.add_argument("--regions", type=Path, help="상대 위치를 측정할 영역 JSON")
    parser.add_argument(
        "--reference-hwpx", type=Path, help="변환 후에 구조만 비교할 정답 HWPX"
    )
    args = parser.parse_args()
    if bool(args.candidate) == args.convert:
        parser.error("후보 파일과 --convert 중 하나를 선택하세요.")
    work = (
        ROOT
        / "artifacts"
        / "pdf-hwpx-compare"
        / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    )
    work.mkdir(parents=True, exist_ok=False)
    print("결과 폴더", work, flush=True)
    report = {"state": "INCOMPLETE", "pymupdf": pdf.VersionBind}
    try:
        compare(args, work, report)
    except Exception as e:
        report["error"] = str(e)
        raise
    finally:
        save(work / "summary.json", report)


if __name__ == "__main__":
    main()
