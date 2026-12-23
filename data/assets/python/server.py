import json
import math
import os
import sqlite3
import time
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

app = FastAPI(title="UBP Storm Watch Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR.parent.parent  # folder /data
# Lokasi database bisa dipindah (mis. keluar dari folder yang disinkronkan OneDrive)
# dengan mengisi environment variable STORMWATCH_DB.
DB_PATH = Path(os.environ.get("STORMWATCH_DB", BASE_DIR / "stormwatch.db"))
RETENSI_5_HARI_DETIK = 5 * 24 * 60 * 60
DEVICE_ONLINE_DETIK = 15  # alat dianggap online jika kirim data <= 15 detik lalu
WIB = timezone(timedelta(hours=7))


@contextmanager
def get_db():
    """Koneksi SQLite yang selalu ditutup (commit jika sukses).

    WAL + busy_timeout membuat pembacaan dashboard dan penulisan dari ESP32
    tidak saling menunggu lama.
    """
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=10000")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _kolom(conn, tabel):
    return [r[1] for r in conn.execute(f"PRAGMA table_info({tabel})")]


def init_db():
    with get_db() as conn:
        # Migrasi: skema lama (kolom "t", tanpa "timestamp") diganti nama jadi
        # *_lama supaya tidak bentrok dengan skema baru. Tanpa ini, INSERT dari
        # ESP32 gagal (HTTP 500) dan data tidak pernah masuk dashboard.
        for tabel in ("cuaca", "events"):
            kolom = _kolom(conn, tabel)
            if kolom and "timestamp" not in kolom:
                conn.execute(f"DROP TABLE IF EXISTS {tabel}_lama")
                conn.execute(f"ALTER TABLE {tabel} RENAME TO {tabel}_lama")

        conn.execute("""
            CREATE TABLE IF NOT EXISTS cuaca (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                device_id TEXT,
                suhu REAL,
                tekanan REAL,
                ketinggian REAL,
                hujan INTEGER,
                rain_status TEXT,
                angin REAL,
                gust_max REAL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                device_id TEXT,
                jarak_km INTEGER,
                energi INTEGER,
                jenis TEXT
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS idx_cuaca_ts ON cuaca(timestamp)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp)")
        conn.commit()


_cleanup = {"t": 0.0}


def bersihkan_data_lama(conn):
    # Dibatasi sekali per 10 menit supaya request biasa (terutama pembacaan
    # dashboard) tidak melakukan penulisan ke database tiap kali dipanggil.
    now = time.time()
    if now - _cleanup["t"] < 600:
        return
    _cleanup["t"] = now
    batas_waktu = int(now) - RETENSI_5_HARI_DETIK
    conn.execute("DELETE FROM cuaca WHERE timestamp < ?", (batas_waktu,))
    conn.execute("DELETE FROM events WHERE timestamp < ?", (batas_waktu,))


init_db()


@app.middleware("http")
async def catat_request(request: Request, call_next):
    """Log permintaan dari alat: 'masuk' saat tiba, 'selesai' saat dijawab.

    Kalau ESP32 mengirim tetapi hanya muncul 'masuk' tanpa 'selesai',
    berarti server tertahan saat memproses. Kalau 'masuk' tidak muncul sama
    sekali, permintaannya tidak sampai ke server ini.
    """
    kirim_alat = request.method == "POST"
    asal = request.client.host if request.client else "?"
    if kirim_alat:
        print(f"[REQ] masuk  POST {request.url.path} dari {asal}", flush=True)
    mulai = time.time()
    response = await call_next(request)
    ms = (time.time() - mulai) * 1000
    if kirim_alat or ms > 1000 or response.status_code >= 400:
        print(f"[REQ] selesai {request.method} {request.url.path} -> {response.status_code} ({ms:.0f} ms)", flush=True)
    return response


class CuacaPayload(BaseModel):
    device_id: Optional[str] = "UBP-StormWatch-Node1"
    suhu: float
    tekanan: float
    ketinggian: Optional[float] = 0.0
    hujan: int
    rain_status: str
    angin: float
    gust_max: Optional[float] = 0.0


class EventPayload(BaseModel):
    device_id: Optional[str] = "UBP-StormWatch-Node1"
    jarak_km: int
    energi: Optional[int] = 0
    jenis: Optional[str] = "PETIR"


@app.post("/cuaca")
def terima_cuaca(data: CuacaPayload):
    now = int(time.time())
    with get_db() as conn:
        bersihkan_data_lama(conn)
        conn.execute(
            """
            INSERT INTO cuaca (timestamp, device_id, suhu, tekanan, ketinggian, hujan, rain_status, angin, gust_max)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (now, data.device_id, data.suhu, data.tekanan, data.ketinggian,
             data.hujan, data.rain_status, data.angin, data.gust_max),
        )
        conn.commit()
    return {"status": "ok", "timestamp": now}


@app.post("/event")
def terima_event(data: EventPayload):
    now = int(time.time())
    with get_db() as conn:
        bersihkan_data_lama(conn)
        conn.execute(
            "INSERT INTO events (timestamp, device_id, jarak_km, energi, jenis) VALUES (?, ?, ?, ?, ?)",
            (now, data.device_id, data.jarak_km, data.energi, data.jenis),
        )
        conn.commit()
    return {"status": "ok", "timestamp": now}


def _jam_wib(ts):
    return datetime.fromtimestamp(ts, WIB).strftime("%H:%M:%S")


@app.get("/ringkasan")
@app.get("/api/data")
def get_ringkasan(bucket: int = 10, n: int = 60):
    """Satu endpoint untuk seluruh dashboard (api.js, early_warning.js).

    bucket = lebar satu batang grafik (detik), n = jumlah batang.
    """
    bucket = max(1, min(bucket, 3600))
    n = max(1, min(n, 300))
    now = int(time.time())

    with get_db() as conn:
        bersihkan_data_lama(conn)
        cuaca_row = conn.execute("SELECT * FROM cuaca ORDER BY id DESC LIMIT 1").fetchone()
        total_petir = conn.execute("SELECT COUNT(*) FROM events").fetchone()[0]
        petir_rows = conn.execute(
            "SELECT * FROM events ORDER BY id DESC LIMIT 10"
        ).fetchall()

        mulai = (now // bucket) * bucket - (n - 1) * bucket
        ev_rows = conn.execute(
            "SELECT timestamp FROM events WHERE timestamp >= ?", (mulai,)
        ).fetchall()
        hujan_rows = conn.execute(
            "SELECT timestamp, hujan FROM cuaca WHERE timestamp >= ?", (mulai,)
        ).fetchall()
        riwayat_rows = conn.execute(
            "SELECT timestamp, suhu, tekanan, hujan, angin FROM cuaca "
            "WHERE timestamp >= ? ORDER BY timestamp ASC",
            (now - 3 * 3600,),
        ).fetchall()

    cuaca = dict(cuaca_row) if cuaca_row else None
    if cuaca:
        cuaca["t"] = cuaca["timestamp"]
    petir = [dict(r) for r in petir_rows]

    is_online = bool(cuaca and (now - cuaca["timestamp"] <= DEVICE_ONLINE_DETIK))
    petir_ago = (now - petir[0]["timestamp"]) if petir else 999999

    # ---- seri grafik: n batang, tiap batang = `bucket` detik ----
    seri = []
    for i in range(n):
        t0 = mulai + i * bucket
        seri.append({"t": t0, "n_event": 0, "n_petir": 0, "hujan": None, "_h": []})
    for r in ev_rows:
        i = (r["timestamp"] - mulai) // bucket
        if 0 <= i < n:
            seri[i]["n_event"] += 1
            seri[i]["n_petir"] += 1
    for r in hujan_rows:
        i = (r["timestamp"] - mulai) // bucket
        if 0 <= i < n and r["hujan"] is not None:
            seri[i]["_h"].append(r["hujan"])
    for s in seri:
        h = s.pop("_h")
        s["hujan"] = round(sum(h) / len(h), 1) if h else None

    # ---- riwayat cuaca (maks ~120 titik) ----
    langkah = max(1, math.ceil(len(riwayat_rows) / 120))
    cuaca_riwayat = [
        {"t": r["timestamp"], "suhu": r["suhu"], "tekanan": r["tekanan"],
         "hujan": r["hujan"], "angin": r["angin"]}
        for r in riwayat_rows[::langkah]
    ]

    # ---- daftar petir (format dibaca api.js) ----
    petir_terbaru = [
        {"t": p["timestamp"], "sig": p["energi"], "dur": p["jarak_km"], "rise": None,
         "jarak_km": p["jarak_km"], "energi": p["energi"], "jenis": p["jenis"],
         "device_id": p["device_id"]}
        for p in petir
    ]
    terbaru = [
        {"jam": _jam_wib(p["timestamp"]), "sig": p["energi"], "label": 1}
        for p in petir
    ]

    # ---- perangkat ----
    perangkat = []
    if cuaca:
        perangkat.append({
            "device_id": cuaca["device_id"] or "UBP-StormWatch-Node1",
            "device_name": "ESP32 Storm Watch",
            "device_type": "ESP32 (BMP280, AS3935, Rain, Anemometer)",
            "connection_status": "online" if is_online else "offline",
            "last_seen": _jam_wib(cuaca["timestamp"]) + " WIB",
            "sensor_status": "Data cuaca diterima" if is_online else "Tidak mengirim data",
        })

    return {
        "status": "online" if is_online else "offline",
        "server_time": now,

        # --- dibaca api.js ---
        "cuaca_terbaru": cuaca,
        "cuaca_riwayat": cuaca_riwayat,
        "petir_terbaru": petir_terbaru,
        "terbaru": terbaru,
        "seri": seri,
        "perangkat": perangkat,
        "total_petir": total_petir,

        # --- kompatibilitas esp32_live.js / skema lama ---
        "bmpOk": is_online,
        "petirOk": is_online,
        "suhu": cuaca["suhu"] if cuaca else 0.0,
        "tekanan": cuaca["tekanan"] if cuaca else 0.0,
        "hujan": cuaca["hujan"] if cuaca else 0,
        "rain_status": cuaca["rain_status"] if cuaca else "MENUNGGU DATA",
        "angin": cuaca["angin"] if cuaca else 0.0,
        "totalPetir": total_petir,
        "totalDisturber": 0,
        "petirAgoSec": petir_ago,
        "jarak": petir[0]["jarak_km"] if petir else 0,
        "energi": petir[0]["energi"] if petir else 0,
        "deviceId": cuaca["device_id"] if cuaca else "UBP-Node-1",
        "deviceName": "ESP32 Storm Watch",
        "rssi": -55,
    }


@app.get("/riwayat-5-hari")
def get_riwayat_5_hari(limit: int = 500):
    with get_db() as conn:
        bersihkan_data_lama(conn)
        rows_cuaca = conn.execute(
            "SELECT * FROM cuaca ORDER BY timestamp DESC LIMIT ?", (limit,)
        ).fetchall()
        rows_events = conn.execute(
            "SELECT * FROM events ORDER BY timestamp DESC LIMIT ?", (limit,)
        ).fetchall()
    return {
        "cuaca": [dict(r) for r in reversed(rows_cuaca)],
        "events": [dict(r) for r in rows_events],
    }


# ===================== PRAKIRAAN CUACA BMKG (proxy + cache) =====================
# Data prakiraan dari API terbuka BMKG. Server yang mengambil (bukan browser) dan
# hasilnya disimpan 15 menit supaya tidak membebani API BMKG.
# Wajib mencantumkan "Sumber: BMKG" saat ditampilkan (sudah ada di peta).
#
# Kode wilayah adm4 (desa/kelurahan). Nilai di bawah = Desa Puseurjaya, Kec. Telukjambe
# Timur, Kab. Karawang (disimpulkan dari dokumen batas wilayah Karawang; periksa nama
# lokasi yang tampil di peta, ganti kode ini jika kurang tepat).
BMKG_ADM4 = "32.15.03.2004"
BMKG_URL = "https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4="
BMKG_CACHE_DETIK = 15 * 60
BMKG_RETRY_DETIK = 60
_bmkg = {"t": 0.0, "data": None, "gagal_t": 0.0}


def _parse_waktu(teks):
    try:
        return datetime.strptime(str(teks)[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=WIB)
    except Exception:
        return None


def _slot(item):
    return {
        "waktu": str(item.get("local_datetime", ""))[11:16],
        "cuaca": item.get("weather_desc") or item.get("weather_desc_en") or "—",
        "suhu": item.get("t"),
        "lembab": item.get("hu"),
        "angin_kmh": item.get("ws"),
        "ikon": item.get("image"),
    }


def _ringkas_bmkg(raw):
    lokasi = raw.get("lokasi") or {}
    nama = ", ".join(
        str(lokasi[k]) for k in ("desa", "kecamatan", "kotkab") if lokasi.get(k)
    ) or BMKG_ADM4

    slots = []
    for blok in (raw.get("data") or []):
        for hari in (blok.get("cuaca") or []):
            for item in (hari if isinstance(hari, list) else [hari]):
                waktu = _parse_waktu(item.get("local_datetime"))
                if waktu:
                    slots.append((waktu, item))
    slots.sort(key=lambda x: x[0])
    if not slots:
        return {"error": "data prakiraan kosong", "lokasi": nama, "sumber": "BMKG"}

    sekarang = datetime.now(WIB)
    idx = min(range(len(slots)), key=lambda i: abs((slots[i][0] - sekarang).total_seconds()))
    return {
        "sumber": "BMKG",
        "lokasi": nama,
        "sekarang": _slot(slots[idx][1]),
        "berikut": [_slot(it) for _, it in slots[idx + 1: idx + 3]],
    }


@app.get("/bmkg/prakiraan")
def bmkg_prakiraan():
    now = time.time()
    if _bmkg["data"] and now - _bmkg["t"] < BMKG_CACHE_DETIK:
        return _bmkg["data"]
    if now - _bmkg["gagal_t"] < BMKG_RETRY_DETIK:
        return _bmkg["data"] or {"error": "BMKG belum bisa diakses", "sumber": "BMKG"}
    try:
        req = urllib.request.Request(
            BMKG_URL + BMKG_ADM4,
            headers={"User-Agent": "UBP-StormWatch/1.0 (proyek kuliah)"},
        )
        with urllib.request.urlopen(req, timeout=8) as r:
            raw = json.loads(r.read().decode("utf-8"))
        hasil = _ringkas_bmkg(raw)
        if "error" not in hasil:
            _bmkg.update(t=now, data=hasil)
        return hasil
    except Exception as e:
        _bmkg["gagal_t"] = now
        if _bmkg["data"]:
            return {**_bmkg["data"], "stale": True}
        return {"error": f"BMKG tidak bisa diakses ({type(e).__name__})", "sumber": "BMKG"}


assets_dir = DATA_DIR / "assets"
if assets_dir.exists():
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")


@app.get("/")
def serve_index():
    index_file = DATA_DIR / "index.html"
    if index_file.exists():
        return FileResponse(str(index_file))
    return {"error": "index.html tidak ditemukan"}


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)