# -*- coding: utf-8 -*-
"""
班主任工作台 · 本地服务
- 单机运行，数据只存本机 工作台数据/data.json
- 默认端口 8323
"""
import os
import sys
import json
import time
import shutil
import threading
import subprocess
import traceback
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, unquote

APP_VERSION = "1.3.0"
PORT = 8323

FROZEN = getattr(sys, "frozen", False)
# 数据目录：exe 同级的「工作台数据」
BASE_DIR = os.path.dirname(os.path.abspath(sys.argv[0] if FROZEN else __file__))
# 静态资源目录：打包后从 _MEIPASS 读，开发时读源码目录
RES_DIR = getattr(sys, "_MEIPASS", BASE_DIR)
DATA_DIR = os.path.join(BASE_DIR, "工作台数据")
CLASS_DIR = os.path.join(DATA_DIR, "班级")
CLASS_INDEX = os.path.join(DATA_DIR, "classes.json")
CURRENT_FILE = os.path.join(DATA_DIR, "current.txt")
DATA_FILE = os.path.join(DATA_DIR, "data.json")   # 仅用于旧数据迁移
BACKUP_DIR = os.path.join(DATA_DIR, "backups")
LOG_FILE = os.path.join(DATA_DIR, "运行日志.txt")

DEFAULT_GLOBAL = {
    "settings": {
        "teacher": "张艺宁",
        "school": "新田县职业中专",
        "term": "2026年下期",
        "startDate": "2026-09-01",
        "skin": "s07",
        "motto": "一屋不扫，何以扫天下",
    },
    "timetable": {"periods": [], "cells": {}},
    "todos": [],
}

DEFAULT_PERIODS = [
    {"id": "p1", "label": "第1节", "time": "07:10"},
    {"id": "p2", "label": "第2节", "time": "08:30"},
    {"id": "p3", "label": "第3节", "time": "09:25"},
    {"id": "p4", "label": "第4节", "time": "10:35"},
    {"id": "p5", "label": "第5节", "time": "11:30"},
    {"id": "p6", "label": "第6节", "time": "14:30"},
    {"id": "p7", "label": "第7节", "time": "15:30"},
]
DEFAULT_GLOBAL["timetable"]["periods"] = [dict(x) for x in DEFAULT_PERIODS]
LIFE_EVENT_NAMES = ['长期与父母分离', '远距离搬家', '遭受自然灾害', '重大生活挫折',
                    '重大家庭变故', '父母感情破裂或离异', '家属重病或亡故', '其他']



LOCK = threading.Lock()

DEFAULT_SETTINGS = {
    "className": "环境2501",
    "teacher": "张艺宁",
    "school": "新田县职业中专",
    "term": "2026年下期",
    "startDate": "2026-09-01",
    "skin": "s07",
    "seatGroups": 6,
    "seatRows": 7,
}


def now_str():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def log(msg):
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write("[%s] %s\n" % (now_str(), msg))
    except Exception:
        pass


def empty_state(class_name="", class_id=""):
    return {
        "id": class_id,
        "students": [],
        "timetable": {"periods": [dict(x) for x in DEFAULT_PERIODS], "cells": {}},
        "attendance": [],
        "leaves": [],
        "violations": [],
        "talks": [],
        "scores": [],
        "visits": [],
        "meetings": [],
        "todos": [],
        "duties": {},
        "settings": dict(DEFAULT_SETTINGS, className=class_name),
        "version": APP_VERSION,
        "updatedAt": now_str(),
    }


def _write_bytes(path, data):
    """写文件（本机核心坑：直接 "w" 覆盖不会截断旧内容，会残留上次的尾巴 → JSON 变成两段）。

    做法：r+b 打开 → 从 0 写 → 显式 truncate(len) → fsync → 回读逐字节比对。
    失败就退到 wb + truncate，再不行才报错。绝不依赖 "w" 自动截断。
    """
    last_err = ""
    d = os.path.dirname(path) or "."
    try:
        os.makedirs(d, exist_ok=True)
    except Exception:
        pass

    def _same():
        try:
            with open(path, "rb") as f:
                return f.read() == data
        except Exception:
            return False

    # 方案 1：原地覆盖 + 显式截断（最可靠）
    for _ in range(3):
        try:
            if not os.path.exists(path):
                with open(path, "wb") as f:
                    pass
            with open(path, "r+b") as f:
                f.seek(0)
                f.write(data)
                f.flush()
                f.truncate(len(data))
                try:
                    os.fsync(f.fileno())
                except Exception:
                    pass
            try:
                os.truncate(path, len(data))
            except Exception:
                pass
            if _same():
                return True
            last_err = "r+b 回读不一致"
        except Exception as e:
            last_err = "%s: %s" % (type(e).__name__, e)
        time.sleep(0.04)

    # 方案 2：wb 覆盖 + 显式截断
    try:
        with open(path, "wb") as f:
            f.write(data)
            f.flush()
            try:
                os.fsync(f.fileno())
            except Exception:
                pass
        try:
            os.truncate(path, len(data))
        except Exception:
            pass
        if _same():
            return True
        last_err += " / wb 回读不一致"
    except Exception as e:
        last_err += " / wb: %s: %s" % (type(e).__name__, e)

    log("写入失败（%s）：%s" % (last_err, path))
    raise IOError("写入失败：%s（%s）" % (path, last_err))


def _salvage_json(text):
    """抢救被「尾部残留」写坏的 JSON：取第一个完整对象（Extra data 的典型症状）。"""
    dec = json.JSONDecoder()
    txt = text.lstrip("\ufeff \t\r\n")
    try:
        obj, _end = dec.raw_decode(txt)
        return obj
    except Exception:
        return None


def _read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            text = f.read()
    except Exception:
        return default
    try:
        return json.loads(text)
    except Exception:
        got = _salvage_json(text)
        if got is not None:
            log("JSON 尾部损坏，已抢救修复：" + path)
            try:
                _write_bytes(path, json.dumps(got, ensure_ascii=False, indent=1).encode("utf-8"))
            except Exception:
                pass
            return got
        log("JSON 无法解析（返回默认值）：" + path)
        return default


# ===================== 多班级存储（单文件） =====================
# 全库只用一个文件：工作台数据/数据.json
# 原因：本机环境对「新建文件」有限制，只允许覆盖已有文件（SOP §2.1），
#       所以所有写入都是「覆盖已有文件」，不创建任何新文件。
STORE_FILE = os.path.join(DATA_DIR, "数据.json")


def empty_class(class_name="", class_id=""):
    return {
        "settings": {
            "className": class_name,
            "seatGroups": 6,
            "seatRows": 7,
        },
        "students": [],
        "attendance": [],
        "leaves": [],
        "violations": [],
        "talks": [],
        "scores": [],
        "visits": [],
        "meetings": [],
        "duties": {},
        "psychInterviews": [],
        "psychWatch": [],
        "profiles": {},
    }


def default_doc():
    g = json.loads(json.dumps(DEFAULT_GLOBAL, ensure_ascii=False))
    return {
        "version": 2,
        "current": "c2501",
        "order": ["c2501", "c2601"],
        "names": {"c2501": "环境2501", "c2601": "环境2601"},
        "global": g,
        "classes": {
            "c2501": empty_class("环境2501", "c2501"),
            "c2601": empty_class("环境2601", "c2601"),
        },
    }


def _normalize_doc(doc):
    if not isinstance(doc, dict):
        doc = default_doc()
    doc.setdefault("version", 2)
    if not isinstance(doc.get("names"), dict):
        doc["names"] = {}
    if not isinstance(doc.get("classes"), dict) or not doc["classes"]:
        doc["classes"] = default_doc()["classes"]
    if not isinstance(doc.get("order"), list) or not doc["order"]:
        doc["order"] = list(doc["classes"].keys())
    # 顺序与班级表对齐
    doc["order"] = [c for c in doc["order"] if c in doc["classes"]]
    for cid in doc["classes"]:
        if cid not in doc["order"]:
            doc["order"].append(cid)
        doc["names"].setdefault(cid, (doc["classes"][cid].get("settings") or {}).get("className") or cid)
        cls = doc["classes"][cid]
        base = empty_class()
        for k, v in base.items():
            cls.setdefault(k, v)
        cls["settings"].setdefault("seatGroups", 6)
        cls["settings"].setdefault("seatRows", 7)
        cls["settings"]["className"] = doc["names"][cid]
    g = doc.get("global") or {}
    if not isinstance(g, dict):
        g = {}
    base_g = json.loads(json.dumps(DEFAULT_GLOBAL, ensure_ascii=False))
    for k, v in base_g.items():
        if k not in g or g[k] is None:
            g[k] = v
    for k, v in base_g["settings"].items():
        g["settings"].setdefault(k, v)
    tt = g.get("timetable")
    if not isinstance(tt, dict) or not isinstance(tt.get("periods"), list) or not isinstance(tt.get("cells"), dict):
        g["timetable"] = base_g["timetable"]
    doc["global"] = g
    if doc.get("current") not in doc["classes"]:
        doc["current"] = doc["order"][0]
    return doc


def load_doc():
    if not os.path.exists(STORE_FILE):
        # 首次运行：如果旧版单班级 data.json 在，迁移它
        doc = default_doc()
        legacy = _read_json(DATA_FILE, None) if os.path.exists(DATA_FILE) else None
        if isinstance(legacy, dict) and legacy.get("students"):
            cls = empty_class((legacy.get("settings") or {}).get("className") or "环境2501", "c2501")
            for k in ("students", "attendance", "leaves", "violations", "talks",
                      "scores", "visits", "meetings", "duties",
                      "psychInterviews", "psychWatch", "profiles"):
                if k in legacy:
                    cls[k] = legacy[k]
            doc["classes"]["c2501"] = cls
            doc["names"]["c2501"] = cls["settings"]["className"]
            tt = legacy.get("timetable")
            if isinstance(tt, dict) and tt and "cells" not in tt:
                cells = {}
                for k, v in tt.items():
                    try:
                        day, pno = k.split("-")
                        cells["%s-p%s" % (day, pno)] = v
                    except Exception:
                        continue
                doc["global"]["timetable"]["cells"] = cells
            if isinstance(legacy.get("todos"), list):
                doc["global"]["todos"] = legacy["todos"]
        _write_bytes(STORE_FILE, json.dumps(doc, ensure_ascii=False, indent=1).encode("utf-8"))
        return doc
    raw = _read_json(STORE_FILE, None)
    return _normalize_doc(raw)


def save_doc(doc):
    doc = _normalize_doc(doc)
    data = json.dumps(doc, ensure_ascii=False, indent=1).encode("utf-8")
    # 覆盖前先留一份（文件已存在才留，失败不影响主流程）
    try:
        if os.path.exists(STORE_FILE):
            os.makedirs(BACKUP_DIR, exist_ok=True)
            stamp = time.strftime("%Y%m%d_%H%M%S") + "_%03d" % (int(time.time() * 1000) % 1000)
            bpath = os.path.join(BACKUP_DIR, "data_%s.json" % stamp)
            with open(bpath, "wb") as bf:
                with open(STORE_FILE, "rb") as sf:
                    bf.write(sf.read())
            olds = sorted(os.listdir(BACKUP_DIR))
            for oldf in olds[:-40]:
                try:
                    os.remove(os.path.join(BACKUP_DIR, oldf))
                except Exception:
                    pass
    except Exception:
        pass
    _write_bytes(STORE_FILE, data)
    return True


def build_state():
    doc = load_doc()
    cid = doc["current"]
    cls = doc["classes"][cid]
    g = doc["global"]

    settings = dict(g["settings"])
    settings.update(cls.get("settings") or {})
    settings["className"] = doc["names"].get(cid) or settings.get("className") or ""

    st = dict(cls)
    st["settings"] = settings
    st["timetable"] = g["timetable"]
    st["todos"] = g["todos"]
    st["currentClass"] = cid
    st["classes"] = [
        {
            "id": c,
            "name": doc["names"].get(c, c),
            "students": len((doc["classes"].get(c) or {}).get("students") or []),
            "attendance": len((doc["classes"].get(c) or {}).get("attendance") or []),
        }
        for c in doc["order"]
    ]
    st["version"] = APP_VERSION
    return st


def apply_state(body):
    doc = load_doc()
    st = body or {}

    # 班级重命名（前端可能回传 classes 列表）
    for c in (st.get("classes") or []):
        if isinstance(c, dict) and c.get("id") in doc["classes"] and c.get("name"):
            nm = str(c["name"]).strip()
            if nm:
                doc["names"][c["id"]] = nm
                doc["classes"][c["id"]]["settings"]["className"] = nm

    cid = st.get("currentClass") or doc["current"]
    if cid not in doc["classes"]:
        cid = doc["order"][0]
    doc["current"] = cid

    g = doc["global"]
    if isinstance(st.get("timetable"), dict):
        tt = st["timetable"]
        if isinstance(tt.get("periods"), list) and isinstance(tt.get("cells"), dict):
            g["timetable"] = {"periods": tt["periods"], "cells": tt["cells"]}
    if isinstance(st.get("todos"), list):
        g["todos"] = st["todos"]
    if isinstance(st.get("settings"), dict):
        for k in ("teacher", "school", "term", "startDate", "skin", "motto"):
            if k in st["settings"]:
                g["settings"][k] = st["settings"][k]

    cls = doc["classes"][cid]
    for k in ("students", "attendance", "leaves", "violations", "talks",
              "scores", "visits", "meetings", "duties",
              "psychInterviews", "psychWatch", "profiles"):
        if k in st and (isinstance(st[k], list) or isinstance(st[k], dict)):
            cls[k] = st[k]
    if isinstance(st.get("settings"), dict):
        for k in ("className", "seatGroups", "seatRows"):
            if k in st["settings"]:
                cls["settings"][k] = st["settings"][k]
        nm = (cls["settings"].get("className") or "").strip()
        if nm:
            doc["names"][cid] = nm

    save_doc(doc)
    return {"ok": True, "classId": cid, "at": now_str()}


def switch_class(cid):
    doc = load_doc()
    if cid not in doc["classes"]:
        return None
    doc["current"] = cid
    save_doc(doc)
    return build_state()


def create_class(name):
    doc = load_doc()
    name = (name or "").strip() or "新班级"
    if name in [doc["names"].get(c) for c in doc["order"]]:
        return None, "已存在同名班级"
    cid = "c" + time.strftime("%Y%m%d%H%M%S")
    while cid in doc["classes"]:
        cid += "x"
    doc["classes"][cid] = empty_class(name, cid)
    # 新班级沿用当前的座位行列设置
    cur = doc["classes"].get(doc["current"]) or {}
    doc["classes"][cid]["settings"]["seatGroups"] = (cur.get("settings") or {}).get("seatGroups", 6)
    doc["classes"][cid]["settings"]["seatRows"] = (cur.get("settings") or {}).get("seatRows", 7)
    doc["names"][cid] = name
    doc["order"].append(cid)
    doc["current"] = cid
    save_doc(doc)
    return cid, None


def rename_class(cid, name):
    doc = load_doc()
    name = (name or "").strip()
    if not name:
        return "名称不能为空"
    if cid not in doc["classes"]:
        return "班级不存在"
    doc["names"][cid] = name
    doc["classes"][cid]["settings"]["className"] = name
    save_doc(doc)
    return None


def delete_class(cid):
    doc = load_doc()
    if len(doc["classes"]) <= 1:
        return "至少保留一个班级"
    if cid not in doc["classes"]:
        return "班级不存在"
    del doc["classes"][cid]
    doc["order"] = [c for c in doc["order"] if c != cid]
    if doc.get("current") == cid:
        doc["current"] = doc["order"][0]
    save_doc(doc)
    return None


def copy_class(src, name):
    doc = load_doc()
    if src not in doc["classes"]:
        return None, "班级不存在"
    name = (name or "").strip() or (doc["names"].get(src, "班级") + " 副本")
    cid = "c" + time.strftime("%Y%m%d%H%M%S")
    while cid in doc["classes"]:
        cid += "x"
    base = doc["classes"][src]
    newc = empty_class(name, cid)
    newc["settings"]["seatGroups"] = (base.get("settings") or {}).get("seatGroups", 6)
    newc["settings"]["seatRows"] = (base.get("settings") or {}).get("seatRows", 7)
    doc["classes"][cid] = newc
    doc["names"][cid] = name
    doc["order"].append(cid)
    doc["current"] = cid
    save_doc(doc)
    return cid, None


def downloads_dir():
    d = os.path.join(os.path.expanduser("~"), "Downloads")
    if not os.path.isdir(d):
        d = os.path.join("D:\\Users", os.environ.get("USERNAME", ""), "Downloads")
    if not os.path.isdir(d):
        d = DATA_DIR
    return d


def _student_map(st):
    return {s["id"]: s for s in st.get("students", [])}


def export_roster(st, path):
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment, PatternFill, Border, Side
    wb = Workbook()
    ws = wb.active
    ws.title = "学生花名册"
    heads = ["序号", "姓名", "性别", "身份证号", "本人电话", "监护人", "监护人电话",
             "关系", "住宿", "家庭住址", "标签", "备注"]
    ws.append(["%s班学生花名册" % st["settings"].get("className", "")])
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(heads))
    ws.cell(row=1, column=1).font = Font(size=15, bold=True)
    ws.cell(row=1, column=1).alignment = Alignment(horizontal="center")
    ws.append(heads)
    thin = Side(style="thin", color="BFBFBF")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for c in ws[2]:
        c.font = Font(bold=True)
        c.fill = PatternFill("solid", fgColor="E8EDF2")
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = border
    for i, s in enumerate(sorted(st["students"], key=lambda x: x.get("no") or 0), 1):
        ws.append([
            i, s.get("name", ""), s.get("gender", ""), s.get("idcard", ""),
            s.get("phone", ""), s.get("guardian", ""), s.get("guardianPhone", ""),
            s.get("relation", ""), "住宿" if s.get("boarding") else "走读",
            s.get("address", ""), "、".join(s.get("tags") or []), s.get("note", ""),
        ])
    widths = [6, 10, 6, 22, 15, 12, 15, 8, 8, 34, 18, 20]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[chr(64 + i)].width = w
    for row in ws.iter_rows(min_row=3, max_row=ws.max_row):
        for c in row:
            c.border = border
            c.alignment = Alignment(vertical="center")
    wb.save(path)


def export_attendance(st, path, month="", start="", end=""):
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment, PatternFill, Border, Side
    recs = st.get("attendance", [])
    if start or end:
        recs = [r for r in recs if (not start or r["date"] >= start) and (not end or r["date"] <= end)]
    elif month:
        recs = [r for r in recs if str(r.get("date", "")).startswith(month)]
    types = ["迟到", "早退", "旷课", "事假", "病假", "请假"]
    stats = {}
    for r in recs:
        sid = r.get("studentId")
        stats.setdefault(sid, {t: 0 for t in types})
        t = r.get("type")
        if t in stats[sid]:
            stats[sid][t] += 1
    wb = Workbook()
    ws = wb.active
    ws.title = "出勤统计"
    title = "%s班学生出勤统计" % st["settings"].get("className", "")
    if month:
        title += "（%s）" % month
    ws.append([title])
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=3 + len(types))
    ws.cell(row=1, column=1).font = Font(size=15, bold=True)
    ws.cell(row=1, column=1).alignment = Alignment(horizontal="center")
    ws.append(["序号", "姓名", "性别"] + types + ["合计"])
    thin = Side(style="thin", color="BFBFBF")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for c in ws[2]:
        c.font = Font(bold=True)
        c.fill = PatternFill("solid", fgColor="E8EDF2")
        c.alignment = Alignment(horizontal="center")
        c.border = border
    for i, s in enumerate(sorted(st["students"], key=lambda x: x.get("no") or 0), 1):
        row = [i, s.get("name", ""), s.get("gender", "")]
        total = 0
        for t in types:
            v = stats.get(s["id"], {}).get(t, 0)
            row.append(v if v else "")
            total += v
        row.append(total if total else "")
        ws.append(row)
    ws.column_dimensions["A"].width = 6
    ws.column_dimensions["B"].width = 11
    ws.column_dimensions["C"].width = 6
    for col in "DEFGHI":
        ws.column_dimensions[col].width = 9
    for row in ws.iter_rows(min_row=3, max_row=ws.max_row):
        for c in row:
            c.border = border
            c.alignment = Alignment(horizontal="center", vertical="center")
    wb.save(path)


def export_ledger(st, path, month=""):
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
    stm = _student_map(st)
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "宋体"
    style.font.size = Pt(10.5)
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

    def H(text, size=16):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run(text)
        r.font.size = Pt(size)
        r.font.bold = True
        r.font.name = "黑体"
        r.element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

    def H2(text):
        p = doc.add_paragraph()
        r = p.add_run(text)
        r.font.size = Pt(12)
        r.font.bold = True

    cls = st["settings"].get("className", "")
    teacher = st["settings"].get("teacher", "")
    term = st["settings"].get("term", "")
    H("%s班主任工作手册" % cls)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run("%s   班主任：%s" % (term, teacher))

    def table(heads, rows):
        t = doc.add_table(rows=1, cols=len(heads))
        t.style = "Table Grid"
        for i, h in enumerate(heads):
            cell = t.rows[0].cells[i]
            cell.text = ""
            r = cell.paragraphs[0].add_run(h)
            r.font.bold = True
            r.font.size = Pt(9)
            cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
        for row in rows:
            cells = t.add_row().cells
            for i, v in enumerate(row):
                cells[i].text = ""
                r = cells[i].paragraphs[0].add_run(str(v))
                r.font.size = Pt(9)
                cells[i].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
        return t

    doc.add_paragraph()
    H2("一、班级概况")
    tot = len(st["students"])
    boys = sum(1 for s in st["students"] if s.get("gender") == "男")
    girls = sum(1 for s in st["students"] if s.get("gender") == "女")
    unknown = tot - boys - girls
    desc = "班级：%s    学生总数：%d 人（男 %d 人，女 %d 人" % (cls, tot, boys, girls)
    if unknown:
        desc += "，性别未填 %d 人" % unknown
    doc.add_paragraph(desc + "）")

    doc.add_paragraph()
    H2("二、学生出勤情况" + ("（%s）" % month if month else ""))
    recs = st.get("attendance", [])
    if month:
        recs = [r for r in recs if str(r.get("date", "")).startswith(month)]
    types = ["迟到", "早退", "旷课", "事假", "病假", "请假"]
    stats = {}
    for r in recs:
        stats.setdefault(r.get("studentId"), {})
        t2 = r.get("type")
        stats[r.get("studentId")][t2] = stats[r.get("studentId")].get(t2, 0) + 1
    rows = []
    for s in sorted(st["students"], key=lambda x: x.get("no") or 0):
        d = stats.get(s["id"], {})
        if sum(d.values()) == 0:
            continue
        rows.append([s.get("name", "")] + [d.get(t2, "") for t2 in types] + [sum(d.values())])
    if rows:
        table(["姓名"] + types + ["合计"], rows)
    else:
        doc.add_paragraph("本月无考勤异常记录。")

    doc.add_paragraph()
    H2("三、谈心谈话记录")
    talks = st.get("talks", [])
    if talks:
        rows = []
        for t in sorted(talks, key=lambda x: x.get("date", "")):
            s = stm.get(t.get("studentId"), {})
            rows.append([t.get("date", ""), s.get("name", ""), t.get("type", ""),
                         (t.get("content", "") or "")[:60], (t.get("result", "") or "")[:40]])
        table(["日期", "学生", "类型", "谈话内容", "处理结果"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    H2("四、家校联系记录")
    visits = st.get("visits", [])
    if visits:
        rows = []
        for v in sorted(visits, key=lambda x: x.get("date", "")):
            s = stm.get(v.get("studentId"), {})
            rows.append([v.get("date", ""), s.get("name", ""), v.get("type", ""),
                         (v.get("content", "") or "")[:60], (v.get("result", "") or "")[:40]])
        table(["日期", "学生", "方式", "沟通内容", "结果"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    H2("五、班会及班级活动")
    meetings = st.get("meetings", [])
    if meetings:
        rows = [[m.get("date", ""), m.get("title", ""), (m.get("content", "") or "")[:70]]
                for m in sorted(meetings, key=lambda x: x.get("date", ""))]
        table(["日期", "主题", "主要内容"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    H2("六、个体访谈记录")
    pis = st.get("psychInterviews", [])
    if month:
        pis = [x for x in pis if str(x.get("date", "")).startswith(month)]
    if pis:
        rows = []
        for x in sorted(pis, key=lambda a: a.get("date", "")):
            s2 = stm.get(x.get("studentId"), {})
            rows.append([x.get("date", ""), s2.get("name", ""), x.get("reason", ""),
                         (x.get("content", "") or "")[:50], x.get("follow", "")])
        table(["日期", "学生", "事由", "访谈内容", "后续"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    H2("七、重点关注名单")
    ws = st.get("psychWatch", [])
    if ws:
        lvname = {"red": "红色", "yellow": "黄色", "green": "绿色"}
        rows = []
        for w in ws:
            s3 = stm.get(w.get("studentId"), {})
            rows.append([lvname.get(w.get("level"), "黄色"), s3.get("name", ""),
                         w.get("reason", ""), w.get("nextDate", "")])
        table(["级别", "学生", "关注原因", "下次访谈"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    H2("八、德育量化积分")
    scores = st.get("scores", [])
    if scores:
        agg = {}
        for r in scores:
            agg[r.get("studentId")] = agg.get(r.get("studentId"), 0) + int(r.get("delta") or 0)
        rows = []
        for s in sorted(st["students"], key=lambda x: agg.get(x["id"], 0), reverse=True):
            if s["id"] in agg:
                rows.append([s.get("name", ""), s.get("gender", ""), agg[s["id"]]])
        table(["姓名", "性别", "累计得分"], rows)
    else:
        doc.add_paragraph("暂无记录。")

    doc.add_paragraph()
    doc.add_paragraph("班主任签字：______________          日期：____年____月____日")
    doc.save(path)


def export_seat(st, path):
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.oxml.ns import qn
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "宋体"
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("%s班座次表" % st["settings"].get("className", ""))
    r.font.size = Pt(18)
    r.font.bold = True
    r.font.name = "黑体"
    r.element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run("讲    台").font.size = Pt(12)

    groups = int((st.get("settings") or {}).get("seatGroups") or 6)
    rows = int((st.get("settings") or {}).get("seatRows") or 7)
    by = {}
    for s in st["students"]:
        sea = s.get("seat") or {}
        if sea.get("group") and sea.get("row"):
            by[(int(sea["group"]), int(sea["row"]))] = s.get("name", "")
    tb = doc.add_table(rows=rows, cols=groups)
    tb.style = "Table Grid"
    tb.alignment = WD_TABLE_ALIGNMENT.CENTER
    for r_i in range(rows):
        for c_i in range(groups):
            cell = tb.cell(r_i, c_i)
            cell.text = ""
            run = cell.paragraphs[0].add_run(by.get((c_i + 1, r_i + 1), ""))
            run.font.size = Pt(10)
            cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    doc.save(path)


def export_profile(st, path, student_id=""):
    """学生情况册（单生 Word）"""
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn

    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "宋体"
    style.font.size = Pt(10.5)
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

    def H(text, size=14):
        p = doc.add_paragraph()
        r = p.add_run(text)
        r.font.size = Pt(size)
        r.font.bold = True
        r.font.name = "黑体"
        r.element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

    def K(label, value):
        p = doc.add_paragraph()
        r1 = p.add_run(label + "：")
        r1.font.bold = True
        r1.font.size = Pt(10.5)
        r2 = p.add_run(str(value or "—"))
        r2.font.size = Pt(10.5)

    stm = {s["id"]: s for s in st.get("students", [])}
    sid = student_id
    if not sid:
        # 没指定就全部导出
        for i, s in enumerate(sorted(st.get("students", []), key=lambda x: x.get("no") or 0)):
            if i:
                doc.add_page_break()
            _profile_page(doc, st, s, (st.get("profiles") or {}).get(s["id"]) or {}, H, K)
        doc.save(path)
        return

    s = stm.get(sid)
    if not s:
        raise ValueError("学生不存在")
    _profile_page(doc, st, s, (st.get("profiles") or {}).get(sid) or {}, H, K)
    doc.save(path)


def _profile_page(doc, st, s, p, H, K):
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    import time as _t

    p0 = doc.add_paragraph()
    p0.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p0.add_run("%s班 · 学生情况册" % st["settings"].get("className", ""))
    r.font.size = Pt(16)
    r.font.bold = True

    H("一、基本信息")
    K("姓名", s.get("name"))
    K("性别", s.get("gender"))
    K("学号", s.get("no"))
    K("民族", p.get("nation"))
    K("籍贯", p.get("birthplace"))
    K("就读方式", p.get("studyMode"))
    K("兴趣特长", p.get("hobby"))
    K("休学经历", p.get("suspend"))
    K("躯体健康状况", p.get("health"))
    K("躯体类疾病史", p.get("bodyDisease"))
    K("具体说明", p.get("bodyDiseaseDesc"))

    H("二、家庭情况")
    K("家庭结构", p.get("familyStructure"))
    K("父母关系", p.get("parentsRelation"))
    K("家庭气氛", p.get("familyAtmosphere"))
    K("管教态度", p.get("discipline"))
    K("养育方式", p.get("parenting"))
    K("亲子关系", p.get("parentChild"))
    K("对家庭喜爱程度", p.get("familyLike"))
    K("监护人", s.get("guardian"))
    K("监护人电话", s.get("guardianPhone"))
    K("家庭住址", s.get("address"))

    H("三、成长中的重要经历")
    ev = p.get("lifeEvents") or {}
    if ev:
        for i in sorted(ev.keys(), key=lambda x: int(x)):
            e = ev[i] or {}
            idx = int(i)
            nm = LIFE_EVENT_NAMES[idx] if 0 <= idx < len(LIFE_EVENT_NAMES) else ("经历 " + str(idx + 1))
            K(nm, (e.get("desc") or "") + ("（" + e["date"] + "）" if e.get("date") else ""))
    else:
        K("记录", "无")

    H("四、班主任观察")
    p2 = doc.add_paragraph()
    p2.add_run(p.get("observe") or "—")

    doc.add_paragraph()
    p3 = doc.add_paragraph("班主任签字：______________          日期：____年____月____日")


def export_duty(st, path):
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "宋体"
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("%s班值日轮值表" % st["settings"].get("className", ""))
    r.font.size = Pt(18)
    r.font.bold = True
    r.font.name = "黑体"
    r.element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

    duties = st.get("duties") or {}
    groups = int((st.get("settings") or {}).get("seatGroups") or 6)
    tb = doc.add_table(rows=1, cols=3)
    tb.style = "Table Grid"
    heads = ["值日组", "成员", "负责人"]
    for i, h in enumerate(heads):
        cell = tb.rows[0].cells[i]
        cell.text = ""
        rr = cell.paragraphs[0].add_run(h)
        rr.font.bold = True
        rr.font.size = Pt(10)
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    for g in range(1, groups + 1):
        mem = duties.get(str(g)) or []
        cells = tb.add_row().cells
        vals = ["第 %d 组" % g, "、".join(mem) if mem else "", mem[0] if mem else ""]
        for i, v in enumerate(vals):
            cells[i].text = ""
            rr = cells[i].paragraphs[0].add_run(v)
            rr.font.size = Pt(10)
            cells[i].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER

    doc.add_paragraph()
    doc.add_paragraph("本周轮值安排：")
    days = ["周一", "周二", "周三", "周四", "周五"]
    tb2 = doc.add_table(rows=1, cols=6)
    tb2.style = "Table Grid"
    heads2 = ["", "周一", "周二", "周三", "周四", "周五"]
    for i, h in enumerate(heads2):
        cell = tb2.rows[0].cells[i]
        cell.text = ""
        rr = cell.paragraphs[0].add_run(h)
        rr.font.bold = True
        rr.font.size = Pt(10)
    for label, idx in (("值日组", 0), ("成员", 1)):
        cells = tb2.add_row().cells
        cells[0].text = label
        for i in range(5):
            v = ""
            if idx == 0:
                v = "第 %d 组" % ((i % groups) + 1)
            else:
                v = "、".join(duties.get(str((i % groups) + 1)) or [])
            cells[i + 1].text = ""
            rr = cells[i + 1].paragraphs[0].add_run(v)
            rr.font.size = Pt(9)
            cells[i + 1].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    doc.save(path)


def export_timetable(st, path):
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.oxml.ns import qn
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "宋体"
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("我的周课表")
    r.font.size = Pt(18)
    r.font.bold = True
    r.font.name = "黑体"
    r.element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

    tt = st.get("timetable") or {}
    periods = tt.get("periods") or []
    cells = tt.get("cells") or {}
    if not periods:
        periods = [dict(x) for x in DEFAULT_PERIODS]
    day_names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    tb = doc.add_table(rows=len(periods) + 1, cols=8)
    tb.style = "Table Grid"
    tb.alignment = WD_TABLE_ALIGNMENT.CENTER
    heads = ["节次"] + day_names
    for i, d in enumerate(heads):
        cell = tb.cell(0, i)
        cell.text = ""
        rr = cell.paragraphs[0].add_run(d)
        rr.font.bold = True
        rr.font.size = Pt(10)
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    for p_i, per in enumerate(periods, 1):
        cell = tb.cell(p_i, 0)
        cell.text = ""
        lab = per.get("label") or ("第%d节" % p_i)
        tm = per.get("time") or ""
        rr = cell.paragraphs[0].add_run(lab + (("\n" + tm) if tm else ""))
        rr.font.size = Pt(9)
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
        for d_i in range(1, 8):
            v = cells.get("%d-%s" % (d_i, per.get("id"))) or ""
            cell = tb.cell(p_i, d_i)
            cell.text = ""
            rr = cell.paragraphs[0].add_run(v)
            rr.font.size = Pt(9)
            cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    doc.save(path)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=RES_DIR, **kw)

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_GET(self):
        u = urlparse(self.path)
        path = unquote(u.path)
        try:
            if path == "/api/state":
                with LOCK:
                    return self._json(build_state())
            if path == "/api/version":
                return self._json({"version": APP_VERSION, "dataDir": DATA_DIR,
                                   "frozen": bool(FROZEN), "baseDir": BASE_DIR,
                                   "repo": "Limiluna/banzhuren-workbench"})
            if path == "/api/backups":
                try:
                    os.makedirs(BACKUP_DIR, exist_ok=True)
                except Exception:
                    pass
                files = []
                if os.path.isdir(BACKUP_DIR):
                    files = sorted(os.listdir(BACKUP_DIR), reverse=True)[:40]
                return self._json({"files": files})
            if path == "/":
                self.path = "/index.html"
            return super().do_GET()
        except BrokenPipeError:
            pass
        except Exception:
            log("GET 出错 %s：%s" % (path, traceback.format_exc()))
            try:
                self._json({"ok": False, "error": traceback.format_exc()}, 500)
            except Exception:
                pass

    def do_POST(self):
        u = urlparse(self.path)
        path = unquote(u.path)
        try:
            body = self._body()
            if path == "/api/save":
                with LOCK:
                    r = apply_state(body.get("state") or {})
                return self._json(r)
            if path == "/api/switch-class":
                cid = (body.get("classId") or "").strip()
                with LOCK:
                    st = switch_class(cid)
                if st is None:
                    return self._json({"ok": False, "error": "班级不存在"}, 404)
                return self._json({"ok": True, "state": st})
            if path == "/api/class/create":
                with LOCK:
                    cid, err = create_class(body.get("name") or "")
                if err:
                    return self._json({"ok": False, "error": err}, 400)
                return self._json({"ok": True, "classId": cid, "state": build_state()})
            if path == "/api/class/rename":
                with LOCK:
                    err = rename_class((body.get("classId") or "").strip(), body.get("name") or "")
                if err:
                    return self._json({"ok": False, "error": err}, 400)
                return self._json({"ok": True})
            if path == "/api/class/delete":
                with LOCK:
                    err = delete_class((body.get("classId") or "").strip())
                if err:
                    return self._json({"ok": False, "error": err}, 400)
                return self._json({"ok": True, "state": build_state()})
            if path == "/api/class/copy":
                with LOCK:
                    cid, err = copy_class((body.get("classId") or "").strip(), body.get("name") or "")
                if err:
                    return self._json({"ok": False, "error": err}, 400)
                return self._json({"ok": True, "classId": cid, "state": build_state()})
            if path == "/api/export":
                return self._export(body)
            if path == "/api/backup":
                try:
                    with LOCK:
                        doc = load_doc()
                        stamp = time.strftime("%Y%m%d_%H%M%S")
                        name = "manual_%s.json" % stamp
                        fn = os.path.join(BACKUP_DIR, name)
                        os.makedirs(BACKUP_DIR, exist_ok=True)
                        _write_bytes(fn, json.dumps(doc, ensure_ascii=False, indent=1).encode("utf-8"))
                    return self._json({"ok": True, "file": name})
                except Exception:
                    log("手动备份失败：" + traceback.format_exc())
                    return self._json({"ok": False, "error": "备份目录不可写（不影响正常使用）"}, 200)
            if path == "/api/restore":
                fn = body.get("file", "")
                src = os.path.join(BACKUP_DIR, os.path.basename(fn))
                if not os.path.exists(src):
                    return self._json({"ok": False, "error": "备份文件不存在"}, 404)
                with LOCK:
                    with open(src, "r", encoding="utf-8") as f:
                        got = json.load(f)
                    if isinstance(got, dict) and "classes" in got:
                        save_doc(got)
                    else:
                        # 单个班级的旧备份 → 覆盖当前班级
                        doc = load_doc()
                        cid = doc["current"]
                        cls = empty_class(doc["names"].get(cid, ""), cid)
                        for k in ("settings", "students", "attendance", "leaves", "violations",
                                  "talks", "scores", "visits", "meetings", "duties"):
                            if k in got:
                                cls[k] = got[k]
                        doc["classes"][cid] = cls
                        save_doc(doc)
                return self._json({"ok": True})
            if path == "/api/open-folder":
                target = body.get("dir") or downloads_dir()
                try:
                    if sys.platform.startswith("win"):
                        os.startfile(target)
                    else:
                        subprocess.Popen(["open", target])
                except Exception:
                    pass
                return self._json({"ok": True, "dir": target})
            if path == "/api/update/check":
                import update as _upd
                r = _upd.check(_upd.REPO, APP_VERSION)
                return self._json(r)

            if path == "/api/update/download":
                import update as _upd
                asset = body.get("asset") or {}
                if not asset.get("url") and not asset.get("api_url"):
                    return self._json({"ok": False, "error": "没有可下载的安装包"}, 400)
                try:
                    dst, size = _upd.download(asset, os.path.join(DATA_DIR, "更新缓存"))
                    return self._json({"ok": True, "path": dst, "size": size})
                except Exception as e:
                    return self._json({"ok": False, "error": str(e)}, 500)

            if path == "/api/update/apply":
                import update as _upd
                src = body.get("path") or ""
                if not src or not os.path.exists(src):
                    return self._json({"ok": False, "error": "找不到下载好的安装包"}, 400)
                try:
                    _upd.apply_install(src, BASE_DIR)
                except Exception as e:
                    return self._json({"ok": False, "error": str(e)}, 500)
                threading.Thread(target=lambda: (time.sleep(1.2), os._exit(0)), daemon=True).start()
                return self._json({"ok": True, "message": "程序即将关闭并自动安装新版，数据不会丢失"})

            if path == "/api/update/open-page":
                try:
                    subprocess.Popen(["cmd", "/c", "start", "", body.get("url") or
                                      "https://github.com/Limiluna/banzhuren-workbench/releases"],
                                     creationflags=0x08000000)
                except Exception:
                    pass
                return self._json({"ok": True})

            if path == "/api/quit":
                threading.Thread(target=lambda: (time.sleep(0.4), os._exit(0)), daemon=True).start()
                return self._json({"ok": True})
            return self._json({"ok": False, "error": "unknown api"}, 404)
        except BrokenPipeError:
            pass
        except Exception:
            log("POST 出错 %s：%s" % (path, traceback.format_exc()))
            try:
                self._json({"ok": False, "error": traceback.format_exc()}, 500)
            except Exception:
                pass

    def _export(self, body):
        kind = body.get("type")
        month = body.get("month") or ""
        start = body.get("start") or ""
        end = body.get("end") or ""
        outdir = body.get("dir") or downloads_dir()
        try:
            os.makedirs(outdir, exist_ok=True)
        except Exception:
            outdir = DATA_DIR
        with LOCK:
            st = build_state()
        stamp = time.strftime("%Y%m%d_%H%M")
        cls = st["settings"].get("className", "班级")
        name_map = {
            "roster": ("%s班学生花名册_%s.xlsx" % (cls, stamp), export_roster),
            "attendance": ("%s班出勤统计_%s.xlsx" % (cls, stamp), None),
            "ledger": ("%s班班主任工作手册_%s.docx" % (cls, stamp), None),
            "seat": ("%s班座次表_%s.docx" % (cls, stamp), export_seat),
            "timetable": ("我的周课表_%s.docx" % stamp, export_timetable),
            "duty": ("%s班值日表_%s.docx" % (cls, stamp), export_duty),
            "profile": ("%s班学生情况册_%s.docx" % (cls, stamp), None),
        }
        if kind not in name_map:
            return self._json({"ok": False, "error": "未知导出类型"}, 400)
        fname, fn = name_map[kind]
        path = os.path.join(outdir, fname)
        if kind == "attendance":
            export_attendance(st, path, month, start, end)
        elif kind == "ledger":
            export_ledger(st, path, month)
        elif kind == "profile":
            export_profile(st, path, body.get("studentId") or "")
        else:
            fn(st, path)
        return self._json({"ok": True, "file": path, "dir": outdir, "name": fname})


def _self_test_write():
    """启动自检：验证本机文件系统能否正确写入/截断，结果写日志"""
    try:
        probe = os.path.join(DATA_DIR, "_write_probe.txt")
        with open(probe, "wb") as f:
            f.write(b"A" * 300)
        with open(probe, "wb") as f:
            f.write(b"B" * 20)
        with open(probe, "rb") as f:
            got = f.read()
        ok = (got == b"B" * 20)
        log("写盘自检：%s（实际 %d 字节）" % ("通过" if ok else "异常-未截断", len(got)))
        try:
            os.remove(probe)
        except Exception:
            pass
    except Exception:
        log("写盘自检失败：" + traceback.format_exc())


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    _self_test_write()
    try:
        os.chdir(RES_DIR)
    except Exception:
        pass
    global PORT
    httpd = None
    for p in range(PORT, PORT + 8):
        try:
            httpd = ThreadingHTTPServer(("127.0.0.1", p), Handler)
            PORT = p
            break
        except OSError:
            continue
    if httpd is None:
        log("端口 8323-8330 全部被占用，无法启动")
        return
    log("服务启动 http://127.0.0.1:%d  数据目录：%s" % (PORT, DATA_DIR))

    # 关键：HTTP 服务必须在后台线程先跑起来，否则窗口打开时没人应答 → 一片空白
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()
    # 等端口真正可连（最多 3 秒）
    import socket
    for _ in range(60):
        try:
            with socket.create_connection(("127.0.0.1", PORT), timeout=0.05):
                break
        except Exception:
            time.sleep(0.05)
    log("HTTP 服务已就绪")

    url = "http://127.0.0.1:%d" % PORT
    if "--no-window" not in sys.argv:
        try:
            import webview
            # 窗口尺寸按屏幕可用区域自适应，避免超出屏幕导致右侧被裁掉
            # —— 关键：先声明 DPI 感知，否则 pywebview 会把窗口按比例放大，
            #        但网页内容仍是 100%，结果右侧超出屏幕点不到。
            try:
                import ctypes
                try:
                    ctypes.windll.shcore.SetProcessDpiAwareness(2)
                except Exception:
                    ctypes.windll.user32.SetProcessDPIAware()
            except Exception:
                log("DPI 感知设置失败：" + traceback.format_exc())

            # 窗口直接用「最大化」：
            # 这台机器 200% 缩放 + pywebview 的尺寸换算不可靠，
            # 固定宽高会得到只有 ~690 CSS 宽的窄窗，右侧内容会被裁掉。
            # 最大化后 CSS 视口 = 屏幕逻辑尺寸（约 1368x912），排版完整。
            win_w, win_h = 1200, 800
            try:
                import ctypes as _ct
                _u = _ct.windll.user32
                _d = max(1.0, _u.GetDpiForSystem() / 96.0)
                log("窗口：最大化打开（屏幕逻辑约 %dx%d）"
                    % (int(_u.GetSystemMetrics(0) / _d), int(_u.GetSystemMetrics(1) / _d)))
            except Exception:
                log("窗口：最大化打开")

            win_title = "班主任工作台 · %s" % build_state()["settings"].get("className", "")
            w = webview.create_window(
                win_title, url, width=win_w, height=win_h,
                min_size=(700, 520), confirm_close=False,
            )

            def _after_start():
                """GUI 起来后强制最大化：200% 缩放下固定宽高会得到过窄的 CSS 视口，
                右侧内容跑到屏幕外（用户看到「显示不全/点不到」）。"""
                try:
                    w.maximize()
                    log("窗口已最大化")
                except Exception:
                    log("最大化失败：" + traceback.format_exc())
                try:
                    log("CSS 视口 %sx%s" % (w.evaluate_js("window.innerWidth"),
                                        w.evaluate_js("window.innerHeight")))
                except Exception:
                    pass

            webview.start(_after_start)
            os._exit(0)
        except Exception:
            log("pywebview 开窗失败，回退浏览器：" + traceback.format_exc())
        try:
            subprocess.Popen(["cmd", "/c", "start", "msedge", "--app=%s" % url,
                              "--window-size=1400,900"])
        except Exception:
            try:
                subprocess.Popen(["cmd", "/c", "start", url])
            except Exception:
                pass
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
