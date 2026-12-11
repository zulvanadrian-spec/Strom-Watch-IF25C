// ========================================
// UBP STORM WATCH
// Dashboard Interaction (Tahap 1: kerangka)
// ========================================

// 1. ELEMEN HTML
const sidebar = document.getElementById("sidebar");
const sidebarOverlay = document.getElementById("sidebarOverlay");
const menuToggle = document.getElementById("menuToggle");
const sidebarClose = document.getElementById("sidebarClose");
const pageTitle = document.getElementById("pageTitle");

const MOBILE_MAX_WIDTH = 768;

function isMobile() {
  return window.innerWidth <= MOBILE_MAX_WIDTH;
}

// 2. SIDEBAR
// Desktop : sidebar dikecilkan / dibesarkan (class "collapsed")
// HP/Tablet: sidebar muncul sebagai panel (class "show") + overlay

function openSidebar() {
  sidebar.classList.add("show");
  sidebarOverlay.classList.add("active");
  menuToggle.setAttribute("aria-expanded", "true");
  sidebarClose.focus();
}

function closeSidebar() {
  sidebar.classList.remove("show");
  sidebarOverlay.classList.remove("active");

  if (isMobile()) {
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.focus();
  }
}

// Hanya SATU listener untuk tombol menu
menuToggle.addEventListener("click", () => {
  if (isMobile()) {
    if (sidebar.classList.contains("show")) {
      closeSidebar();
    } else {
      openSidebar();
    }
  } else {
    sidebar.classList.toggle("collapsed");

    menuToggle.setAttribute(
      "aria-expanded",
      String(!sidebar.classList.contains("collapsed")),
    );
  }
});

// Tutup panel jika overlay diklik atau tombol Escape ditekan
sidebarOverlay.addEventListener("click", closeSidebar);
sidebarClose.addEventListener("click", closeSidebar);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && sidebar.classList.contains("show")) {
    closeSidebar();
  }
});

// Rapikan kondisi saat ukuran layar berubah
window.addEventListener("resize", () => {
  if (isMobile()) {
    menuToggle.setAttribute(
      "aria-expanded",
      String(sidebar.classList.contains("show")),
    );
  } else {
    closeSidebar();
    menuToggle.setAttribute(
      "aria-expanded",
      String(!sidebar.classList.contains("collapsed")),
    );
  }
});

// Laptop kecil / tablet landscape: mulai dengan sidebar mengecil
// supaya area konten tetap lega
if (!isMobile() && window.innerWidth < 1100) {
  sidebar.classList.add("collapsed");
  menuToggle.setAttribute("aria-expanded", "false");
}

// 3. NAVIGASI HALAMAN
const navigationLinks = document.querySelectorAll(".sw-nav__link");
const pages = document.querySelectorAll(".page-section");

// Saat sidebar mengecil hanya ikon yang terlihat,
// jadi nama menu dipasang sebagai tooltip.
navigationLinks.forEach((link) => {
  link.setAttribute(
    "title",
    link.querySelector(".sw-nav__label").textContent.trim(),
  );
});

// Tampilkan satu halaman berdasarkan id-nya (dipakai menu sidebar
// dan kartu/tautan di halaman Overview)
function showPage(targetId) {
  const targetPage = document.getElementById(targetId);

  // Jika halaman belum ada, jangan lanjutkan
  if (!targetPage || !targetPage.classList.contains("page-section")) {
    return;
  }

  pages.forEach((page) => page.classList.add("d-none"));
  targetPage.classList.remove("d-none");

  // Grafik yang dibuat saat halaman tersembunyi perlu ukuran ulang
  window.dispatchEvent(new Event("resize"));

  // Memberi tahu modul lain (misalnya peta) bahwa halaman berganti
  document.dispatchEvent(
    new CustomEvent("pagechange", { detail: { id: targetId } }),
  );

  navigationLinks.forEach((item) => {
    const isTarget = item.getAttribute("href") === "#" + targetId;

    item.classList.toggle("is-active", isTarget);

    if (isTarget) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }

    if (isTarget) {
      pageTitle.textContent = item.querySelector(".sw-nav__label").textContent;
    }
  });

  // Di HP, tutup panel setelah memilih menu
  if (isMobile()) {
    closeSidebar();
  }

  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Menu sidebar
navigationLinks.forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    showPage(link.getAttribute("href").substring(1));
  });
});

// Kartu dan tautan "Lihat detail" (atribut data-goto)
document.querySelectorAll("[data-goto]").forEach((element) => {
  element.addEventListener("click", (event) => {
    event.preventDefault();
    showPage(element.dataset.goto);
  });
});

// 4. ACCORDION "MAIN MENU"
// Tertutup secara default. Tombol dan daftar menu saling terhubung
// lewat aria-expanded dan class "is-open".
const mainMenuToggle = document.getElementById("mainMenuToggle");
const mainMenuList = document.getElementById("mainMenuList");

mainMenuToggle.addEventListener("click", () => {
  const willOpen = mainMenuToggle.getAttribute("aria-expanded") !== "true";

  mainMenuToggle.setAttribute("aria-expanded", String(willOpen));
  mainMenuList.classList.toggle("is-open", willOpen);
});

// 5. JAM DAN TANGGAL
// Tanggal bisa tampil di beberapa tempat, jadi dicari dengan selector
function updateClock() {
  const now = new Date();

  const timeElement = document.getElementById("currentTime");

  if (timeElement) {
    timeElement.textContent = now.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  const dateText = now.toLocaleDateString("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  document
    .querySelectorAll("#currentDate, .current-date-text")
    .forEach((element) => {
      element.textContent = dateText;
    });
}

updateClock();
setInterval(updateClock, 1000);

console.log("UBP Storm Watch Dashboard berhasil dimuat");
