# 🧱 LEGO Builder AI

Scan LEGO set boxes → see every piece you own → describe what you want to build → get step-by-step AI instructions.

Supports **Ollama** (local, free) and **Anthropic** (cloud) as AI backends.

---

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure your `.env`

```env
# Choose your AI provider: "ollama" or "anthropic"
AI_PROVIDER=ollama

# ── Ollama (local) ──────────────────────────────────────────────
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_VISION_MODEL=llava          # for reading set numbers from photos
OLLAMA_TEXT_MODEL=llama3.2         # for generating build instructions

# ── Anthropic (cloud) ───────────────────────────────────────────
# ANTHROPIC_API_KEY=sk-ant-...

# ── Rebrickable (part lookups) ──────────────────────────────────
# Optional: set server-side so users don't have to paste it in the UI
# REBRICKABLE_API_KEY=your_key_here
```

### 3. (Ollama only) Pull your models

```bash
# Vision model — reads set numbers from photos
ollama pull llava

# Text model — generates building instructions
ollama pull llama3.2

# Other good options:
# ollama pull bakllava          (lighter vision model)
# ollama pull mistral           (faster text model)
# ollama pull llama3.1          (bigger, smarter text)
```

### 4. Get a Rebrickable API key

Free, instant: https://rebrickable.com/api/

You can either:
- Add it to `.env` as `REBRICKABLE_API_KEY` (users won't need to enter it), or
- Leave it blank and users paste it into the UI

### 5. Start the server

```bash
npm start
# or for auto-reload during development:
npm run dev
```

Open **http://localhost:3000**

---

## How It Works

| Feature | What happens |
|---------|-------------|
| 📷 Photo scan | Upload/drag a set box photo → server sends it to your AI (Ollama or Anthropic) → AI extracts the set number |
| 🔢 Manual entry | Type a set number directly |
| 🧱 Part lookup | Fetches all parts for the set via the Rebrickable API (server proxies the request) |
| ➕ Multiple sets | Add as many sets as you want — parts are pooled |
| ⚡ Build generator | Describe what you want to build → AI generates step-by-step instructions using only your available parts |
| 🔴 Streaming | Instructions stream in live as the AI generates them |

---

## Folder Structure

```
lego-builder/
├── .env                  ← your config (copy from .env.example)
├── package.json
├── server/
│   └── index.js          ← Express server, AI routing, Rebrickable proxy
└── public/
    ├── index.html
    ├── css/
    │   └── style.css
    └── js/
        └── app.js
```

---

## Switching AI Providers

Edit `.env` and restart:

```env
# Use Ollama (local, free, private)
AI_PROVIDER=ollama
OLLAMA_TEXT_MODEL=llama3.2
OLLAMA_VISION_MODEL=llava

# Use Anthropic (cloud, more capable)
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```

---

## Recommended Ollama Models

| Use | Model | Notes |
|-----|-------|-------|
| Vision (photo scan) | `llava` | Best vision support |
| Vision (lighter) | `bakllava` | Faster, less accurate |
| Text (default) | `llama3.2` | Good balance |
| Text (smarter) | `llama3.1` | Slower but better instructions |
| Text (fastest) | `mistral` | Snappy responses |

---

## Troubleshooting

**Ollama not connecting?**
- Make sure Ollama is running: `ollama serve`
- Check the URL in `.env` matches (`http://localhost:11434` by default)
- Ensure you've pulled the models: `ollama list`

**Set not found on Rebrickable?**
- Some sets use `-2` or `-3` suffixes — try the number with a dash variant
- Check the exact number printed on the box

**Photo scan not reading the number?**
- Make sure the set number is clearly visible and in focus
- Try cropping the photo to just show the number
- Fall back to manual entry — it's just as fast
