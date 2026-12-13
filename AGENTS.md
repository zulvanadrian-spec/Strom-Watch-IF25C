# AGENTS.md — Storm Watch UBP

## Konteks proyek
Ini adalah proyek PlatformIO/embedded. Dari struktur workspace:
- `src/`: firmware utama.
- `include/`: header.
- `lib/`: library lokal.
- `test/`: pengujian.
- `data/`: aset/dashboard web yang disajikan perangkat.
- `platformio.ini`: konfigurasi build PlatformIO.

Jangan mengasumsikan proyek memakai React, Vite, Next.js, TypeScript, atau Tailwind. Pertahankan stack dan pola yang sudah ada.

## Aturan kerja
1. Sebelum mengubah kode, periksa `platformio.ini`, struktur folder, dan file terkait.
2. Untuk dashboard, periksa file di `data/` dan pertahankan HTML/CSS/JavaScript yang sudah dipakai.
3. Untuk firmware, periksa `src/`, `include/`, dan library yang benar-benar tersedia.
4. Jangan menambah dependency/library sebelum menjelaskan alasan dan memastikan kompatibilitas PlatformIO.
5. Untuk perubahan lebih dari dua file, tampilkan rencana singkat terlebih dahulu.
6. Lakukan perubahan sekecil mungkin. Jangan menghapus fitur, endpoint, sensor, konfigurasi pin, atau alur komunikasi yang sudah ada tanpa persetujuan.
7. Jangan mengarang hasil sensor, data cuaca, API, atau struktur perangkat. Tandai asumsi dan minta klarifikasi bila diperlukan.
8. Jangan menaruh kredensial, token, atau password di source code.
9. Setelah perubahan firmware, jalankan/verifikasi build PlatformIO jika toolchain tersedia. Setelah perubahan dashboard, periksa konsol/browser dan pastikan integrasi dengan firmware tetap sesuai.
10. Jelaskan file yang diubah, alasan, cara menguji, dan risiko yang masih tersisa.

## Aktivasi skill
Gunakan `.agents/skills/ui-ux-pro-max/SKILL.md` saat mendesain, mereview, atau memperbaiki dashboard.
Gunakan `.agents/skills/frontend-design/SKILL.md` sebelum menetapkan arah visual baru.
Gunakan `.agents/skills/grill-me/SKILL.md` secara opsional saat keputusan fitur/arsitektur belum jelas.
Gunakan `.agents/skills/enhance-prompt/SKILL.md` saat menyiapkan prompt untuk Google Stitch.

## Batasan penting
Skill UI hanya berlaku pada antarmuka di `data/`. Jangan menerapkan aturan frontend ke firmware C/C++ di `src/`.
Jangan menjalankan pipeline yang mengonversi proyek menjadi React/Vite kecuali pengguna secara eksplisit meminta migrasi tersebut.
