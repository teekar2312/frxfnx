# Setup AI Lokal (Ollama) — Windows 11

Panduan lengkap setup Ollama untuk AI lokal di FINEX Forex Trading Platform.

## 1. Install Ollama

### Cara 1: Download installer (recommended)
1. Buka https://ollama.com/download/windows
2. Download `OllamaSetup.exe`
3. Jalankan installer (klik kanan > Run as administrator)
4. Tunggu sampai selesai

### Cara 2: Winget (PowerShell)
```powershell
winget install Ollama.Ollama
```

## 2. Start Ollama Service

Ollama otomatis running sebagai background service setelah install. Untuk cek:

```powershell
# Cek apakah Ollama running
ollama list

# Jika error "connection refused", start manual:
ollama serve
```

## 3. Pull Model

Pull model yang dibutuhkan (pilih salah satu):

```powershell
# Small & fast (4.7 GB) — recommended untuk laptop biasa
ollama pull llama3.1:8b

# Medium quality (9 GB) — lebih pintar
ollama pull qwen2.5:14b

# Cek model yang sudah di-pull
ollama list
```

## 4. Setup di Aplikasi

### Step 1: Buka Settings > AI Providers
1. Buka http://localhost:3000
2. Klik tab **Settings** di sidebar
3. Klik tab **AI Providers**

### Step 2: Switch ke Local AI
Di card **Active Provider**, pilih: `Local AI (offline, free, privacy)`

### Step 3: Konfigurasi
Di card **Local AI (offline)**:
- **Tipe**: `Ollama (recommended, simple)`
- **Endpoint**: `http://127.0.0.1:11434/api/generate` (auto-isi)
- **Model**: pilih dari dropdown atau klik **Fetch** untuk load daftar model

### Step 4: Test Connection
Klik **Test Connection (Diagnostic)** — akan muncul 3 step:
1. Endpoint Reachable (cek Ollama running?)
2. Model Available (cek model sudah di-pull?)
3. Test Chat (cek chat berfungsi?)

### Step 5: Save
Klik **Simpan** di pojok kanan atas

## 5. Gunakan AI Lokal

Buka tab **AI Assistant** di sidebar, ketik pertanyaan. AI akan jawab menggunakan model lokal.

## Troubleshooting

| Problem | Solusi |
|---|---|
| "Ollama TIDAK running" | Jalankan: `ollama serve` di terminal |
| "Model BELUM di-pull" | Jalankan: `ollama pull llama3.1:8b` |
| "Chat timeout" | Gunakan model lebih kecil: `ollama pull phi3:mini` |
| "HTTP 404" | Endpoint salah. Pakai: `http://127.0.0.1:11434/api/generate` |
| "Out of memory" | Model 8B butuh ~6GB RAM. Gunakan `phi3:mini` (2.5GB) |
| Response lambat (CPU) | Normal 5-15 detik untuk 8B. Gunakan GPU untuk lebih cepat |
