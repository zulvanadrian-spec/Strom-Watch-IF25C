// Peta lokasi alat + sambaran petir + radar hujan + prakiraan BMKG (Leaflet).
// Diimpor oleh api.js sebagai ES module.
const DEFAULT_LAT = -6.3227;
const DEFAULT_LNG = 107.3376; // UBP Karawang

// Alamat backend (sama dengan api.js)
const API = location.port === "8000" ? "" : `http://${location.hostname || "127.0.0.1"}:8000`;

const WARNA_STATUS = {
  aman: "#22c55e",
  waspada: "#eab308",
  siaga: "#f97316",
  bahaya: "#ef4444",
  putus: "#94a3b8",
};

// Umur sambaran -> warna lingkaran (menit)
const UMUR_SAMBARAN = [
  { maksMenit: 2, warna: "#ef4444", teks: "< 2 menit" },
  { maksMenit: 10, warna: "#f97316", teks: "2 – 10 menit" },
  { maksMenit: 30, warna: "#eab308", teks: "10 – 30 menit" },
];
const CINCIN_KM = [5, 10, 20, 40]; // AS3935 hanya menjangkau sekitar 40 km

let map = null;
let marker = null;
let layerSambaran = null;
let layerCincin = null;
let layerRadar = null;
let kontrolLayer = null;
let panelBmkg = null;
let statusTerakhir = "putus";
let dataTerakhir = { device: null, petir: [], serverTime: null };

function esc(teks) {
  return String(teks ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

// Kelas .map-box tidak punya tinggi di CSS proyek, sehingga peta setinggi 0px.
// Semua gaya peta dipasang dari sini supaya cukup mengganti satu file.
function pasangGayaPeta() {
  if (document.getElementById("stormMapStyle")) return;
  const style = document.createElement("style");
  style.id = "stormMapStyle";
  style.textContent = `
    #stormMap { width: 100%; height: 520px; border-radius: 12px; overflow: hidden; z-index: 0; }
    @media (max-width: 768px) { #stormMap { height: 380px; } }
    .sw-dot { position: relative; width: 20px; height: 20px; border-radius: 50%;
      background: var(--c); border: 3px solid #fff; box-shadow: 0 1px 6px rgba(0,0,0,.45); }
    .sw-dot::after { content: ""; position: absolute; inset: -3px; border-radius: 50%;
      background: var(--c); opacity: .5; animation: swPulse 2s ease-out infinite; }
    @keyframes swPulse { from { transform: scale(1); opacity: .5; } to { transform: scale(3); opacity: 0; } }
    .sw-ring-label { font: 600 11px/1 sans-serif; color: #fff; text-shadow: 0 0 3px #000, 0 0 3px #000;
      white-space: nowrap; transform: translate(-50%, -50%); }
    .sw-panel { background: rgba(255,255,255,.94); color: #111827; padding: 8px 10px; border-radius: 10px;
      font: 12px/1.45 sans-serif; box-shadow: 0 1px 8px rgba(0,0,0,.3); max-width: 230px; }
    .sw-panel b { font-weight: 700; }
    .sw-panel small { color: #6b7280; }
    .sw-legend i { display: inline-block; width: 11px; height: 11px; border-radius: 50%;
      margin-right: 6px; vertical-align: -1px; }
  `;
  document.head.appendChild(style);
}

function ikonAlat(status) {
  const warna = WARNA_STATUS[status] || WARNA_STATUS.putus;
  return L.divIcon({
    className: "",
    html: `<div class="sw-dot" style="--c:${warna}"></div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    popupAnchor: [0, -12],
  });
}

// Status alat mengikuti banner Peringatan Dini (early_warning.js) agar konsisten.
function hitungStatus(device) {
  if (!device || device.connection_status === "offline") return "putus";
  const banner = document.querySelector("#early-warning .ew-banner");
  if (!banner) return "aman";
  for (const k of ["bahaya", "siaga", "waspada", "aman"]) {
    if (banner.classList.contains(`ew-${k}`)) return k;
  }
  return "aman";
}

function jamWib(epochDetik) {
  return new Date(epochDetik * 1000).toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).replace(/\./g, ":");
}

// ---------- Cincin jarak referensi ----------
function gambarCincinReferensi() {
  layerCincin = L.layerGroup();
  CINCIN_KM.forEach((km) => {
    L.circle([DEFAULT_LAT, DEFAULT_LNG], {
      radius: km * 1000, color: "#ffffff", weight: 1, opacity: 0.55,
      dashArray: "2 6", fill: false, interactive: false,
    }).addTo(layerCincin);
    L.marker([DEFAULT_LAT + km / 111.32, DEFAULT_LNG], {
      interactive: false,
      icon: L.divIcon({ className: "", html: `<div class="sw-ring-label">${km} km</div>`, iconSize: [0, 0] }),
    }).addTo(layerCincin);
  });
  layerCincin.addTo(map);
}

// ---------- Sambaran petir ----------
function gambarSambaran() {
  if (!layerSambaran) return;
  layerSambaran.clearLayers();

  const { petir, serverTime } = dataTerakhir;
  const sekarang = serverTime || Date.now() / 1000;

  // Gambar dari yang terlama supaya yang terbaru tampil di atas
  [...petir].reverse().forEach((p) => {
    const km = Number(p.jarak_km);
    const umurMenit = (sekarang - p.t) / 60;
    const kelas = UMUR_SAMBARAN.find((u) => umurMenit <= u.maksMenit);
    // AS3935: 63 = di luar jangkauan, 0/NaN = tidak valid
    if (!kelas || !isFinite(km) || km <= 0 || km >= 63) return;

    L.circle([DEFAULT_LAT, DEFAULT_LNG], {
      radius: km * 1000, color: kelas.warna, weight: 2.5, dashArray: "8 6",
      fillColor: kelas.warna, fillOpacity: 0.07,
    })
      .bindPopup(
        `<b>Sambaran petir</b><br>Waktu: ${jamWib(p.t)} WIB<br>Jarak: ${km} km dari alat<br>` +
        `Energi: ${esc(p.energi ?? p.sig ?? "—")}<br>` +
        `<small>Arah tidak diketahui: AS3935 hanya memberi jarak, jadi sambaran ada di suatu titik pada lingkaran ini.</small>`,
      )
      .addTo(layerSambaran);
  });
}

// ---------- Radar hujan (RainViewer) ----------
async function muatRadar() {
  try {
    const res = await fetch("https://api.rainviewer.com/public/weather-maps.json", { cache: "no-store" });
    const json = await res.json();
    const frame = json.radar && json.radar.past && json.radar.past[json.radar.past.length - 1];
    if (!frame) return;

    // path harus dipakai apa adanya dari respons API (aturan RainViewer)
    const baru = L.tileLayer(`${json.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`, {
      opacity: 0.65,
      maxNativeZoom: 7, // zoom tertinggi yang disediakan RainViewer
      maxZoom: 19,
      attribution: 'Radar: <a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
    });

    let aktif = true;
    if (layerRadar) {
      aktif = map.hasLayer(layerRadar);
      kontrolLayer.removeLayer(layerRadar);
      map.removeLayer(layerRadar);
    }
    layerRadar = baru;
    if (aktif) baru.addTo(map);
    kontrolLayer.addOverlay(baru, "Radar hujan (RainViewer)");
  } catch (err) {
    console.warn("Radar hujan tidak tersedia:", err);
  }
}

// ---------- Prakiraan BMKG ----------
function barisSlot(s) {
  return `${esc(s.waktu)} · ${esc(s.cuaca)} · ${esc(s.suhu ?? "—")}°C`;
}

async function muatBmkg() {
  if (!panelBmkg) return;
  try {
    const res = await fetch(`${API}/bmkg/prakiraan`, { cache: "no-store" });
    const d = await res.json();
    if (d.error) throw new Error(d.error);
    const s = d.sekarang;
    panelBmkg.innerHTML =
      `<b>Prakiraan BMKG</b><br>${esc(d.lokasi)}<br>` +
      `${esc(s.cuaca)}, ${esc(s.suhu ?? "—")}°C, lembap ${esc(s.lembab ?? "—")}%, angin ${esc(s.angin_kmh ?? "—")} km/j<br>` +
      (d.berikut || []).map((x) => `<small>${barisSlot(x)}</small>`).join("<br>") +
      `<br><small>Sumber: BMKG</small>`;
  } catch (err) {
    panelBmkg.innerHTML = `<b>Prakiraan BMKG</b><br><small>Belum tersedia (${esc(err.message)})</small><br><small>Sumber: BMKG</small>`;
  }
}

function tambahPanel() {
  const Bmkg = L.Control.extend({
    options: { position: "bottomleft" },
    onAdd() {
      const div = L.DomUtil.create("div", "sw-panel");
      div.innerHTML = "<b>Prakiraan BMKG</b><br><small>Memuat...</small>";
      L.DomEvent.disableClickPropagation(div);
      panelBmkg = div;
      return div;
    },
  });
  new Bmkg().addTo(map);

  const Legenda = L.Control.extend({
    options: { position: "bottomright" },
    onAdd() {
      const div = L.DomUtil.create("div", "sw-panel sw-legend");
      div.innerHTML =
        "<b>Sambaran petir</b><br>" +
        UMUR_SAMBARAN.map((u) => `<i style="background:${u.warna}"></i>${u.teks}<br>`).join("") +
        "<small>Lingkaran = jarak dari alat (arah tidak diketahui)</small>";
      return div;
    },
  });
  new Legenda().addTo(map);
}

// ---------- Inisialisasi ----------
export function initMap() {
  pasangGayaPeta();

  const mapEl = document.getElementById("stormMap");
  if (!mapEl || typeof L === "undefined" || map) return;

  map = L.map("stormMap").setView([DEFAULT_LAT, DEFAULT_LNG], 12);

  const satelit = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 19, attribution: "Tiles &copy; Esri" },
  );
  const jalan = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  });
  satelit.addTo(map); // default: tampilan satelit

  layerSambaran = L.layerGroup().addTo(map);
  gambarCincinReferensi();

  kontrolLayer = L.control
    .layers(
      { Satelit: satelit, Jalan: jalan },
      { "Sambaran petir": layerSambaran, "Cincin jarak": layerCincin },
    )
    .addTo(map);

  marker = L.marker([DEFAULT_LAT, DEFAULT_LNG], { icon: ikonAlat("putus"), zIndexOffset: 1000 })
    .addTo(map)
    .bindPopup("<b>UBP Storm Watch Node 1</b><br>Lokasi Pemantau Cuaca & Petir");

  tambahPanel();

  const nameEl = document.getElementById("mapDeviceName");
  const coordsEl = document.getElementById("mapCoords");
  if (nameEl) nameEl.textContent = "UBP Storm Watch Node 1";
  if (coordsEl) coordsEl.textContent = `${DEFAULT_LAT}, ${DEFAULT_LNG}`;

  // Peta dibuat saat halamannya masih tersembunyi (d-none), jadi ukurannya 0.
  // Hitung ulang ukuran setiap kali kotak peta berubah ukuran / muncul.
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => map.invalidateSize()).observe(mapEl);
  }
  document.querySelectorAll('[href="#map"], [data-goto="map"]').forEach((btn) => {
    btn.addEventListener("click", () => setTimeout(() => map.invalidateSize(), 200));
  });
  window.addEventListener("hashchange", () => {
    if (location.hash === "#map") setTimeout(() => map.invalidateSize(), 200);
  });

  muatRadar();
  setInterval(muatRadar, 10 * 60 * 1000); // frame radar baru tiap 10 menit
  muatBmkg();
  setInterval(muatBmkg, 15 * 60 * 1000); // server menyimpan cache 15 menit
}

// Dipanggil api.js tiap refresh: data perangkat, daftar petir terbaru, waktu server.
export function updateMapDevice(device, petir = [], serverTime = null) {
  dataTerakhir = { device, petir: Array.isArray(petir) ? petir : [], serverTime };

  const nameEl = document.getElementById("mapDeviceName");
  if (nameEl && device) {
    nameEl.textContent = `${device.device_name || device.device_id} (${device.connection_status})`;
  }

  if (!map || !marker) return;

  const status = hitungStatus(device);
  if (status !== statusTerakhir) {
    marker.setIcon(ikonAlat(status));
    statusTerakhir = status;
  }

  if (device) {
    marker.setPopupContent(
      `<b>${esc(device.device_name || device.device_id)}</b><br>` +
        `Status: ${esc(device.connection_status)} · Peringatan: ${esc(status)}<br>` +
        `Terakhir: ${esc(device.last_seen || "—")}`,
    );
  }

  gambarSambaran();
}