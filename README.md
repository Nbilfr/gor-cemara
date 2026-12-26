# GOR Cemara

Booking lapangan badminton, kasir, dan laporan pemilik dalam satu aplikasi. Proyek demo: GOR-nya fiktif, datanya simulasi.

Coba langsung: https://gor-cemara.vercel.app

| Alamat | Untuk | Fungsi |
| --- | --- | --- |
| `/` | Pemain | Lihat jam kosong, pesan 1-3 jam, terima kode booking |
| `/booking` | Pemain | Cek atau batalkan booking dengan kode dan nomor WhatsApp |
| `/kasir` | Staf | Lunasi booking dan jual barang dalam satu nota |
| `/laporan` | Pemilik | Uang masuk per hari, keterisian per jam, barang terlaris |

Dibuat dengan React, TypeScript, Fastify, dan PostgreSQL.

## Menjalankan

Perlu Node.js 24+.

```sh
npm install
npm run build
npm start
```

Buka http://localhost:4000. Akun kasir untuk demo lokal ada di `.env.example`.

Database bawaannya PGlite, PostgreSQL yang berjalan di dalam proses Node, jadi tidak ada yang perlu dipasang. Untuk memakai server PostgreSQL, isi `DATABASE_URL`.

Saat mengubah kode, pakai `npm run dev` lalu buka http://localhost:5173.

## Cara kerja

### Dua orang memesan jam yang sama

Aplikasi tidak mengecek "apakah masih kosong?" sebelum menyimpan, karena dua permintaan bersamaan bisa sama-sama mendapat jawaban ya. Tabel `bookings` punya exclusion constraint:

```sql
exclude using gist (
  court_id with =, play_date with =, int4range(start_hour, end_hour) with &&
) where (status <> 'cancelled')
```

PostgreSQL menolak baris yang bertumpuk, lalu API menjawab `409`.

### Tombol bayar diklik dua kali

Setiap nota membawa `requestId`. Permintaan kedua dengan ID yang sama menerima nota pertama. Pelunasan booking, stok, dan penjualan ditulis dalam satu transaksi, jadi stok yang kurang membatalkan semuanya.

### Jadwal di layar orang lain

Server mengirim tanggal yang berubah lewat server-sent events, lalu browser mengambil ulang jadwal tanggal itu. Kalau koneksinya putus, jadwal tetap diambil tiap 30 detik. Di Vercel siaran ini dimatikan karena fungsinya tidak terus hidup, jadi hanya pengambilan berkala yang berjalan.

### Data pemesan

API jadwal hanya mengirim nomor lapangan dan jam. Nama dan nomor telepon hanya ada di API staf. Untuk membuka booking, kode dan nomor WhatsApp harus cocok.

## Tes

```sh
npm test
npm run typecheck
```

Tes API memakai PGlite di memori. PGlite hanya punya satu koneksi, jadi tes booking serentak memeriksa constraint-nya, belum perilaku banyak koneksi di server PostgreSQL.

## Memasang di Vercel

Hubungkan database PostgreSQL (misalnya Neon) supaya `DATABASE_URL` terisi, lalu tambahkan `STAFF_USERNAME`, `STAFF_PASSWORD`, dan `DEMO_DATA=1` kalau ingin data contoh. Tanpa password, halaman staf tetap terkunci. `npm run build:vercel` menyiapkan skema dan menyusun hasil build.

## Yang belum ada

- QRIS dicatat manual, belum tersambung ke penyedia pembayaran.
- Nomor WhatsApp tidak diverifikasi dan tidak ada notifikasi.
- Booking yang sudah lunas belum bisa dikembalikan uangnya.
- Kasir dan pemilik memakai akun yang sama.
- Siaran jadwal hanya bekerja untuk satu proses server.
- Batas percobaan login dihitung per proses, jadi lebih longgar di Vercel.
