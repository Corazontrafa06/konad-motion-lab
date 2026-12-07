# Konad Motion Lab

Studio 3D Konad untuk melihat rig, memutar klip, mengubah video lokal menjadi animasi badan, dan mengekspor GLB. Repositori ini menyimpan source serta salinan persis release `hosted-02` yang sudah dipublikasikan. Pengguna meminta repositori GitHub ini dibuka untuk publik; source dan model yang disertakan dapat diunduh siapa pun.

Situs aktif: https://konad-motion-lab.vercel.app/

## Fitur

- Model bawaan Konad SF4-66: **66 tulang (23 badan + 30 jari + 6 twist lengan/paha + 4 weapon socket + 3 kontak/aim), 30.027 triangle, PBR AO aktif**, dilengkapi **4 klip contoh gerak 30 fps** (`CombatIdle`, `JabCross`, `RoundhouseKick`, `HookUppercut`) dengan kepalan tinju penuh dan pijakan lantai terkunci. Model baseline statis 53 tulang tetap disimpan di `assets/Konad-Fighter-Static-53.glb`.
- Kamera orbit/sentuh, preset depan/samping/belakang/tiga perempat, skeleton, wireframe, grid, dan screenshot.
- Pemutar klip dengan seek, kecepatan, loop, dan urutan klip.
- Impor GLB lokal; pilih video lokal → Live mocap atau Bake animasi → export GLB.
- Smoothing adaptif (One-Euro style), mirror, offset pinggul (vertikal + lateral), stabilisasi lantai kaki, FPS hingga 30 fps, hapus klip, dan mapping tulang manual.
- MediaPipe Pose CPU (`Pose Full` akurat sebagai default + `Pose Lite` cepat) di-host dari origin situs sendiri, tanpa CDN pihak ketiga.
- Demo opsional rig25 berisi Jab, Cross, Hook, dan FrontKick. Demo ini memakai model lama yang berbeda, bukan gerakan yang sudah diretarget ke model rig53.

## Pakai salinan yang sudah jadi

Memerlukan Node.js 20 atau lebih baru. Release yang disertakan dapat langsung dijalankan tanpa mengunduh dependency build:

```sh
git clone https://github.com/Corazontrafa06/konad-motion-lab.git
cd konad-motion-lab
node tools/verify-release.cjs
node tools/serve.cjs
```

Buka http://127.0.0.1:4173/ dari perangkat yang sama. Server lokal hanya mendengarkan loopback dan tidak menerima upload. Gunakan `PORT=4174 node tools/serve.cjs` untuk port lain.

`dist/hosted-02/index.html` juga dapat dibuka langsung untuk viewer model embedded, tetapi engine mocap dan demo eksternal membutuhkan seluruh folder pendamping melalui HTTP(S).

## Build dari source

```sh
npm ci
npm test
npm run build
npm run verify:release
npm start
```

Dependency dikunci: Three.js `0.180.0` dan esbuild `0.25.12`. `package-lock.json` disertakan. Build hanya menulis sepuluh file allowlist ke `dist/hosted-02/` dan manifest ke `reports/`; tidak membaca folder proyek game lain.

`npm test` menjalankan tiga suite unit test. `npm run verify:release` membandingkan byte dan SHA256 terhadap release asli; ini gate kesetaraan salinan, bukan penilaian visual. Jika source memang diubah, checksum release tentu dapat berubah; pertahankan manifest awal sebagai bukti baseline, jangan mengubahnya hanya agar pemeriksaan tampak lulus.

## Struktur

- `src/`: viewer, player, validasi GLB, retargeting, dan mocap.
- `web/`: template HTML, panel, dan CSS.
- `assets/`: GLB rig SF4-66 aktif, baseline rig53 asli, dan demo rig25 untuk rebuild.
- `vendor/mediapipe/`: engine JavaScript, WASM, dan model Pose Lite.
- `tests/`: tiga suite unit test.
- `dist/hosted-02/`: salinan release siap dilayani melalui HTTP(S).
- `verification/`: manifest release awal dan batas verifikasi.
- `reference/` dan `LICENSES.txt`: metadata serta lisensi dependency pihak ketiga.

Source di `src/` dan `web/` dipertahankan tanpa perubahan. Penyesuaian hanya pada jalur dependency/build dan import unit test agar repositori ini mandiri.

## Alur mocap

1. Pilih video lokal dan rentang maksimum 30 detik.
2. Periksa mapping, smoothing, mirror, dan FPS.
3. Klik Live mocap untuk preview atau Bake animasi untuk menambah klip.
4. Putar/periksa klip lalu export GLB untuk menyimpan model dan animasi.

Model bawaan memang statis; tombol Putar tidak aktif sebelum ada klip. Hasil bake tersimpan di sesi browser sampai diekspor.

## Privasi dan batas

GLB dan video pilihan pengunjung diproses di browser, tanpa upload endpoint, login, atau akses kamera. Model bawaan/demo dan engine memang merupakan aset publik dari situs aktif. Video pribadi, fixture QA, kredensial, file Blender, dan source proyek game lain tidak disertakan.

Mocap memakai direction + pole-vector twist (siku/lutut) + orientasi kepala 3-DOF + stabilisasi lantai kaki, bukan finger capture atau root travel penuh. Tulang jari rig53 tetap ada, tetapi tidak digerakkan oleh pose engine.

Batas input: video maksimum 200 MiB; trim maksimum 30 detik; bake 12–30 fps dan maksimum 901 sampel; inferensi sisi maksimum 640 piksel. Live dibatasi maksimum 15 fps dan opsi smoothing/mirror/pinggul dapat diubah langsung saat live. Bake membutuhkan sedikitnya dua deteksi dan cakupan minimal 65%; celah deteksi di tengah diinterpolasi halus (SLERP/LERP), kegagalan atau pembatalan mempertahankan klip sebelumnya.

Lolos unit test/checksum tidak membuktikan kualitas artistik, deformasi sempurna untuk semua gerakan, atau kinerja Android fisik. Rincian batas bukti berada di `verification/README.md`.

## Hosting

Publikasikan **hanya** `dist/hosted-02/`. Di Vercel, folder tersebut berisi konfigurasi header keamanan untuk deployment statis. Jangan menjadikan root seluruh proyek game sebagai direktori publik.

Pembuatan backup GitHub ini tidak menghubungkan deployment otomatis, membuat deployment baru, atau mengubah situs Vercel yang sudah aktif.

## Lisensi

Tidak ada lisensi open-source baru yang diberikan untuk source/model proyek ini. Lisensi komponen pihak ketiga tetap berlaku dan disertakan di `LICENSES.txt`; jangan menafsirkan repositori ini sebagai pemberian hak umum atas semua aset.
