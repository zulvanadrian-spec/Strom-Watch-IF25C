import os
import sqlite3
import threading
import time
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

app = FastAPI(title="UBP Storm Watch Live (SQLite 5 Hari)")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

KUNCI = threading.Lock()
BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "stormwatch.db")
LIMA_HARI_DETIK = 5 * 24 * 3600  # 432.000 detik


def get_db():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with KUNCI:
        conn = get_db()
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                t REAL NOT NULL,
                sig REAL,
                dur REAL,
                rise REAL,
                pulsa INTEGER,
                jarak_km REAL,
                label INTEGER,
                sid TEXT
            )
        """)
        cur.execute("""
            CREATE TABLE IF NOT EXISTS cuaca (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                t REAL NOT NULL,
                hujan REAL,
                rain_status TEXT,
                angin REAL,
                lembap REAL,
                suhu REAL,
                tekanan REAL
            )
        """)
        # Tambah kolom baru jika db lama sudah terlanjur dibuat
        try:
            cur.execute("ALTER TABLE cuaca ADD COLUMN rain_status TEXT")
        except sqlite3.OperationalError:
            pass
        try:
            cur.execute("ALTER TABLE cuaca ADD COLUMN angin REAL")
        except sqlite3.OperationalError:
            pass

        cur.execute("CREATE INDEX IF NOT EXISTS idx_events_t ON events(t)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_cuaca_t ON cuaca(t)")
        conn.commit()
        conn.close()


init_db()


class Event(BaseModel):
    jarak_km: Optional[float] = None
    energi: Optional[float] = None
    signal_metric: Optional[float] = None
    duration_ms: Optional[float] = 10.0
    rise_time_us: Optional[float] = 10.0
    jumlah_pulsa: Optional[int] = 1
    timestamp_utc: Optional[float] = None
    confidence: Optional[float] = None
    station_id: Optional[str] = "COM5"


class Cuaca(BaseModel):
    suhu: Optional[float] = None
    tekanan: Optional[float] = None
    suhu_c: Optional[float] = None
    tekanan_hpa: Optional[float] = None
    curah_hujan_mm: Optional[float] = 0.0
    rain_status: Optional[str] = "Kering"
    wind_ms: Optional[float] = 0.0
    kelembapan_persen: Optional[float] = None


def tebak(e: Event) -> int:
    if e.jarak_km is not None or e.energi is not None:
        return 1
    return 1 if (e.rise_time_us or 99) < 25 else 0


@app.post("/event")
def terima_event(e: Event):
    t = e.timestamp_utc or time.time()
    label = tebak(e)
    sig = e.energi if e.energi is not None else (e.signal_metric or 0.0)
    dur = e.duration_ms or 10.0
    rise = e.rise_time_us or 10.0
    pulsa = e.jumlah_pulsa or 1
    jarak = e.jarak_km
    batas_hapus = t - LIMA_HARI_DETIK

    with KUNCI:
        conn = get_db()
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO events (t, sig, dur, rise, pulsa, jarak_km, label, sid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (t, sig, dur, rise, pulsa, jarak, label, e.station_id),
        )
        cur.execute("DELETE FROM events WHERE t < ?", (batas_hapus,))
        conn.commit()
        conn.close()

    return {"label": label, "jarak_km": jarak}


@app.post("/cuaca")
def terima_cuaca(c: Cuaca):
    t = time.time()
    suhu_val = c.suhu if c.suhu is not None else c.suhu_c
    tekanan_val = c.tekanan if c.tekanan is not None else c.tekanan_hpa
    batas_hapus = t - LIMA_HARI_DETIK

    with KUNCI:
        conn = get_db()
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO cuaca (t, hujan, rain_status, angin, lembap, suhu, tekanan)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (t, c.curah_hujan_mm, c.rain_status, c.wind_ms, c.kelembapan_persen, suhu_val, tekanan_val),
        )
        cur.execute("DELETE FROM cuaca WHERE t < ?", (batas_hapus,))
        conn.commit()
        conn.close()

    return {"ok": True}


@app.post("/reset")
def reset():
    with KUNCI:
        conn = get_db()
        cur = conn.cursor()
        cur.execute("DELETE FROM events")
        cur.execute("DELETE FROM cuaca")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/ringkasan")
def ringkasan(bucket: int = 10, n: int = 60):
    now = time.time()
    awal_grafik = (int(now) // bucket) * bucket - (n - 1) * bucket
    awal_5_hari = now - LIMA_HARI_DETIK

    with KUNCI:
        conn = get_db()
        cur = conn.cursor()

        ev_grafik = cur.execute(
            "SELECT * FROM events WHERE t >= ?", (awal_grafik,)
        ).fetchall()
        cu_grafik = cur.execute(
            "SELECT * FROM cuaca WHERE t >= ?", (awal_grafik - 3600,)
        ).fetchall()

        total_petir = cur.execute(
            "SELECT COUNT(*) FROM events WHERE label = 1 AND t >= ?",
            (awal_5_hari,),
        ).fetchone()[0]

        terbaru = cur.execute(
            "SELECT * FROM events ORDER BY t DESC LIMIT 8"
        ).fetchall()
        petir_terbaru = cur.execute(
            "SELECT * FROM events WHERE label = 1 ORDER BY t DESC LIMIT 10"
        ).fetchall()

        cuaca_terbaru_row = cur.execute(
            "SELECT * FROM cuaca ORDER BY t DESC LIMIT 1"
        ).fetchone()
        cuaca_riwayat_rows = cur.execute(
            "SELECT * FROM cuaca WHERE t >= ? ORDER BY t DESC LIMIT 30",
            (awal_5_hari,),
        ).fetchall()

        conn.close()

    cuaca_terbaru = dict(cuaca_terbaru_row) if cuaca_terbaru_row else None
    cuaca_riwayat = [dict(r) for r in reversed(cuaca_riwayat_rows)]

    waktu_aktif = []
    if terbaru:
        waktu_aktif.append(terbaru[0]["t"])
    if cuaca_terbaru:
        waktu_aktif.append(cuaca_terbaru["t"])
    terakhir_t = max(waktu_aktif) if waktu_aktif else None

    seri = [
        {"t": awal_grafik + i * bucket, "n_event": 0, "n_petir": 0, "hujan": None, "anomali": False}
        for i in range(n)
    ]

    for e in ev_grafik:
        idx = min(n - 1, max(0, int((e["t"] - awal_grafik) // bucket)))
        seri[idx]["n_event"] += 1
        if e["label"] == 1:
            seri[idx]["n_petir"] += 1

    terakhir_hujan = None
    for s in seri:
        isi = [
            c["hujan"]
            for c in cu_grafik
            if c["hujan"] is not None and s["t"] <= c["t"] < s["t"] + bucket
        ]
        if isi:
            terakhir_hujan = sum(isi) / len(isi)
        s["hujan"] = None if terakhir_hujan is None else round(terakhir_hujan, 2)

    for i, s in enumerate(seri):
        lalu = [x["n_event"] for x in seri[max(0, i - 30):i]]
        if len(lalu) >= 10:
            mu = sum(lalu) / len(lalu)
            sd = (sum((v - mu) ** 2 for v in lalu) / (len(lalu) - 1)) ** 0.5 or 1.0
            s["anomali"] = bool((s["n_event"] - mu) / sd > 3 and s["n_event"] >= 5)

    perangkat = []
    if terakhir_t is not None:
        online = (now - terakhir_t) < 30
        perangkat = [{
            "device_id": "COM5",
            "device_name": "UBP Storm Watch Node 1",
            "device_type": "ESP32 + AS3935 + BMP280 + Rain + Wind",
            "connection_status": "online" if online else "offline",
            "last_seen": time.strftime("%H:%M:%S", time.localtime(terakhir_t)),
            "sensor_status": "Menerima data 4 sensor" if online else "Tidak ada respon",
        }]

    return {
        "total_petir": total_petir,
        "cuaca_riwayat": cuaca_riwayat,
        "perangkat": perangkat,
        "petir_terbaru": [
            {
                "t": e["t"],
                "sig": round(e["sig"], 1),
                "dur": round(e["dur"], 2),
                "rise": round(e["rise"], 1),
                "jarak_km": e["jarak_km"],
            }
            for e in petir_terbaru
        ],
        "info": "DATA LIVE (SQLite 5 Hari). ESP32 Node 1.",
        "model_siap": True,
        "seri": seri,
        "cuaca_terbaru": cuaca_terbaru,
        "terbaru": [
            {
                "jam": time.strftime("%d/%m %H:%M:%S", time.localtime(e["t"])),
                "sig": round(e["sig"], 1),
                "dur": round(e["dur"], 2),
                "rise": round(e["rise"], 1),
                "jarak_km": e["jarak_km"],
                "label": e["label"],
            }
            for e in terbaru
        ],
    }

@app.get("/riwayat-5-hari")
def riwayat_5_hari(limit: int = 500):
    batas = time.time() - LIMA_HARI_DETIK
    with KUNCI:
        conn = get_db()
        cur = conn.cursor()
        petir = cur.execute(
            "SELECT * FROM events WHERE t >= ? ORDER BY t DESC LIMIT ?",
            (batas, limit),
        ).fetchall()
        cuaca = cur.execute(
            "SELECT * FROM cuaca WHERE t >= ? ORDER BY t DESC LIMIT ?",
            (batas, limit),
        ).fetchall()
        conn.close()

    return {
        "rentang": "5 hari terakhir",
        "jumlah_event": len(petir),
        "jumlah_cuaca": len(cuaca),
        "events": [dict(r) for r in petir],
        "cuaca": [dict(r) for r in cuaca],
    }


FRONTEND_DIR = os.path.abspath(os.path.join(BASE, "..", ".."))

if os.path.isdir(os.path.join(FRONTEND_DIR, "assets")):
    app.mount(
        "/assets",
        StaticFiles(directory=os.path.join(FRONTEND_DIR, "assets")),
        name="assets",
    )


@app.get("/")
def dashboard():
    index_path = os.path.join(FRONTEND_DIR, "index.html")
    if not os.path.exists(index_path):
        raise HTTPException(status_code=404, detail="File index.html tidak ditemukan.")
    return FileResponse(index_path)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)