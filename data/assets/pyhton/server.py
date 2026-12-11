import time
import sqlite3
from pathlib import Path
from typing import Optional
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel
import uvicorn

app = FastAPI(title="UBP Storm Watch Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR.parent.parent  # Mengarah ke folder /data
DB_PATH = BASE_DIR / "stormwatch.db"
RETENSI_5_HARI_DETIK = 5 * 24 * 60 * 60


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with get_db() as conn:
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
        conn.commit()


def bersihkan_data_lama(conn):
    batas_waktu = int(time.time()) - RETENSI_5_HARI_DETIK
    conn.execute("DELETE FROM cuaca WHERE timestamp < ?", (batas_waktu,))
    conn.execute("DELETE FROM events WHERE timestamp < ?", (batas_waktu,))


init_db()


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
            (
                now,
                data.device_id,
                data.suhu,
                data.tekanan,
                data.ketinggian,
                data.hujan,
                data.rain_status,
                data.angin,
                data.gust_max,
            ),
        )
        conn.commit()
    return {"status": "ok", "timestamp": now}


@app.post("/event")
def terima_event(data: EventPayload):
    now = int(time.time())
    with get_db() as conn:
        bersihkan_data_lama(conn)
        conn.execute(
            """
            INSERT INTO events (timestamp, device_id, jarak_km, energi, jenis)
            VALUES (?, ?, ?, ?, ?)
            """,
            (now, data.device_id, data.jarak_km, data.energi, data.jenis),
        )
        conn.commit()
    return {"status": "ok", "timestamp": now}


@app.get("/ringkasan")
@app.get("/api/data")
def get_ringkasan():
    now = int(time.time())
    with get_db() as conn:
        bersihkan_data_lama(conn)
        cuaca_row = conn.execute(
            "SELECT * FROM cuaca ORDER BY id DESC LIMIT 1"
        ).fetchone()
        petir_row = conn.execute(
            "SELECT * FROM events ORDER BY id DESC LIMIT 1"
        ).fetchone()
        total_petir = conn.execute("SELECT COUNT(*) FROM events").fetchone()[0]

    cuaca = dict(cuaca_row) if cuaca_row else None
    petir = dict(petir_row) if petir_row else None

    # Cek apakah data cuaca masuk dalam 15 detik terakhir
    is_online = bool(cuaca and (now - cuaca["timestamp"] <= 15))
    petir_ago = (now - petir["timestamp"]) if petir else 999999

    return {
        # Status & Struktur Baru
        "status": "online" if is_online else "offline",
        "cuaca_terbaru": cuaca,
        "petir_terbaru": petir,
        "total_petir": total_petir,

        # Key khusus untuk esp32_live.js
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
        "jarak": petir["jarak_km"] if petir else 0,
        "energi": petir["energi"] if petir else 0,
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