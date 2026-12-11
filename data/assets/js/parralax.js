// ========================================
// INTERAKTIF PARALLAX — STORM WATCH
// ========================================

function initCardParallax() {
  // Target semua kartu interaktif di Overview & halaman detail
  const selector =
    ".status-hero, .sw-card--interactive, .ov-tile, .stat-card";
  const cards = document.querySelectorAll(selector);

  cards.forEach((card) => {
    card.classList.add("parallax-card");

    // Efek tilt lebih halus untuk banner lebar (#statusHero)
    const maxTilt = card.classList.contains("status-hero") ? 3 : 6;

    card.addEventListener("mousemove", (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      const centerX = rect.width / 2;
      const centerY = rect.height / 2;

      const rotateX = ((y - centerY) / centerY) * -maxTilt;
      const rotateY = ((x - centerX) / centerX) * maxTilt;

      // Update posisi efek cahaya (spotlight) mengikuti kursor
      card.style.setProperty("--mouse-x", `${x}px`);
      card.style.setProperty("--mouse-y", `${y}px`);

      card.style.transform = `perspective(900px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) scale3d(1.015, 1.015, 1.015)`;
    });

    card.addEventListener("mouseleave", () => {
      card.style.transform =
        "perspective(900px) rotateX(0deg) rotateY(0deg) scale3d(1, 1, 1)";
    });
  });
}

// Efek Scroll Parallax halus pada header halaman
function initScrollParallax() {
  const headers = document.querySelectorAll(".ov-header, .welcome-section");
  if (!headers.length) return;

  window.addEventListener(
    "scroll",
    () => {
      const scrollY = window.scrollY;
      headers.forEach((el) => {
        // Geser halus & sedikit memudar saat di-scroll ke bawah
        const offset = Math.min(scrollY * 0.15, 30);
        el.style.transform = `translate3d(0, ${offset}px, 0)`;
      });
    },
    { passive: true },
  );
}

// Aktifkan hanya di perangkat dengan kursor (desktop/laptop) & hormati setting aksesibilitas
const isDesktopPointer = window.matchMedia("(pointer: fine)").matches;
const prefersReducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)",
).matches;

if (isDesktopPointer && !prefersReducedMotion) {
  document.addEventListener("DOMContentLoaded", () => {
    initCardParallax();
    initScrollParallax();
  });
}

// ========================================
// ANIMASI KARTU MUNCUL DELAY DARI BAWAH
// ========================================

function animateSectionCards(section) {
  if (!section) return;

  const selector = ".status-hero, .sw-card, .stat-card, .panel-card";
  const cards = section.querySelectorAll(selector);

  cards.forEach((card, index) => {
    // Reset posisi ke bawah
    card.classList.remove("is-visible");
    card.classList.add("reveal-card");

    // Jeda 80ms per kartu (kartu 1: 0ms, kartu 2: 80ms, dst.)
    const delay = index * 120;
    card.style.transitionDelay = `${delay}ms`;

    // Trigger animasi naik di frame berikutnya
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        card.classList.add("is-visible");
      });
    });

    // Bersihkan delay setelah animasi selesai agar hover/tilt tetap responsif
    setTimeout(() => {
      card.style.transitionDelay = "0ms";
      card.classList.remove("reveal-card", "is-visible");
    }, delay + 600);
  });
}

function initCardReveal() {
  // 1. Jalankan saat web pertama kali dibuka (halaman yang sedang aktif)
  const activeSection = document.querySelector(".page-section:not(.d-none)");
  animateSectionCards(activeSection);

  // 2. Jalankan ulang tiap kali pindah menu di sidebar atau klik kartu
  document.querySelectorAll(".sw-nav__link, [data-goto]").forEach((link) => {
    link.addEventListener("click", () => {
      setTimeout(() => {
        const currentSection = document.querySelector(
          ".page-section:not(.d-none)",
        );
        animateSectionCards(currentSection);
      }, 30);
    });
  });
}

// Jalankan di semua perangkat (termasuk HP), kecuali jika user mematikan animasi di OS
if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.addEventListener("DOMContentLoaded", initCardReveal);
}