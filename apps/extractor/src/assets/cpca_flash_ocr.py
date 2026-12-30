#!/usr/bin/env python3
"""
Local OCR parser for CPCA preliminary NEV wholesale flash bar charts (no OpenAI).
Reads JSON from stdin:
  { "imageBase64": "...", "knownManufacturers": ["比亚迪汽车", ...] }
Writes JSON to stdout:
  {
    "rows": [
      {
        "manufacturer": "比亚迪汽车",
        "rawManufacturer": "比亚迪汽车",
        "wholesaleEst": 493087,
        "isEstimate": false,
        "rawValue": "493,087",
        "normalizedDistance": 0
      }
    ],
    "warnings": ["..."]
  }
"""
import base64
import io
import json
import re
import sys
import numpy as np
from PIL import Image
from rapidocr_onnxruntime import RapidOCR

ocr_rec = RapidOCR(use_det=False, use_cls=False, use_rec=True)
ocr_full = RapidOCR(use_det=True, use_cls=False, use_rec=True)


def levenshtein(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        curr = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            curr[j] = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (ca != cb))
        prev = curr
    return prev[-1]


def normalize_mfr(raw: str, known_mfrs: set[str]) -> tuple[str, int]:
    clean = re.sub(r"[^A-Za-z0-9\u4e00-\u9fa5（）()]", "", raw).strip()
    if clean in known_mfrs:
        return clean, 0
    if not clean:
        return "", 99
    best_name, best_d = clean, 99
    for k in known_mfrs:
        if abs(len(k) - len(clean)) <= 1:
            d = levenshtein(clean, k)
            if d < best_d:
                best_d, best_name = d, k
    if (len(clean) >= 3 and best_d <= 1) or (len(clean) >= 5 and best_d <= 2):
        return best_name, best_d
    return clean, best_d


def rec_strip(strip: np.ndarray, scale: int = 2, clean_bg: bool = True) -> str:
    sr = strip[:, :, 0].astype(int)
    sg = strip[:, :, 1].astype(int)
    sb = strip[:, :, 2].astype(int)
    gr = (sr + sg + sb) / 3.0
    ink = (gr < 170) | ((sg - sr > 18) & (sb - sr > 18))
    if not ink.any():
        return ""
    c = strip.copy()
    if clean_bg:
        bg = (gr > 225) & ((sg - sr) < 12)
        c[bg] = 255
    ys, xs = np.where(ink)
    crop = c[
        max(0, int(ys.min()) - 2) : min(strip.shape[0], int(ys.max()) + 3),
        max(0, int(xs.min()) - 2) : min(strip.shape[1], int(xs.max()) + 3),
    ]
    im = Image.fromarray(crop).resize(
        (crop.shape[1] * scale, crop.shape[0] * scale), Image.Resampling.LANCZOS
    )
    cv = Image.new("RGB", (im.width + 20, im.height + 20), (255, 255, 255))
    cv.paste(im, (10, 10))
    res = ocr_rec(np.array(cv))[0]
    return res[0][0].strip() if res else ""


def rec_full(strip: np.ndarray, scale: int = 1) -> str:
    im = Image.fromarray(strip)
    if scale > 1:
        im = im.resize((im.width * scale, im.height * scale), Image.Resampling.LANCZOS)
    cv = Image.new("RGB", (im.width + 20, im.height + 20), (255, 255, 255))
    cv.paste(im, (10, 10))
    res = ocr_full(np.array(cv))[0]
    if not res:
        return ""
    res.sort(key=lambda x: x[0][0][0])
    return " ".join(x[1].strip() for x in res)


def parse_val(rt: str) -> int | None:
    s = re.sub(r"^[^\d]+", "", rt.replace(" ", "").replace("，", ","))
    # Reject malformed thousands grouping like "91,41(" (comma followed by 1-2 digits)
    if re.match(r"^\d+,\d{1,2}(?!\d)", s):
        return None
    norm_r = re.sub(r"(\d)[.,;:](\d{3})(?!\d)", r"\1,\2", s)
    m = re.match(r"^(\d[\d,]*)", norm_r)
    return int(m.group(1).replace(",", "")) if m else None


def find_bar_end(col_frac: np.ndarray, axis_x: int, allow_break: bool = False) -> int:
    bar_end = axis_x
    n = len(col_frac)
    dx = 0
    while dx < n:
        if col_frac[dx] > 0.80:
            bar_end = axis_x + dx
            dx += 1
        elif allow_break:
            found_resume = False
            for k in range(dx + 1, min(n - 8, dx + 26)):
                if (col_frac[k : k + 8] > 0.85).all():
                    dx = k
                    found_resume = True
                    allow_break = False
                    break
            if not found_resume:
                break
        else:
            break
    while (bar_end - axis_x + 1) < n and col_frac[bar_end - axis_x + 1] > 0.35:
        bar_end += 1
    return bar_end


def parse_chart(image_bytes: bytes, known_mfrs: set[str]) -> dict:
    arr = np.array(Image.open(io.BytesIO(image_bytes)).convert("RGB"))
    h, w, _ = arr.shape
    r = arr[:, :, 0].astype(int)
    g = arr[:, :, 1].astype(int)
    b = arr[:, :, 2].astype(int)
    teal = (g - r > 18) & (b - r > 18) & (r < 130)

    rtf = teal.mean(axis=1)
    bs_candidates = [y + 1 for y in range(int(h * 0.02), int(h * 0.20)) if rtf[y] > 0.90]
    bs = max(bs_candidates) if bs_candidates else 0
    be = next((y for y in range(int(h * 0.80), h) if rtf[y] > 0.90), h)

    bt = teal[bs:be, :]
    ct = bt.mean(axis=0)
    xl, xh = int(w * 0.17), int(w * 0.30)
    px = xl + int(np.argmax(ct[xl:xh]))
    ax = px
    while ax > xl and ct[ax - 1] > ct[px] * 0.5:
        ax -= 1

    bm = bt[:, ax : ax + 3].mean(axis=1) > 0.5
    bands: list[tuple[int, int]] = []
    inb, y0 = False, 0
    for i, v in enumerate(bm):
        if v and not inb:
            inb, y0 = True, i
        elif not v and inb:
            inb = False
            if i - y0 >= 8:
                bands.append((bs + y0, bs + i))
    if inb and len(bm) - y0 >= 8:
        bands.append((bs + y0, bs + len(bm)))

    if len(bands) < 5:
        raise ValueError(f"Detected too few chart bars ({len(bands)}) in {w}x{h} image")

    mbh = int(np.median([b1 - b0 for b0, b1 in bands]))
    bands = [(b0, b1) for b0, b1 in bands if (b1 - b0) >= mbh * 0.6]
    raw_steps = [bands[i + 1][0] - bands[i][0] for i in range(len(bands) - 1)]
    med_step = float(np.median(raw_steps))
    single_steps = [s for s in raw_steps if 0.85 * med_step <= s <= 1.15 * med_step]
    step = float(np.mean(single_steps)) if single_steps else med_step

    grid: list[tuple[int, int]] = []
    for i, (b0, b1) in enumerate(bands):
        if i > 0:
            pc = (bands[i - 1][0] + bands[i - 1][1]) / 2.0
            cc = (b0 + b1) / 2.0
            nm = int(round((cc - pc) / step)) - 1
            for m in range(1, nm + 1):
                mc = pc + m * (cc - pc) / (nm + 1)
                grid.append(
                    (
                        max(bs, int(round(mc - mbh / 2))),
                        min(be, int(round(mc + mbh / 2))),
                    )
                )
        grid.append((b0, b1))

    cy = (bands[-1][0] + bands[-1][1]) / 2.0 + step
    while cy + mbh * 0.4 < be:
        grid.append(
            (
                max(bs, int(round(cy - mbh / 2))),
                min(be, int(round(cy + mbh / 2))),
            )
        )
        cy += step

    rows = []
    strips = []
    warnings: list[str] = []

    for idx, (by0, by1) in enumerate(grid):
        bh = by1 - by0
        ry0 = max(bs, int(round(by0 - (step - bh) * 0.42)))
        ry1 = min(be, int(round(by1 + (step - bh) * 0.42)))
        cf = teal[by0 + max(1, bh // 5) : by1 - max(1, bh // 5), ax:].mean(axis=0)
        bend = find_bar_end(cf, ax, allow_break=(idx == 0))

        lt = rec_strip(arr[ry0:ry1, 6 : max(7, ax - 6)], 2, True)
        rs = arr[ry0:ry1, min(w - 7, bend + 2) : w - 6]
        rt = rec_strip(rs, 2, False)

        if re.search(r"[A-Za-z]{2,}", rt) or parse_val(rt) is None:
            rt_full = rec_full(rs, 1)
            if parse_val(rt_full) is not None:
                rt = rt_full

        mfr, dist = normalize_mfr(lt, known_mfrs)
        val = parse_val(rt)
        is_est = ("预估" in rt) or ("万+" in rt) or ("约" in rt) or ("预" in rt)

        if mfr or val is not None:
            rows.append(
                {
                    "manufacturer": mfr,
                    "rawManufacturer": lt,
                    "wholesaleEst": val,
                    "isEstimate": is_est,
                    "rawValue": rt,
                    "normalizedDistance": dist,
                }
            )
            strips.append(rs)

    # Pass 2: retry any row that is null or violates descending order with full det+rec OCR
    for i in range(len(rows)):
        if "其他" in rows[i]["manufacturer"]:
            continue
        prev_v = (
            rows[i - 1]["wholesaleEst"]
            if i > 0 and "其他" not in rows[i - 1]["manufacturer"]
            else None
        )
        next_v = (
            rows[i + 1]["wholesaleEst"]
            if i + 1 < len(rows) and "其他" not in rows[i + 1]["manufacturer"]
            else None
        )
        v = rows[i]["wholesaleEst"]
        if (
            v is None
            or (prev_v is not None and v > prev_v)
            or (next_v is not None and v < next_v)
        ):
            for sc in (1, 2):
                rt2 = rec_full(strips[i], sc)
                v2 = parse_val(rt2)
                if v2 is not None:
                    warnings.append(
                        f"Row {i} ({rows[i]['manufacturer']}) retried with full OCR (scale={sc}): "
                        f"{rows[i]['rawValue']!r} -> {rt2!r}"
                    )
                    rows[i]["wholesaleEst"] = v2
                    rows[i]["isEstimate"] = (
                        rows[i]["isEstimate"]
                        or ("预估" in rt2)
                        or ("万+" in rt2)
                        or ("预" in rt2)
                    )
                    rows[i]["rawValue"] = rt2
                    break

    return {"rows": rows, "warnings": warnings}


def main() -> None:
    payload = json.loads(sys.stdin.read())
    image_bytes = base64.b64decode(payload["imageBase64"])
    known_mfrs = set(payload.get("knownManufacturers", []))
    result = parse_chart(image_bytes, known_mfrs)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
