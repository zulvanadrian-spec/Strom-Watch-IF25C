import {
  renderDeviceStatistics,
  renderDeviceTable,
  renderDeviceInfo,
} from "./devices.js";
import { initMap, updateMapDevice } from "./map.js";

// ========================================
// STORM WATCH
// Pengambilan data dari backend (/ringkasan)
// ========================================

// Alamat backend:
// - dashboard dibuka dari server.py (http://IP-LAPTOP:8000)  -> pakai alamat yang sama
// - dibuka lewat Live Server / file langsung -> arahkan ke port 8000 di host yang sama
const BACKEND_URL =
  location.port === "8000"
    ? ""
    : `http://${location.hostname || "127.0.0.1"}:8000`;
const REFRESH_MS = 1000;

// Batas nilai rain sensor (persen kebasahan 0-100 dari ESP32) untuk dianggap "hujan".
// 15 = batas "GERIMIS" di firmware main.cpp.
const HUJAN_AMBANG = 15;

const $ = (id) => document.getElementById(id);

let activityChart = null;
const charts = {};

// Tampilan dasar semua grafik (tema terang)
if (typeof Chart !== "undefined") {
  Chart.defaults.color = "#64748B";
  Chart.defaults.borderColor = "rgba(148, 163, 184, 0.25)";
  Chart.defaults.font.family =
    '"Plus Jakarta Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 8;
  Chart.defaults.plugins.tooltip.backgroundColor = "#0F172A";
  Chart.defaults.plugins.tooltip.cornerRadius = 10;
  Chart.defaults.plugins.tooltip.padding = 10;
}

// Konversi timestamp (detik) ke format jam WIB (UTC+7)
function jamWIB(t) {
  return new Date((t + 7 * 3600) * 1000).toISOString().slice(11, 19);
}

// Buat grafik sekali, lalu hanya perbarui datanya
function upsertChart(name, canvasId, data, options) {
  const canvas = $(canvasId);

  if (!canvas || typeof Chart === "undefined") return;

  if (!charts[name]) {
    charts[name] = new Chart(canvas, { type: "line", data, options });
  } else {
    charts[name].data = data;
    charts[name].update("none");
  }
}

// ---------- Pembantu kecil ----------

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value;
}

// true = hujan, false = tidak hujan, null = belum ada data
function kondisiHujan(value) {
  return typeof value === "number" ? value >= HUJAN_AMBANG : null;
}

// Nilai rain sensor: bilangan bulat ditampilkan apa adanya
function formatRain(value) {
  if (typeof value !== "number") return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

// Angka dengan bagian desimal yang lebih pucat (mis. 29 + .4)
function setNumber(id, value) {
  const element = $(id);
  if (!element) return;

  const text = String(value);

  if (element.dataset.value === text) return;
  element.dataset.value = text;

  element.textContent = "";

  const match = /^(-?\d+)(\.\d+)$/.exec(text);

  if (!match) {
    element.textContent = text;
    return;
  }

  const decimal = document.createElement("span");
  decimal.className = "sw-stat__decimal";
  decimal.textContent = match[2];

  element.append(match[1], decimal);
}

function formatNumber(value, digits = 1) {
  return typeof value === "number" ? value.toFixed(digits) : "—";
}

// ---------- Kartu Status Utama (User Awam) ----------

function updateStatusHero({
  backendOnline,
  deviceOnline,
  aktif = 0,
  petir10 = 0,
  hujan = null,
}) {
  const hero = $("statusHero");
  if (!hero) return;

  let kelas = "status-aman";
  let icon = "✅";
  let badge = "KONDISI AMAN";
  let title = "Cuaca Sekitar Kondusif";
  let desc =
    "Tidak ada petir maupun hujan yang terdeteksi. Aman untuk beraktivitas di luar ruangan.";

  if (!backendOnline) {
    kelas = "status-offline";
    icon = "📡";
    badge = "KONEKSI TERPUTUS";
    title = "Tidak Terhubung ke Server";
    desc =
      "Gagal mengambil data terbaru dari server. Pastikan backend aktif dan koneksi jaringan stabil.";
  } else if (!deviceOnline) {
    kelas = "status-offline";
    icon = "🔌";
    badge = "ALAT OFFLINE";
    title = "Perangkat Pemantau Tidak Aktif";
    desc =
      "Server aktif, tetapi alat pemantau cuaca belum mengirim sinyal. Periksa daya atau koneksi alat.";
  } else if (aktif >= 5) {
    kelas = "status-bahaya";
    icon = "⚡";
    badge = "BAHAYA PETIR";
    title = "Aktivitas Petir Tinggi di Sekitar!";
    desc = `Terdeteksi ${aktif} sambaran dalam 30 detik terakhir. Segera berlindung di dalam ruangan dan jauhi area terbuka.`;
  } else if (petir10 > 0 || hujan === true) {
    kelas = "status-waspada";
    icon = "⚠️";
    badge = "WASPADA CUACA";
    if (petir10 > 0 && hujan === true) {
      title = "Hujan Disertai Petir Terdeteksi";
      desc = `Terdeteksi hujan dan ${petir10} petir dalam 10 menit terakhir. Sebaiknya tunda aktivitas di luar ruangan.`;
    } else if (petir10 > 0) {
      title = "Potensi Petir di Sekitar";
      desc = `Terdeteksi ${petir10} sambaran petir dalam 10 menit terakhir. Tetap waspada jika berada di area terbuka.`;
    } else {
      title = "Hujan Terdeteksi di Lokasi Alat";
      desc =
        "Sensor mendeteksi turunnya hujan. Siapkan payung atau jas hujan sebelum beraktivitas di luar.";
    }
  }

  hero.className = `status-hero ${kelas}`;
  setText("statusHeroIcon", icon);
  setText("statusHeroBadge", badge);
  setText("statusHeroTitle", title);
  setText("statusHeroDesc", desc);
}

// ---------- Indikator koneksi ----------

function setConnection(online) {
  const color = online ? "#22c55e" : "#ef4444";

  // Dipakai CSS untuk mewarnai titik status di sidebar
  document.body.dataset.connection = online ? "online" : "offline";

  document.querySelectorAll(".status-dot").forEach((dot) => {
    dot.style.background = color;
  });

  const topbarStatus = document.querySelector(".live-indicator");
  if (topbarStatus) {
    topbarStatus.innerHTML = online
      ? `<span class="status-dot" style="background:${color}"></span> SENSOR AKTIF`
      : `<span class="status-dot" style="background:${color}"></span> TERPUTUS`;
    topbarStatus.style.color = "";
    topbarStatus.classList.toggle("is-online", online);
    topbarStatus.classList.toggle("is-offline", !online);
  }

  const sidebarStatus = document.getElementById("systemStatusText");
  if (sidebarStatus) {
    sidebarStatus.textContent = online
      ? "Terhubung ke backend"
      : "Gagal koneksi backend";
  }

  if (!online) {
    updateStatusHero({ backendOnline: false, deviceOnline: false });
  }
}

// ---------- Overview ----------

function setSensor(id, aktif, teksAktif) {
  const element = $(id);
  if (!element) return;
  element.textContent = aktif ? teksAktif : "Belum ada data";
  element.className = aktif ? "pill pill-ok" : "pill pill-wait";
}

function formatJeda(detik) {
  return detik >= 120
    ? (detik / 60).toFixed(1) + " menit"
    : Math.round(detik) + " detik";
}

function updateOverview(data) {
  const seri = data.seri || [];
  const cuaca = data.cuaca_terbaru || {};
  const perangkat = (data.perangkat || [])[0] || null;
  const petir = data.petir_terbaru || []; // urut dari yang terbaru

  // Aktivitas sinyal
  const sinyal10 = seri.reduce((sum, item) => sum + item.n_event, 0);
  const petir10 = seri.reduce((sum, item) => sum + item.n_petir, 0);
  const aktif = seri.slice(-3).reduce((sum, item) => sum + item.n_petir, 0);

  setText("ovLightning", petir10);
  setText("ovTotal", data.total_petir ?? "—");

  const status = $("ovStatus");
  if (status) {
    status.textContent = aktif >= 5 ? "Ramai" : "Normal";
    status.className = aktif >= 5 ? "status-ramai" : "status-normal";
  }

  // Perangkat
  const deviceOnline = Boolean(
    perangkat && perangkat.connection_status === "online",
  );
  const device = $("ovDevice");
  if (device) {
    if (perangkat) {
      device.textContent = deviceOnline ? "Online" : "Offline";
      device.className = deviceOnline ? "status-online" : "status-offline";
      setText("ovDeviceNote", `Terakhir: ${perangkat.last_seen}`);
    } else {
      device.textContent = "—";
      device.className = "";
      setText("ovDeviceNote", "Menunggu sinyal pertama");
    }
  }

  // Cuaca: satu kartu per sensor
  const adaAngin = typeof cuaca.angin === "number";

  setNumber("ovTemp", formatNumber(cuaca.suhu));
  setNumber("ovPressure", formatNumber(cuaca.tekanan));

  // Hujan: di Overview cukup kata. Angkanya ada di halaman Weather.
  const hujan = kondisiHujan(cuaca.hujan);
  const rain = $("ovRain");

  if (rain) {
    rain.textContent = hujan === null ? "—" : hujan ? "Hujan" : "Tidak Hujan";
    rain.className =
      hujan === null ? "" : hujan ? "status-hujan" : "status-kering";
  }

  setText(
    "ovRainNote",
    hujan === null
      ? "Menunggu data rain sensor"
      : hujan
        ? "Hujan terdeteksi sensor"
        : "Tidak ada hujan terdeteksi",
  );

  setNumber("ovWind", formatNumber(cuaca.angin));
  setText(
    "ovWindNote",
    adaAngin ? "Dari sensor angin" : "Menunggu data sensor angin",
  );

  // Perbarui Kartu Status Utama (User Awam)
  updateStatusHero({
    backendOnline: true,
    deviceOnline,
    aktif,
    petir10,
    hujan,
  });

  // Ringkasan aktivitas
  setText("sumSignals", sinyal10);
  setText("sumLightning", petir10);
  setText("sumLast", petir.length ? jamWIB(petir[0].t) + " WIB" : "—");
  setText(
    "sumGap",
    petir.length >= 2
      ? formatJeda(
          (petir[0].t - petir[petir.length - 1].t) / (petir.length - 1),
        )
      : "—",
  );

  // Status sensor (aktif jika datanya benar-benar diterima)
  setSensor("stLightning", deviceOnline, "Menerima sinyal");
  setSensor(
    "stBmp",
    typeof cuaca.suhu === "number" || typeof cuaca.tekanan === "number",
    "Data diterima",
  );
  setSensor("stRain", typeof cuaca.hujan === "number", "Data diterima");
  setSensor("stWind", adaAngin, "Data diterima");

  drawChart(seri);
  drawRecent(data.terbaru || []);
}

// ---------- Grafik Overview: batang kapsul bertekstur ----------

let hatchBase = null;
let hatchPeak = null;

function hatchPattern(color) {
  const tile = document.createElement("canvas");
  tile.width = 8;
  tile.height = 8;

  const c = tile.getContext("2d");

  c.fillStyle = color;
  c.fillRect(0, 0, 8, 8);

  c.strokeStyle = "rgba(255, 255, 255, 0.3)";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(0, 8);
  c.lineTo(8, 0);
  c.moveTo(-2, 2);
  c.lineTo(2, -2);
  c.moveTo(6, 10);
  c.lineTo(10, 6);
  c.stroke();

  return c.createPattern(tile, "repeat");
}

// Indeks batang petir tertinggi (-1 jika semuanya nol)
function peakIndex(values) {
  let peak = -1;
  let max = 0;

  values.forEach((value, index) => {
    if (value > max) {
      max = value;
      peak = index;
    }
  });

  return peak;
}

// Gelembung angka di atas batang petir tertinggi
const peakLabelPlugin = {
  id: "peakLabel",

  afterDatasetsDraw(chart) {
    const petir = chart.data.datasets[0].data;
    const peak = peakIndex(petir);

    if (peak < 0) return;

    const bar = chart.getDatasetMeta(0).data[peak];
    const top = chart.getDatasetMeta(1).data[peak];

    if (!bar) return;

    const { ctx, chartArea } = chart;
    const y = Math.min(bar.y, top ? top.y : bar.y);
    const text = String(petir[peak]);

    ctx.save();
    ctx.font = '700 11px "Plus Jakarta Sans", system-ui, sans-serif';

    const width = ctx.measureText(text).width + 16;
    const height = 20;
    const x = Math.min(
      Math.max(bar.x, chartArea.left + width / 2),
      chartArea.right - width / 2,
    );
    const yTop = Math.max(y - height - 8, chartArea.top - 4);

    ctx.fillStyle = "#2563EB";
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x - width / 2, yTop, width, height, 10);
    } else {
      ctx.rect(x - width / 2, yTop, width, height);
    }
    ctx.fill();

    // segitiga kecil penunjuk
    ctx.beginPath();
    ctx.moveTo(bar.x - 4, yTop + height);
    ctx.lineTo(bar.x + 4, yTop + height);
    ctx.lineTo(bar.x, yTop + height + 5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, yTop + height / 2 + 1);
    ctx.restore();
  },
};

function drawChart(seri) {
  const canvas = $("activityChart");
  if (!canvas) return;

  if (typeof Chart === "undefined") {
    canvas.parentElement.textContent =
      "Grafik tidak bisa dimuat (Chart.js gagal dimuat).";
    return;
  }

  if (!hatchBase) {
    hatchBase = hatchPattern("#93C5FD");
    hatchPeak = hatchPattern("#2563EB");
  }

  const petir = seri.map((x) => x.n_petir);
  const peak = peakIndex(petir);

  const data = {
    labels: seri.map((x) => jamWIB(x.t)),
    datasets: [
      {
        type: "bar",
        label: "Ditebak petir",
        data: petir,
        backgroundColor: petir.map((_, i) =>
          i === peak ? hatchPeak : hatchBase,
        ),
        borderRadius: 4,
        borderSkipped: false,
        maxBarThickness: 14,
        stack: "a",
        yAxisID: "y",
      },
      {
        type: "bar",
        label: "Bukan petir",
        data: seri.map((x) => x.n_event - x.n_petir),
        backgroundColor: "#E2E8F0",
        borderRadius: 4,
        borderSkipped: false,
        maxBarThickness: 14,
        stack: "a",
        yAxisID: "y",
      },
      {
        type: "line",
        label: "Nilai rain sensor",
        data: seri.map((x) => x.hujan),
        borderColor: "#8B5CF6",
        borderWidth: 2,
        tension: 0.35,
        pointRadius: 0,
        spanGaps: true,
        yAxisID: "y2",
      },
    ],
  };

  if (!activityChart) {
    activityChart = new Chart(canvas, {
      data,
      plugins: [peakLabelPlugin],
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 24 } },
        plugins: { legend: { position: "top", align: "end" } },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            border: { display: false },
            ticks: { maxTicksLimit: 6 },
          },
          y: {
            stacked: true,
            beginAtZero: true,
            border: { display: false },
            ticks: { precision: 0 },
            title: { display: true, text: "jumlah sinyal" },
          },
          y2: {
            position: "right",
            beginAtZero: true,
            border: { display: false },
            grid: { drawOnChartArea: false },
            title: { display: true, text: "nilai rain sensor" },
          },
        },
      },
    });
  } else {
    activityChart.data = data;
    activityChart.update("none");
  }
}

function drawRecent(terbaru) {
  const body = $("ovRecentBody");
  if (!body) return;

  if (!terbaru.length) {
    body.innerHTML =
      '<tr><td colspan="3" class="text-center">Belum ada sinyal masuk</td></tr>';
    return;
  }

  body.innerHTML = terbaru
    .map((e) => {
      const pill =
        e.label === 1
          ? '<span class="pill pill-petir">Kandidat petir</span>'
          : e.label === 0
            ? '<span class="pill pill-lain">Bukan petir</span>'
            : "-";

      return `<tr><td>${e.jam}</td><td>${e.sig}</td><td>${pill}</td></tr>`;
    })
    .join("");
}

// ---------- Halaman Lightning ----------

function updateLightning(data) {
  const seri = data.seri || [];
  const petir = data.petir_terbaru || [];
  const aktif = seri.slice(-3).reduce((sum, item) => sum + item.n_petir, 0);

  setText("ltTotal", data.total_petir ?? "—");
  setText("ltLast", petir.length ? jamWIB(petir[0].t) + " WIB" : "—");
  setText(
    "ltStrength",
    petir.length ? String(petir[0].energi ?? petir[0].sig) : "—",
  );

  const status = $("ltStatus");
  if (status) {
    status.textContent = aktif >= 5 ? "Ramai" : "Normal";
    status.className = aktif >= 5 ? "status-ramai" : "status-normal";
  }

  upsertChart(
    "lightning",
    "lightningChart",
    {
      labels: seri.map((x) => jamWIB(x.t)),
      datasets: [
        {
          type: "bar",
          label: "Ditebak petir",
          data: seri.map((x) => x.n_petir),
          backgroundColor: "#2563EB",
          borderRadius: 4,
          borderSkipped: false,
          maxBarThickness: 14,
        },
      ],
    },
    {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { maxTicksLimit: 8 } },
        y: {
          beginAtZero: true,
          ticks: { precision: 0 },
          title: { display: true, text: "jumlah sinyal" },
        },
      },
    },
  );

  const body = $("ltRecordsBody");
  if (body) {
    body.innerHTML = petir.length
      ? petir
          .map(
            (e) =>
              `<tr><td>${jamWIB(e.t)}</td><td>${e.energi ?? e.sig ?? "—"}</td><td>${e.jarak_km ?? "—"} km</td></tr>`,
          )
          .join("")
      : '<tr><td colspan="3" class="text-center">Belum ada sinyal petir</td></tr>';
  }
}

// ---------- Halaman Weather ----------

function updateWeather(data) {
  const cuaca = data.cuaca_terbaru || {};
  const riwayat = data.cuaca_riwayat || [];

  setText("wxTemp", formatNumber(cuaca.suhu));
  setText("wxPressure", formatNumber(cuaca.tekanan));
  setText("wxRain", formatRain(cuaca.hujan));

  const kondisi = kondisiHujan(cuaca.hujan);
  setText(
    "wxRainNote",
    kondisi === null
      ? "Menunggu data rain sensor"
      : (kondisi ? "Hujan terdeteksi" : "Tidak hujan") +
          " · nilai dari rain sensor",
  );

  // Kecepatan angin: server belum mengirim field "angin".
  // Selama belum ada, kartu menampilkan "—" dan catatan menunggu.
  const adaAngin = typeof cuaca.angin === "number";
  setText("wxWind", formatNumber(cuaca.angin));
  setText(
    "wxWindNote",
    adaAngin ? "Dari sensor angin" : "Menunggu data sensor angin",
  );

  upsertChart(
    "weather",
    "weatherChart",
    {
      labels: riwayat.map((x) => jamWIB(x.t)),
      datasets: [
        {
          label: "Nilai rain sensor",
          data: riwayat.map((x) => x.hujan),
          borderColor: "#0EA5E9",
          borderWidth: 2,
          tension: 0.35,
          pointRadius: 0,
          spanGaps: true,
          yAxisID: "y",
        },
        {
          label: "Suhu (°C)",
          data: riwayat.map((x) => x.suhu),
          borderColor: "#F59E0B",
          borderWidth: 2,
          tension: 0.35,
          pointRadius: 0,
          spanGaps: true,
          yAxisID: "y2",
        },
      ],
    },
    {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { ticks: { maxTicksLimit: 8 } },
        y: {
          beginAtZero: true,
          title: { display: true, text: "nilai rain sensor" },
        },
        y2: {
          position: "right",
          grid: { drawOnChartArea: false },
          title: { display: true, text: "suhu (°C)" },
        },
      },
    },
  );

  const body = $("wxRecordsBody");
  if (body) {
    body.innerHTML = riwayat.length
      ? riwayat
          .slice(-10)
          .reverse()
          .map(
            (x) =>
              `<tr><td>${jamWIB(x.t)}</td><td>${formatRain(x.hujan)}</td><td>${formatNumber(x.suhu)}</td><td>${formatNumber(x.tekanan)}</td></tr>`,
          )
          .join("")
      : '<tr><td colspan="4" class="text-center">Belum ada pengukuran cuaca</td></tr>';
  }
}

// ---------- Halaman Devices ----------

function updateDevices(data) {
  const perangkat = data.perangkat || [];

  renderDeviceStatistics(perangkat);
  renderDeviceTable(perangkat);
  renderDeviceInfo(perangkat[0] || null);
  updateMapDevice(
    perangkat[0] || null,
    data.petir_terbaru || [],
    data.server_time,
  );

  setText("lastCommunication", perangkat.length ? perangkat[0].last_seen : "—");
}

// ---------- Pengambilan data ----------

async function fetchDashboardData() {
  try {
    const response = await fetch(`${BACKEND_URL}/ringkasan?bucket=10&n=60`);

    if (!response.ok) throw new Error("HTTP " + response.status);

    const data = await response.json();

    updateOverview(data);
    updateLightning(data);
    updateWeather(data);
    updateDevices(data);

    setConnection(true);

    if (data.status !== "online") {
      const top = document.querySelector(".live-indicator");
      if (top) {
        top.innerHTML = `<span class="status-dot"></span> SENSOR MATI`;
        top.classList.replace("is-online", "is-offline");
      }
      setText("systemStatusText", "Server aktif, sensor mati");
      document.body.dataset.connection = "offline";
      document.querySelectorAll(".status-dot").forEach((dot) => {
        dot.style.background = "#ef4444";
      });
    }
  } catch (error) {
    console.error("Gagal ambil data:", error);
    setConnection(false);
  }
}
initMap();

fetchDashboardData();
setInterval(fetchDashboardData, REFRESH_MS);
