#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
《粵語小詞典》資料與音頻建置工具（合併自 build_data.py 與 build_audio_map.py）

常用指令（在專案根目錄執行）：
  py scripts/build.py export-csv                 # 將 粵語詞典.xlsx 轉為 Git 友善的 source/dictionary.csv
  py scripts/build.py data                       # 從 source/dictionary.csv（或 .xlsx）生成 data.js
  py scripts/build.py audio                      # 合併 raw_audio/ 為 CBR MP3 並切分生成 audio-map.js
  py scripts/build.py audio --letters Y X        # 僅重新切分指定字母，保留其餘字母已校對好的時間軸
  py scripts/build.py all                        # 依序執行 data 與 audio
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import shutil
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

# ==================== 路徑與預設常數 ====================
ROOT_DIR = Path(__file__).resolve().parent.parent

DEFAULT_CSV = ROOT_DIR / "source" / "dictionary.csv"
DEFAULT_XLSX_CANDIDATES = [
    ROOT_DIR / "source" / "dictionary.xlsx",
    ROOT_DIR / "粵語詞典.xlsx",
]
DEFAULT_DATA_JS = ROOT_DIR / "data.js"
DEFAULT_RAW_AUDIO_DIR = ROOT_DIR / "raw_audio"
DEFAULT_AUDIO_DIR = ROOT_DIR / "audio"
DEFAULT_AUDIO_MAP_JS = ROOT_DIR / "audio-map.js"

CSV_HEADERS = ["head", "sense", "pinyin", "def", "yue", "pth", "audio"]
HEADER_KEYWORDS = ("詞頭", "词头", "詞義", "词义", "拼音", "注音", "head", "pinyin")
SENSE_RE = re.compile(r"([①②③④⑤⑥⑦⑧⑨⑩]+)$")


# ==================== 共用工具 ====================
def clean_str(val) -> str:
    if val is None:
        return ""
    s = str(val).replace("\r\n", "\n").replace("\r", "\n").strip()
    return "" if s.lower() == "nan" else s


def extract_letter(pinyin: str, head: str) -> str:
    """依粵拼首個英文字母歸類 A–Z（自動將 ê/é/è/ē 視為 E、í 視為 I、ü 視為 U）。"""
    trans = str.maketrans("êÊéÉèÈēĒíÍüÜ", "eEeEeEeEiIuU")
    for source in (pinyin, head):
        s = clean_str(source).translate(trans)
        m = re.search(r"[A-Za-z]", s)
        if m:
            return m.group(0).upper()
    return "A"


def is_header_row(row: list[str]) -> bool:
    joined = "".join(row).lower()
    return any(k in joined for k in HEADER_KEYWORDS)


def resolve_source_table(explicit: str | None) -> Path:
    """優先順序：命令列指定路徑 > source/dictionary.csv > source/dictionary.xlsx > 粵語詞典.xlsx"""
    if explicit:
        p = Path(explicit)
        if not p.is_absolute():
            p = (Path.cwd() / p).resolve()
        if not p.exists():
            raise SystemExit(f"找不到指定的詞典來源檔：{p}")
        return p

    if DEFAULT_CSV.exists():
        return DEFAULT_CSV
    for candidate in DEFAULT_XLSX_CANDIDATES:
        if candidate.exists():
            return candidate
    raise SystemExit(
        "找不到詞典來源檔。請將詞表存為 source/dictionary.csv（或 .xlsx），"
        "或使用 --input 指定路徑。"
    )


def load_rows_from_xlsx(xlsx_path: Path) -> tuple[list[list[str]], str]:
    try:
        import openpyxl
    except ImportError as exc:
        raise SystemExit("讀取 .xlsx 需要 openpyxl，請先執行：pip install openpyxl") from exc

    wb = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)
    sheet_name = wb.sheetnames[0]
    ws = wb[sheet_name]
    raw_rows = [[clean_str(c) for c in row] for row in ws.iter_rows(values_only=True)]
    wb.close()

    if not raw_rows:
        return [], sheet_name
    data_rows = raw_rows[1:] if is_header_row(raw_rows[0]) else raw_rows
    return data_rows, sheet_name


def load_rows_from_csv(csv_path: Path) -> list[list[str]]:
    with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
        raw_rows = [[clean_str(c) for c in row] for row in csv.reader(f)]
    if not raw_rows:
        return []
    return raw_rows[1:] if is_header_row(raw_rows[0]) else raw_rows


def load_entries_from_data_js(path: Path) -> list[dict]:
    if not path.exists():
        raise SystemExit(f"找不到 {path}，請先執行：py scripts/build.py data")
    text = path.read_text(encoding="utf-8")
    start = text.find("[")
    end = text.rfind("]") + 1
    if start == -1 or end <= start:
        raise SystemExit(f"{path} 格式異常，無法解析 DICT_ENTRIES 陣列。")
    return json.loads(text[start:end])


def load_existing_audio_map(path: Path) -> tuple[dict[str, str], dict[str, str]]:
    """讀取現有 audio-map.js（供 --letters 局部更新時保留其餘已校對字母）。"""
    if not path.exists():
        return {}, {}
    text = path.read_text(encoding="utf-8")

    def extract_obj(var_name: str) -> dict[str, str]:
        m = re.search(rf"{re.escape(var_name)}\s*=\s*(\{{.*?\}});", text, re.S)
        return json.loads(m.group(1)) if m else {}

    try:
        return extract_obj("window.DICT_AUDIO_FILES"), extract_obj("window.DICT_AUDIO_TIMES")
    except json.JSONDecodeError:
        return {}, {}


# ==================== 子指令 1：export-csv（XLSX → UTF-8 CSV） ====================
def cmd_export_csv(args: argparse.Namespace) -> None:
    if args.input:
        xlsx_path = Path(args.input).resolve()
    else:
        xlsx_path = next((p for p in DEFAULT_XLSX_CANDIDATES if p.exists()), None)
        if not xlsx_path:
            raise SystemExit("找不到 .xlsx 檔案，請使用 --input 指定路徑。")

    out_csv = Path(args.output).resolve() if args.output else DEFAULT_CSV
    out_csv.parent.mkdir(parents=True, exist_ok=True)

    rows, sheet_name = load_rows_from_xlsx(xlsx_path)
    written = 0
    with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(CSV_HEADERS)
        for row in rows:
            cols = (row + [""] * 7)[:7]
            if not any(cols[:6]):
                continue
            writer.writerow(cols)
            written += 1

    print(f"匯出完成：{xlsx_path.name}（工作表：{sheet_name}）-> {out_csv}")
    print(f"共寫入 {written} 筆資料（UTF-8 with BOM，Excel 與 GitHub 皆可直接檢視）。")


# ==================== 子指令 2：data（CSV/XLSX → data.js） ====================
def build_entries(data_rows: list[list[str]]) -> tuple[list[dict], Counter, list[str]]:
    entries: list[dict] = []
    letter_seq: Counter = Counter()
    warnings: list[str] = []

    for row_idx, row in enumerate(data_rows, start=2):
        cols = (row + [""] * 7)[:7]
        head, sense_mark, pinyin, definition, yue_ex, pth_ex, audio_spec = cols

        if not any((head, pinyin, definition, yue_ex, pth_ex)):
            continue

        if not sense_mark and head:
            m = SENSE_RE.search(head)
            if m:
                sense_mark = m.group(1)
                head = head[: m.start()].strip()

        if not head:
            warnings.append(f"第 {row_idx} 列：缺少詞頭，已跳過。")
            continue

        if not definition:
            warnings.append(f"第 {row_idx} 列【{head}】：詞義為空，請確認。")

        letter = extract_letter(pinyin, head)
        letter_seq[letter] += 1
        entry = {
            "id": f"{letter}_{letter_seq[letter]:03d}",
            "letter": letter,
            "head": head,
            "pinyin": pinyin,
            "sense": sense_mark,
            "def": definition,
            "yue": yue_ex,
            "pth": pth_ex,
        }
        if audio_spec:
            entry["audio"] = audio_spec
        entries.append(entry)

    return entries, letter_seq, warnings


def cmd_build_data(args: argparse.Namespace) -> None:
    src_path = resolve_source_table(args.input)
    out_path = Path(args.output).resolve() if args.output else DEFAULT_DATA_JS

    ext = src_path.suffix.lower()
    if ext == ".csv":
        data_rows = load_rows_from_csv(src_path)
        src_desc = str(src_path)
    elif ext in (".xlsx", ".xlsm"):
        data_rows, sheet_name = load_rows_from_xlsx(src_path)
        src_desc = f"{src_path}（工作表：{sheet_name}）"
    else:
        raise SystemExit(f"不支援的詞典來源格式：{ext}（僅支援 .csv 或 .xlsx）")

    entries, letter_seq, warnings = build_entries(data_rows)

    js_body = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    header = (
        "// 本檔案由 scripts/build.py 自動生成（每列獨立詞條，不合併多義項）\n"
        "// 如需更新詞條，請編輯 source/dictionary.csv 後執行：py scripts/build.py data\n"
    )
    out_path.write_text(f"{header}window.DICT_ENTRIES={js_body};\n", encoding="utf-8")

    file_kb = out_path.stat().st_size / 1024
    print("詞典資料建置完成：")
    print(f"  來源檔案：{src_desc}")
    print(f"  輸出檔案：{out_path}（{file_kb:.1f} KB）")
    print(f"  獨立詞條：{len(entries)} 條")
    print("  字母分佈：" + " ".join(f"{k}:{letter_seq[k]}" for k in sorted(letter_seq)))

    if warnings:
        print(f"\n發現 {len(warnings)} 處提醒（最多顯示前 20 條）：")
        for w in warnings[:20]:
            print("  -", w)


# ==================== 子指令 3：audio（合併轉碼 + 靜音切分 → audio-map.js） ====================
def check_ffmpeg() -> None:
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise SystemExit(
            "找不到 ffmpeg 或 ffprobe，請先安裝 FFmpeg 並加入系統 PATH。\n"
            "Windows 可在 PowerShell 執行：winget install Gyan.FFmpeg"
        )


def merge_letter_audios(
    raw_dir: Path,
    out_dir: Path,
    force_remerge: bool,
    target_letters: set[str] | None,
) -> dict[str, str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    merged_files: dict[str, str] = {}

    # 若未保留 raw_audio/，直接掃描已存在的 audio/A.mp3 ~ Z.mp3
    if not raw_dir.is_dir():
        for mp3 in sorted(out_dir.glob("*.mp3")):
            lt = mp3.stem.upper()
            if len(lt) == 1 and "A" <= lt <= "Z":
                merged_files[lt] = f"{out_dir.name}/{lt}.mp3"
        if not merged_files:
            raise SystemExit(f"找不到 {raw_dir}/ 或已轉碼的 {out_dir}/*.mp3。")
        return merged_files

    buckets: dict[str, list[tuple[int, str, Path]]] = defaultdict(list)
    for mp3 in raw_dir.iterdir():
        if not mp3.is_file() or mp3.suffix.lower() != ".mp3":
            continue
        letter = mp3.name[0].upper()
        if not ("A" <= letter <= "Z"):
            continue
        m = re.search(r"(\d+)", mp3.name)
        page_num = int(m.group(1)) if m else 0
        buckets[letter].append((page_num, mp3.name, mp3))

    for letter, items in sorted(buckets.items()):
        items.sort(key=lambda x: (x[0], x[1].lower()))
        out_path = out_dir / f"{letter}.mp3"
        merged_files[letter] = f"{out_dir.name}/{letter}.mp3"

        if target_letters and letter not in target_letters:
            continue
        if out_path.exists() and not force_remerge:
            continue

        file_names = " + ".join(x[1] for x in items)
        print(f"正在轉碼合併 [{letter}] -> {out_path.name} ({file_names})")

        if len(items) == 1:
            cmd = [
                "ffmpeg", "-y", "-v", "error",
                "-i", str(items[0][2]),
                "-af", "aresample=22050,aformat=channel_layouts=mono",
                "-ac", "1", "-ar", "22050", "-b:a", "64k",
                str(out_path),
            ]
        else:
            inputs: list[str] = []
            filter_parts: list[str] = []
            concat_in: list[str] = []
            for idx, (_, _, p) in enumerate(items):
                inputs.extend(["-i", str(p)])
                filter_parts.append(f"[{idx}:a]aresample=22050,aformat=channel_layouts=mono[a{idx}]")
                concat_in.append(f"[a{idx}]")
            filter_complex = f"{';'.join(filter_parts)};{''.join(concat_in)}concat=n={len(items)}:v=0:a=1[out]"
            cmd = [
                "ffmpeg", "-y", "-v", "error",
                *inputs,
                "-filter_complex", filter_complex,
                "-map", "[out]",
                "-ac", "1", "-ar", "22050", "-b:a", "64k",
                str(out_path),
            ]

        subprocess.run(cmd, check=True)

    return merged_files


def get_duration(path: Path) -> float:
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]
    out = subprocess.check_output(cmd, text=True, encoding="utf-8", errors="ignore").strip()
    return float(out)


def detect_segments(
    path: Path,
    noise_db: str,
    min_silence: float,
    min_word: float,
    pad_start: float,
    pad_end: float,
) -> list[tuple[float, float]]:
    dur = get_duration(path)
    cmd = [
        "ffmpeg", "-i", str(path),
        "-af", f"silencedetect=noise={noise_db}:d={min_silence}",
        "-f", "null", "-",
    ]
    res = subprocess.run(cmd, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="ignore")

    silences: list[tuple[float, float]] = []
    s_start: float | None = None
    for line in res.stderr.splitlines():
        if "silence_start:" in line:
            m = re.search(r"silence_start:\s*([\d.]+)", line)
            if m:
                s_start = float(m.group(1))
        elif "silence_end:" in line:
            m = re.search(r"silence_end:\s*([\d.]+)", line)
            if m and s_start is not None:
                silences.append((s_start, float(m.group(1))))
                s_start = None
    if s_start is not None:
        silences.append((s_start, dur))

    segs: list[tuple[float, float]] = []
    cursor = 0.0
    for st, en in silences:
        if st - cursor >= min_word:
            segs.append((max(0.0, cursor - pad_start), min(dur, st + pad_end)))
        cursor = en
    if dur - cursor >= min_word:
        segs.append((max(0.0, cursor - pad_start), dur))
    return segs


def fmt_time(sec: float) -> str:
    total_cs = max(0, round(sec * 100))
    mins, cs = divmod(total_cs, 6000)
    return f"{mins}:{cs / 100:05.2f}"


def cmd_build_audio(args: argparse.Namespace) -> None:
    check_ffmpeg()
    data_js = Path(args.data_js).resolve() if args.data_js else DEFAULT_DATA_JS
    raw_dir = Path(args.raw_dir).resolve() if args.raw_dir else DEFAULT_RAW_AUDIO_DIR
    out_dir = Path(args.audio_dir).resolve() if args.audio_dir else DEFAULT_AUDIO_DIR
    out_map = Path(args.output).resolve() if args.output else DEFAULT_AUDIO_MAP_JS
    target_letters = {lt.upper() for lt in args.letters} if args.letters else None

    entries = load_entries_from_data_js(data_js)
    by_letter: dict[str, list[dict]] = defaultdict(list)
    for e in entries:
        lt = str(e.get("letter", "")).strip().upper()
        if lt:
            by_letter[lt].append(e)

    merged_files = merge_letter_audios(raw_dir, out_dir, args.force, target_letters)

    # 若指定 --letters，先保留既有 audio-map.js 的時間軸，僅覆寫指定字母
    existing_files, existing_times = load_existing_audio_map(out_map) if target_letters else ({}, {})
    final_files = {**existing_files, **merged_files}
    audio_times: dict[str, str] = dict(existing_times)

    perfect_cnt = 0
    checked_letters = 0

    print("\n" + "=" * 74)
    print(f"{'字母':<4} {'詞條總數':>8} {'有效詞段':>8} {'差值':>6}  {'報幕時長':>8}  {'首詞起點':>8}  狀態")
    print("-" * 74)

    for letter in sorted(by_letter):
        if target_letters and letter not in target_letters:
            continue
        checked_letters += 1
        items = by_letter[letter]
        mp3_path = out_dir / f"{letter}.mp3"

        if not mp3_path.exists():
            print(f"{letter:<4} {len(items):>8} {'缺檔':>8}")
            continue

        raw_segs = detect_segments(
            mp3_path,
            noise_db=args.noise_db,
            min_silence=args.min_silence,
            min_word=args.min_word,
            pad_start=args.pad_start,
            pad_end=args.pad_end,
        )

        if not args.no_skip_intro and raw_segs:
            intro_dur = f"{raw_segs[0][1] - raw_segs[0][0]:.2f}s"
            segs = raw_segs[1:]
        else:
            intro_dur = "-"
            segs = raw_segs

        diff = len(segs) - len(items)
        first_word_st = fmt_time(segs[0][0]) if segs else "-"
        status = "OK" if diff == 0 else "需排查"
        if diff == 0:
            perfect_cnt += 1

        print(
            f"{letter:<4} {len(items):>8} {len(segs):>8} {diff:>+6}  "
            f"{intro_dur:>8}  {first_word_st:>8}  {status}"
        )

        for entry in items:
            audio_times.pop(entry["id"], None)
        for entry, (st, en) in zip(items, segs):
            audio_times[entry["id"]] = f"{fmt_time(st)}|{fmt_time(en)}"

    print("=" * 74)
    print(f"統計：{perfect_cnt} / {checked_letters} 個字母段數完全吻合，累計寫入 {len(audio_times)} 條詞條時間軸。")

    files_json = json.dumps(dict(sorted(final_files.items())), ensure_ascii=False, indent=2)
    times_json = json.dumps(audio_times, ensure_ascii=False, indent=2)
    js_content = (
        "// 由 scripts/build.py 自動生成（1對1逐條對齊），可用 tools/aligner.html 微調\n"
        f"window.DICT_AUDIO_FILES = {files_json};\n\n"
        f"window.DICT_AUDIO_TIMES = {times_json};\n"
    )
    out_map.write_text(js_content, encoding="utf-8")
    print(f"已輸出：{out_map}")


# ==================== CLI 入口 ====================
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="《粵語小詞典》資料轉換與音頻時間軸建置工具"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_csv = sub.add_parser("export-csv", help="將 .xlsx 轉存為 Git 友善的 source/dictionary.csv")
    p_csv.add_argument("-i", "--input", help="來源 .xlsx 路徑（預設自動搜尋）")
    p_csv.add_argument("-o", "--output", help="輸出 .csv 路徑（預設 source/dictionary.csv）")
    p_csv.set_defaults(func=cmd_export_csv)

    p_data = sub.add_parser("data", help="從 source/dictionary.csv（或 .xlsx）生成 data.js")
    p_data.add_argument("-i", "--input", help="詞典來源檔（.csv 或 .xlsx）")
    p_data.add_argument("-o", "--output", help="輸出路徑（預設 data.js）")
    p_data.set_defaults(func=cmd_build_data)

    p_audio = sub.add_parser("audio", help="轉碼合併 raw_audio/ 並自動切分生成 audio-map.js")
    p_audio.add_argument("--data-js", help="詞典 data.js 路徑（預設 data.js）")
    p_audio.add_argument("--raw-dir", help="原始 MP3 目錄（預設 raw_audio/）")
    p_audio.add_argument("--audio-dir", help="輸出 CBR MP3 目錄（預設 audio/）")
    p_audio.add_argument("-o", "--output", help="輸出路徑（預設 audio-map.js）")
    p_audio.add_argument("--letters", nargs="+", help="只重跑指定字母（如 --letters Y Z），保留其餘字母")
    p_audio.add_argument("--force", action="store_true", help="強制重新合併轉碼 audio/*.mp3")
    p_audio.add_argument("--noise-db", default="-32dB", help="靜音分貝閾值（預設 -32dB）")
    p_audio.add_argument("--min-silence", type=float, default=0.45, help="最短靜音秒數（預設 0.45）")
    p_audio.add_argument("--min-word", type=float, default=0.18, help="最短詞段秒數（預設 0.18）")
    p_audio.add_argument("--pad-start", type=float, default=0.04, help="起音前緩衝秒數（預設 0.04）")
    p_audio.add_argument("--pad-end", type=float, default=0.06, help="尾音後緩衝秒數（預設 0.06）")
    p_audio.add_argument("--no-skip-intro", action="store_true", help="不跳過各字母開頭第一段字母讀音")
    p_audio.set_defaults(func=cmd_build_audio)

    p_all = sub.add_parser("all", help="依序執行 data 與 audio（以預設參數）")
    p_all.add_argument("-i", "--input", help="詞典來源檔（.csv 或 .xlsx）")
    p_all.add_argument("--force", action="store_true", help="強制重新合併轉碼 audio/*.mp3")
    p_all.set_defaults(func=cmd_all)

    return parser


def cmd_all(args: argparse.Namespace) -> None:
    cmd_build_data(argparse.Namespace(input=args.input, output=None))
    cmd_build_audio(
        argparse.Namespace(
            data_js=None,
            raw_dir=None,
            audio_dir=None,
            output=None,
            letters=None,
            force=args.force,
            noise_db="-32dB",
            min_silence=0.45,
            min_word=0.18,
            pad_start=0.04,
            pad_end=0.06,
            no_skip_intro=False,
        )
    )


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()