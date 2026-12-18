# Survey SC Geospatial Dashboard (`sc-dashboard`)

Aplikasi WebGIS mandiri untuk **Tim Mining Survey & Geotech Ceria Corp** yang memiliki 2 tampilan terpisah (**Sample Check (SC)** dan **Patok Monitoring Geotech**): memvisualisasikan titik koordinat survei `X, Y, Z` (`UTM Zone 51S / EPSG:32751`) beserta data kadar lab **`Ni, Fe, MgO, SiO2`**, label kolom `ID`, filter multi-kriteria, *upload* mingguan (`.xlsx` / `.csv`) berotorisasi Active Directory grup **`Survey-Admin`**, manajemen sanitasi & edit `Lokasi` manual, **Patok Monitoring Lereng (Geotech)** lengkap dengan grafik *Time Series* & *Radius Pergeseran*, **Historical Weekly Orthophoto** dari mount NAS (`YYYY-WeekWW.kmz` / `.tif` / `.ecw`), serta **Overlay Terrain / DEM LiDAR** (Hillshade 2D & 3D Terrain dari GeoTIFF `yymmdd_dem_area.tiff`).

> Catatan: aplikasi ini berjalan di host Docker yang sama dengan cluster NetOps Ceria Corp, tetapi **bukan** bagian dari dashboard NetOps (domain: survey mining). Standar keamanan & modernisasi web yang dipakai tetap sama dengan NetOps — lihat `AGENTS.md` dan `Master Blueprint NetOps Ceria Corp.md` §6, §7, §10.

---

## 1. Arsitektur & Port Deployment (`172.18.33.54`)

| Environment | Compose file | Container App | Container DB | URL | Port |
|---|---|---|---|---|---|
| Production | `docker-compose.yml` | `sc-dashboard` | `sc-dashboard-db` | `http://172.18.33.54:8105` | `8105` |
| Development | `docker-compose.dev.yml` | `sc-dashboard-dev` | `sc-dashboard-db-dev` | `http://172.18.33.54:7105` | `7105` → `8105` |

- **Database:** `postgis/postgis:17-3.5-alpine` (PostgreSQL 17 + PostGIS 3.5).
  Naik dari `16-3.4-alpine` untuk menutup backlog CVE hasil scan Arcane; `-alpine` menjaga ukuran image.
- **Network:** `netops` (**external**), nama aktual dari `DOCKER_NETWORK` (default `netops_netops`).
  Aplikasi tidak membuat network sendiri, sehingga Nginx Proxy Manager / `netops-portal` dapat menjangkaunya di network yang sama.
- **Volume runtime:** `./db-data`, `./tile-cache`, `./uploads-archive` (+ varian `*-dev`), dan mount read-only NAS orthophoto.

---

## 2. Prasyarat: `.env` bersifat WAJIB

Tidak ada lagi password atau secret default di source code. `docker-compose.yml`, `docker-compose.dev.yml`, `app.py`, dan `db.py` membaca nilai dari environment dan **gagal start** bila kosong.

```bash
cd /opt/sc-dashboard
cp .env.example .env
nano .env
```

Empat variabel berikut **wajib** diisi (`${VAR:?...}` di compose):

| Variabel | Dipakai untuk | Cara membuat |
|---|---|---|
| `SC_DB_PASS` | `POSTGRES_PASSWORD` (service DB) **dan** `DB_PASS` (app) | `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| `SC_SECRET_KEY` | `SECRET_KEY` — penandatangan cookie sesi Flask | `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
| `SC_ADMIN_PASSWORD` | `ADMIN_PASSWORD` — bootstrap akun admin lokal saat LDAP tidak aktif | `python -c "import secrets; print(secrets.token_urlsafe(18))"` |
| `SC_API_KEY` | `SC_API_KEY` — integrasi `X-API-Key` / `Bearer` untuk n8n & dashboard BoD Jakarta | `python -c "import secrets; print(secrets.token_urlsafe(32))"` |

Variabel non-rahasia (`TZ`, `UTM_EPSG`, `DOCKER_NETWORK`, `SC_DB_NAME`, `SC_DB_USER`, `AD_*`, `NAS_ORTHO_PATH*`, `MAX_TILE_CACHE_GB`) tetap punya default yang aman.

> `.env` sudah masuk `.gitignore` **dan** `.dockerignore` — nilai asli tidak ikut ter-build ke dalam image.
> Jika ada yang tidak diisi, container berhenti dengan pesan `SC_DB_PASS wajib diisi di file .env` (compose) atau `Environment variable SECRET_KEY wajib diisi` (aplikasi). Itu perilaku yang diharapkan, bukan bug.

---

## 3. Cara Deploy di Server `172.18.33.54`

```bash
# 1. Salin folder sc-dashboard ke server, misal /opt/sc-dashboard
# 2. Siapkan .env (lihat bagian 2)
# 3. Build ulang tanpa cache lokal agar base image ikut ter-update
docker compose build --pull --no-cache

# 4. Jalankan stack
docker compose up -d                      # Production  -> :8105
docker compose -f docker-compose.dev.yml up -d   # Development -> :7105
```

Saat pertama kali menyala, sistem otomatis membuat/memigrasi skema PostGIS (termasuk kolom kadar `ni, fe, mgo, sio2` & tabel `location_aliases`), men-sanitasi ulang nama `Lokasi` eksisting, serta mengimpor data awal dari `seed/Export_Survey_SC.csv` (fallback `seed/Database_Survey-SC_2026.xlsx`) bila tabel masih kosong.

Cek status dan log:

```bash
docker compose ps
docker compose logs -f sc-dashboard
docker compose logs -f sc-dashboard-db
```

---

## 4. Pindah Major Version PostgreSQL (fase demo)

Saat ini `sc-dashboard` masih **fase demo** untuk tim survey, sehingga perpindahan major version PostgreSQL **tidak** memakai `pg_upgrade` / migrasi data. Skema + seed akan dibuat ulang dari nol.

```bash
# Hentikan stack dan hapus volume data lama (DESTRUKTIF)
docker compose down
rm -rf db-data db-data-dev

# Naikkan tag image di compose file, lalu build & start ulang
docker compose build --pull --no-cache
docker compose up -d
```

Setelah itu verifikasi jumlah titik survei kembali terisi dari seed / upload manual.

> Untuk lingkungan yang **sudah produksi**, langkah di atas tidak boleh dipakai: gunakan `pg_dump`/`pg_restore` atau `pg_upgrade` di container terpisah.

---

## 5. Standar Keamanan & Modernisasi Web

Ringkasan kepatuhan (detail di `Master Blueprint NetOps Ceria Corp.md` §6, §7, §10):

- **Secret management** — tidak ada fallback hardcoded; `${VAR:?...}` di compose + `required_env()` di `app.py`; perbandingan API key memakai `hmac.compare_digest()`.
- **Content-Security-Policy** — semua `<script>` inline memakai `nonce`; `script-src 'self' 'nonce-…'`, `style-src 'self' 'unsafe-inline'`, `font-src 'self' data:`. `unpkg.com` / `cdn.jsdelivr.net` sudah dihapus dari CSP.
- **Offline-first assets** — MapLibre GL JS/CSS, glyph PBF, ikon, dan font disajikan dari `/static/`. Halaman produksi tidak bergantung pada CDN saat runtime, sehingga tetap jalan ketika WAN/ISP Site Wolo down.
- **Dual-origin cookie** — `HttpOnly; SameSite=Lax`, atribut `Secure` hanya dipasang bila request benar-benar HTTPS (`X-Forwarded-Proto` dari NPM), sehingga akses LAN `http://` dan publik `https://wolosite.synology.me` sama-sama berfungsi.
- **Header keamanan** — `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`. Logout mengirim `Clear-Site-Data: "cookies"`.
- **Tema & Topbar User Menu** — default **Ceria Light** + Dark Mode tersimpan di `localStorage` (`<meta name="color-scheme">` + `<meta name="text-scale">` disinkronkan dengan `data-theme`). Logo kiri memakai `static/favicon.svg`; pojok kanan menggunakan tombol avatar bulat yang otomatis berganti dari ikon *outline* menjadi lingkaran **Biru Ceria** berisi **inisial pintar 2 huruf** saat login (`Muhammad Nur Soleh` → `MS`, satu kata / tanda titik `Lailaturrohmah .` → `LA`), dropdown ringkas (`Nama User`, `Active Directory User`/`Local Account`, `Hak Akses : Administrator`/`Viewer`), **slider tema Matahari/Bulan**, tombol merah **Logout**, serta *auto cache-busting* `?v={{ asset_v }}`.
- **Aksesibilitas & HTML modern** — modal memakai `<dialog closedby="any">` (dengan fallback light-dismiss untuk Safari), tabel sortable memakai `<button>` + `aria-sort`, `replaceChildren()` alih-alih `innerHTML = ''`, serta `escapeHtml()` untuk semua string tak tepercaya. Pinch-to-zoom tidak pernah diblokir.
- **Clipboard** — `navigator.clipboard` hanya tersedia di secure context, sehingga tombol salin punya fallback `document.execCommand('copy')` untuk akses HTTP LAN.

---

## 6. Verifikasi Sebelum Rilis

```bash
# Unit test (memakai engine SQLite sementara, tidak menyentuh DB produksi)
.venv/Scripts/python.exe -m pytest tests -x -q     # Windows
.venv/bin/python -m pytest tests -x -q             # Linux

# Audit pola web legacy — target: 0 findings
npx modern-web-guidance legacy-scan . --json

# Scan CVE image (Arcane) setiap bulan, lalu rebuild bila ada temuan HIGH/CRITICAL
docker compose build --pull --no-cache && docker compose up -d
```

Ekspektasi: `pytest` hijau dan `legacy-scan` melaporkan `totalFindings: 0`.

---

## 7. Integrasi Otomasi (n8n / Dashboard BoD)

- Header yang didukung: `X-API-Key: <SC_API_KEY>` atau `Authorization: Bearer <SC_API_KEY>`.
- Nilai key berasal dari `.env` (`SC_API_KEY`) — tidak ada key default. Rotasi key = cukup ubah `.env` lalu `docker compose up -d`.
- Endpoint baca data tetap kompatibel agar job reporting mingguan/bulanan n8n dan metrik BoD tidak perlu diubah.

---

## 8. Alur Update Mingguan (2x Upload), Kadar `Ni–SiO2` & Sanitasi Lokasi

Aplikasi dirancang untuk alur kerja 2 tim setiap minggunya (keduanya menggunakan otorisasi AD **`Survey-Admin`**) tanpa risiko saling menimpa data:

1. **Tab 1 — Upload Titik Survey (`POST /api/upload`)**:
   - Menerima file `.xlsx` / `.csv` koordinat `X, Y, Z, ID, Lokasi, Contractor, Tanggal` (dengan atau tanpa kolom kadar `Ni, Fe, MgO, SiO2`).
   - Memakai *non-destructive* `COALESCE` upsert: sel K–N kosong tidak pernah menghapus kadar lab yang sudah tersimpan.
2. **Tab 2 — Update Kadar Lab K–N (`POST /api/upload/assay`)**:
   - Menerima file ringkas 5 kolom dari Lab (`ID, Ni, Fe, MgO, SiO2`) maupun file lengkap 14 kolom hasil tombol **Unduh CSV** (`GET /api/export.csv`).
   - Menoleransi desimal koma Indonesia (`1,50`), otomatis melewati baris yang kolom K–N-nya masih kosong, dan menampilkan laporan rekonsiliasi termasuk daftar `ID` sampel yang belum ditemukan titik koordinatnya di peta.
3. **Klasifikasi Warna & Filter Kadar**:
   - Pewarnaan peta **Kadar `Ni (%)` — 5 Kelas Bijih**: `< 1,10%` (Biru / Waste), `1,10–1,39%` (Hijau / Limonite HPAL), `1,40–1,69%` (Kuning-Oranye / Med Saprolite), `1,70–1,99%` (Merah / High Saprolite), `≥ 2,00%` (Ungu / Very High Grade), serta Abu-abu untuk titik yang belum memiliki hasil lab.
   - Tersedia pula skema warna `Fe (%)`, `MgO (%)`, `SiO2 (%)`, `Status Data Lab`, serta filter **Status Data Lab** & rentang **`Ni Min / Maks (%)`**.
4. **Sanitasi `Lokasi` Otomatis & Edit Manual di Web**:
   - Aturan kanonisasi di `importer.py` otomatis menyatukan singkatan & *typo* ke nama standar (mis. `AME` → `AMETHYST`, `ARJ02` → `ARJUNA02`, `GRD-HILL` → `GARUDA HILL`, `HNM`/`HAN01` → `HANOMAN`/`HANOMAN01`, `HJPAL` → `HPAL`, `JXT02`/`JESSC EXT02` → `JESSICA EXT02`, `KRES09`/`KRISNA09` → `KRESNA09`, `MRP 03` → `MRP03`, `SAMB3` → `SAM B3`, `ZAM7` → `ZAMRUD07`, `ZAM01`/`ZAM12` → `ZAMRUD01`/`ZAMRUD12`).
   - **Tab 3 — Rapihkan Lokasi (`POST /api/admin/locations/merge`)**: `Survey-Admin` dapat menggabungkan/mengubah nama beberapa lokasi sekaligus dan menyimpannya ke tabel `location_aliases` agar otomatis berlaku pada upload berikutnya.
   - **Edit Per-Titik di Peta (`PATCH /api/points/<id>/lokasi`)**: saat login sebagai `Survey-Admin`, klik titik mana pun di peta untuk langsung mengubah nama `Lokasi` pada popup.

---

## 9. Standar Penamaan Historical Orthophoto di NAS

Taruh file orthophoto mingguan di folder NAS yang di-*mount* ke `/data/orthophoto` dengan format:

- **`2026-Week48.kmz`** *(Direkomendasikan — ukuran ringan, mendukung GroundOverlay & SuperOverlay piramida bertingkat tanpa SDK tambahan)*
- **`2026-Week48.tif`** *(Cloud-Optimized GeoTIFF / COG)* atau `.mbtiles`
- Mendukung penamaan per area: `2026-Week48_Arjuna.kmz` / `2026-Week48_Arjuna.tif`

Begitu file baru ditaruh di NAS, dropdown bertingkat **[Tahun]** + **[Minggu]** + tombol **Go** pada dashboard otomatis menampilkan edisi minggu tersebut tanpa perlu *restart* container (dilengkapi *bounded LRU disk cache* di `/data/tile-cache`).

Lihat `ecw-sdk/README_ECW_SDK.md` dan `ecw-sdk/convert_ecw_to_tif.bat` untuk panduan konversi `.ecw` → `.tif` (COG).

> **Catatan:** Subfolder `dem/` di dalam mount NAS Orthophoto otomatis dieksklusi dari katalog Orthophoto agar file DEM LiDAR tidak bercampur dengan daftar minggu Orthophoto.

---

## 10. Patok Monitoring Lereng (Geotech) & Tampilan Terpisah

Dashboard menyediakan pemilih mode di bagian atas sidebar (**`Sample Check (SC)`** vs **`Patok Geotech`**), sidebar desktop *collapsible*, serta kartu setting yang bisa di-*minimize/maximize*:

- **Upload Data (`POST /api/upload/geotech` — Modal Upload & Kelola → Tab `4. Patok Geotech`)**:
  - Menerima workbook `.xlsx` format multi-sheet & blok horizontal (`2026_Monitoring_Geotech.xlsx`): 1 sheet = 1 Area/Pit, berisi blok `NAMA PATOK`, `Koordinat (Y, X, Z)`, `BASE KOORDINAT`, dan baris tanggal pengukuran harian.
  - Koordinat Base (`EPSG:32751`) diproyeksikan otomatis ke WGS84; deviasi dihitung langsung dari koordinat mentah dalam satuan **`cm` (presisi 3 desimal / `0.000 cm`)**.
- **Klasifikasi Warna Keamanan Lereng** (berdasarkan pergeseran horizontal harian `r_daily_cm`):
  - **`< 1 cm`**: **Aman** (Hijau `#16a34a`)
  - **`1–5 cm`**: **Medium** (Kuning `#eab308`)
  - **`5–10 cm`**: **Tinggi** (Orange `#f97316`)
  - **`> 10 cm`**: **Extreme** (Merah `#ef4444`)
- **Simbol & Panel Inspektor Kanan (Draggable)**:
  - Patok ditampilkan dengan simbol **Segitiga (▲)** atau **Kotak (■)** + label nama patok.
  - Klik patok membuka popup mini di peta dan **Panel Inspektor Kanan terpadu** berisi Base Koordinat, kartu **Deviasi Harian** (`tgl X → tgl X-1`), kartu **Deviasi dari Base** (`tgl X → Base`), **Grafik Time Series interaktif** (klik titik tanggal mana pun untuk memeriksa deviasi hari tersebut), serta **Grafik Radius Pergeseran (XY)** lengkap dengan *Center Point* `(0, 0)` dan lingkaran hijau **Safety Radius `10 cm`**.

---

## 11. Overlay Terrain / DEM LiDAR (Hillshade 2D & 3D Terrain)

Taruh file DEM LiDAR GeoTIFF per area (mis. area patok monitoring lereng) di subfolder **`dem/`** di dalam mount NAS Orthophoto (`/data/orthophoto/dem/`, atau override via env `DEM_DIR`) dengan penamaan standar:

- **`yymmdd_dem_area.tiff`** *(contoh: `261215_dem_megastockpile.tiff`, `261129_dem_arjuna.tiff`, juga mendukung `.tif`)*

Fitur yang tersedia di section **Terrain / DEM LiDAR (NAS)**:
- **Mosaic Otomatis (`Semua Area`)** maupun pilihan area spesifik + tombol **Fokus DEM**; file terbaru otomatis diprioritaskan pada area yang tumpang-tindih.
- **Overlay Hillshade (2D)** dengan slider **Intensitas Hillshade** (`10%–100%`) yang menempel di atas Orthophoto dan di bawah titik SC/Geotech.
- **Mode 3D Terrain** (`MapLibre setTerrain`, tile **Terrarium RGB PNG lossless** dengan *disk cache* di `/data/tile-cache/dem/`) + slider **Exaggeration 3D** (`1.0x–3.0x`); putar/miringkan peta 3D dengan **klik kanan + geser**.

---

## 12. Struktur Modul Frontend

Frontend tetap *offline-first* (tanpa bundler/Node runtime) dan dipecah menjadi modul terfokus yang berbagi namespace `window.SC`:
- `static/js/dashboard.js` — inti peta, `window.SC`, Sample Check (SC), filter, search, `boot()`
- `static/js/geotech.js` — Patok Monitoring Geotech, switcher view `SC vs Geotech`, Panel Inspektor Kanan & grafik SVG
- `static/js/auth-admin.js` — Login/Logout AD, menu user, Modal Upload & Kelola (4 tab + riwayat batch)
- `static/js/dem.js` — Layer Terrain / DEM LiDAR (Hillshade 2D & 3D Terrain)
- `static/js/ortho.js` — Layer Orthophoto historis (NAS)
- `static/css/style.css` & `static/css/geotech.css` — styling inti & modul Geotech/DEM

---

## 13. Panduan Deploy Mandiri di Server Tim Mining (Pindah dari `172.18.33.54`)

Jika aplikasi dideploy di server Linux terpisah milik **Tim Mining** (yang belum memiliki network `netops_netops`), ikuti 4 langkah penyesuaian berikut:

### A. Sesuaikan Docker Network (Tanpa `netops_netops` & Anti-Bentrok VLAN `172.19.x.x`)
Di server Mining yang baru, ubah blok `networks:` di bagian paling bawah `docker-compose.yml` dari `external: true` menjadi bridge mandiri dengan subnet `10.10.205.0/24` (supaya tidak bentrok dengan IP VLAN kantor `172.18.x.x` / `172.19.x.x`):

```yaml
networks:
  netops:
    driver: bridge
    ipam:
      config:
        - subnet: 10.10.205.0/24
```

### B. Mount Folder NAS Orthophoto Secara Permanen (SMB/CIFS — Read-Only)
```bash
# 1. Install utilitas SMB dan buat titik mount
sudo apt update && sudo apt install -y cifs-utils
sudo mkdir -p /mnt/nas-mining/orthophoto

# 2. Simpan kredensial NAS secara aman (jangan taruh password langsung di fstab)
sudo tee /etc/nas-mining-creds > /dev/null <<'EOF'
username=USER_NAS_MINING
password=PASSWORD_NAS_MINING
domain=CERINDOCORP
EOF
sudo chmod 600 /etc/nas-mining-creds

# 3. Daftarkan ke /etc/fstab agar otomatis ter-mount saat server reboot
# (opsi 'ro' menjaga master NAS tetap aman; '_netdev,nofail' mencegah boot macet jika NAS sedang restart)
echo '//IP_NAS_MINING/ShareOrthophoto /mnt/nas-mining/orthophoto cifs credentials=/etc/nas-mining-creds,ro,iocharset=utf8,vers=3.0,_netdev,nofail 0 0' | sudo tee -a /etc/fstab

# 4. Uji mount dan pastikan file .kmz / .tif terbaca
sudo mount -a
ls -la /mnt/nas-mining/orthophoto
```
Lalu set di file `.env`: `NAS_ORTHO_PATH=/mnt/nas-mining/orthophoto`. *(Catatan: jika path share NAS mengandung spasi, tulis spasi di `/etc/fstab` sebagai `\040`, misal `//IP_NAS/01.\040Orthophoto`)*.

### C. Pastikan Firewall & Koneksi Active Directory
- Buka port **`8105/tcp`** (Prod) dan **`7105/tcp`** (Dev) di firewall host (`sudo ufw allow 8105/tcp`), atau arahkan Reverse Proxy (Nginx / NPM) ke `http://localhost:8105`.
- Pastikan server Mining dapat menjangkau `AD_SERVER` (port TCP `389`/`636`) dan akun tim Survey & Lab sudah tergabung di grup AD **`Survey-Admin`**.

---

## 14. Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `SC_DB_PASS wajib diisi di file .env` saat `docker compose up` | `.env` belum ada / variabel kosong | `cp .env.example .env`, isi keempat variabel wajib |
| `Environment variable SECRET_KEY wajib diisi` di log app | Container tidak menerima `SECRET_KEY` | Pastikan `SC_SECRET_KEY` terisi dan compose dijalankan dari folder yang sama dengan `.env` |
| App jalan tapi semua sesi login langsung logout | `SECRET_KEY` berubah / tidak konsisten antar replika | Set satu nilai `SC_SECRET_KEY` tetap di `.env` |
| `password authentication failed for user "sc_user"` | `SC_DB_PASS` berubah setelah volume DB dibuat | Kembalikan password lama, atau reset volume (lihat bagian 4) |
| `database files are incompatible with server` | Volume lama dari PostgreSQL versi sebelumnya | Hapus `db-data` / `db-data-dev` lalu start ulang (fase demo) |
| Peta kosong / glyph tidak muncul | File `/static/vendor` tidak ikut ter-copy saat build | Cek `.dockerignore` dan pastikan `static/vendor/**` tidak tereksklusi |
