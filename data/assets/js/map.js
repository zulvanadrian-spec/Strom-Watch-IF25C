document.addEventListener("DOMContentLoaded", () => {
  const mapEl = document.getElementById("stormMap");
  if (!mapEl || typeof L === "undefined") return;

  // Koordinat default Kabupaten Karawang (UBP Karawang)
  const lat = -6.3227;
  const lng = 107.3376;

  const map = L.map("stormMap").setView([lat, lng], 14);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);

  L.marker([lat, lng])
    .addTo(map)
    .bindPopup("<b>UBP Storm Watch Node 1</b><br>Lokasi Pemantau Cuaca & Petir")
    .openPopup();

  const nameEl = document.getElementById("mapDeviceName");
  const coordsEl = document.getElementById("mapCoords");
  if (nameEl) nameEl.textContent = "UBP Storm Watch Node 1 (COM5)";
  if (coordsEl) coordsEl.textContent = `${lat}, ${lng}`;

  // Perbaiki ukuran peta saat tab #map diklik
  document.querySelectorAll('[href="#map"], [data-goto="map"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      setTimeout(() => map.invalidateSize(), 200);
    });
  });
});