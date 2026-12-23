/* UBP Storm Watch – Peringatan Dini
 * Membaca /ringkasan dari server FastAPI, menilai kondisi, menampilkan banner + riwayat.
 */
(function () {
  const CONFIG = {
    // sama dengan api.js: relatif jika dibuka dari server.py (port 8000), selain itu ke host:8000
    endpoint: (location.port === "8000" ? "" : `http://${location.hostname || "127.0.0.1"}:8000`) + "/ringkasan",
    intervalMs: 3000,
    strikeActiveMin: 30,          // petir dianggap aktif sekian menit sejak sambaran terakhir
    lightningKm: { waspada: 20, siaga: 10, bahaya: 5 },   // jarak sambaran (km), makin dekat makin berbahaya
    windMs: { waspada: 8, siaga: 14, bahaya: 20 },        // kecepatan angin (m/s)
    pressureDropHpa: { waspada: 1.5, siaga: 3, bahaya: 5 }, // penurunan tekanan dalam 30 menit
    sound: true
  };

  // Pemetaan field JSON dari endpoint /ringkasan server.py
  const FIELD_MAP = {
    strikeCount: ["total_petir", "lightning.count", "petir.jumlah", "lightning_count", "strikes"],
    strikeKm:    ["petir_terbaru.0.jarak_km", "jarak_km", "lightning.distance", "petir.jarak", "distance"],
    wind:        ["cuaca_terbaru.angin", "wind.speed", "wind_ms"],
    pressure:    ["cuaca_terbaru.tekanan", "weather.pressure", "bmp.pressure", "pressure", "tekanan"],
    rain:        ["cuaca_terbaru.rain_status", "rain_status", "rain.status", "rain"]
  };

  const LEVELS = [
    { name: "Aman",    cls: "ew-aman",    text: "Tidak ada ancaman cuaca ekstrem." },
    { name: "Waspada", cls: "ew-waspada", text: "Pantau terus kondisi cuaca." },
    { name: "Siaga",   cls: "ew-siaga",   text: "Hentikan aktivitas di luar ruangan." },
    { name: "Bahaya",  cls: "ew-bahaya",  text: "Segera berlindung di dalam gedung." }
  ];

  const root = document.getElementById("early-warning");
  if (!root) return;

  const state = { lastCount: null, lastStrike: null, pressures: [], level: -1, history: [] };

  const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
  const pick = (obj, key) => {
    for (const p of FIELD_MAP[key]) {
      const v = get(obj, p);
      if (v !== undefined && v !== null && v !== "") return v;
    }
    return null;
  };
  const rank = (value, t, lowerIsWorse) => {
    const hit = (limit) => (lowerIsWorse ? value <= limit : value >= limit);
    if (hit(t.bahaya)) return 3;
    if (hit(t.siaga)) return 2;
    if (hit(t.waspada)) return 1;
    return 0;
  };

  function evaluate(d, now) {
    const reasons = [];
    const add = (lvl, msg) => { if (lvl > 0) reasons.push({ lvl, msg }); };

    // Petir
    const count = Number(pick(d, "strikeCount"));
    const km = Number(pick(d, "strikeKm"));
    if (!isNaN(count)) {
      if (state.lastCount !== null && count > state.lastCount) {
        state.lastStrike = { time: now, km: isNaN(km) ? null : km };
      }
      state.lastCount = count;
    } else if (!isNaN(km) && km > 0) {
      state.lastStrike = { time: now, km };
    }
    if (state.lastStrike && state.lastStrike.km != null &&
        now - state.lastStrike.time < CONFIG.strikeActiveMin * 60000) {
      add(rank(state.lastStrike.km, CONFIG.lightningKm, true),
          `Petir terdeteksi ${state.lastStrike.km} km dari sensor`);
    }

    // Angin
    const wind = Number(pick(d, "wind"));
    if (!isNaN(wind) && wind > 0) add(rank(wind, CONFIG.windMs, false), `Angin kencang ${wind.toFixed(1)} m/s`);

    // Tekanan turun cepat
    const p = Number(pick(d, "pressure"));
    if (!isNaN(p) && p > 0) {
      state.pressures.push({ t: now, p });
      state.pressures = state.pressures.filter((x) => now - x.t <= 30 * 60000);
      const drop = Math.max(...state.pressures.map((x) => x.p)) - p;
      add(rank(drop, CONFIG.pressureDropHpa, false), `Tekanan turun ${drop.toFixed(1)} hPa dalam 30 menit`);
    }

    // Hujan
    const rain = pick(d, "rain");
    if (rain !== null) {
      const s = String(rain).toLowerCase();
      if (s.includes("deras") || s.includes("lebat")) add(2, "Hujan deras");
      else if (s.includes("hujan") && !s.includes("tidak")) add(1, "Hujan terdeteksi");
    }

    const level = reasons.reduce((m, r) => Math.max(m, r.lvl), 0);
    return { level, reasons };
  }

  function beep() {
    if (!CONFIG.sound) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator();
      o.frequency.value = 880;
      o.connect(ctx.destination);
      o.start();
      o.stop(ctx.currentTime + 0.4);
    } catch (e) { /* browser memblokir audio sebelum ada interaksi */ }
  }

  function render({ level, reasons }, now) {
    const L = LEVELS[level];
    const list = reasons.length
      ? reasons.map((r) => `<li>${r.msg}</li>`).join("")
      : "<li>Semua sensor dalam batas normal</li>";
    const hist = state.history.slice(0, 5)
      .map((h) => `<li>${h.time} – ${h.name}</li>`).join("");
    root.innerHTML = `
      <div class="ew-banner ${L.cls}" role="${level >= 2 ? "alert" : "status"}">
        <div class="ew-level">${L.name}</div>
        <div class="ew-body">
          <div class="ew-text">${L.text}</div>
          <ul class="ew-reasons">${list}</ul>
        </div>
        <details class="ew-history"><summary>Riwayat</summary><ul>${hist || "<li>Belum ada perubahan</li>"}</ul></details>
      </div>`;
  }

  async function tick() {
    const now = Date.now();
    try {
      const res = await fetch(CONFIG.endpoint, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      if (json.status === "offline") throw new Error("alat offline");
      const result = evaluate(json, now);
      if (result.level !== state.level) {
        if (state.level !== -1) {
          state.history.unshift({ time: new Date(now).toLocaleTimeString("id-ID"), name: LEVELS[result.level].name });
          if (result.level > state.level && result.level >= 2) beep();
        }
        state.level = result.level;
      }
      render(result, now);
    } catch (e) {
      root.innerHTML = `<div class="ew-banner ew-putus">Data sensor tidak terbaca. Periksa koneksi server/ESP32.</div>`;
    }
  }

  tick();
  setInterval(tick, CONFIG.intervalMs);
})();