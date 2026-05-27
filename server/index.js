import "dotenv/config";
import express from "express";
import multer from "multer";
import fetch from "node-fetch";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
app.use(express.json({ limit: "10mb" }));
app.use(express.static(join(ROOT, "public")));

const AI_PROVIDER     = (process.env.AI_PROVIDER || "ollama").toLowerCase();
const OLLAMA_BASE     = (process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/$/, "");
const OLLAMA_VISION   = process.env.OLLAMA_VISION_MODEL || "llava";
const OLLAMA_TEXT     = process.env.OLLAMA_TEXT_MODEL   || "llama3.2";
const ANTHROPIC_KEY   = process.env.ANTHROPIC_API_KEY   || "";
const ANTHROPIC_MODEL = "claude-sonnet-4-20250514";
const RB_KEY_DEFAULT  = process.env.REBRICKABLE_API_KEY || "";

console.log(`\n🧱 LEGO Builder AI`);
console.log(`   AI provider : ${AI_PROVIDER.toUpperCase()}`);
console.log(AI_PROVIDER === "ollama"
  ? `   Vision: ${OLLAMA_VISION}  Text: ${OLLAMA_TEXT}  @ ${OLLAMA_BASE}`
  : `   Model: ${ANTHROPIC_MODEL}`);
console.log();

async function ollamaChat({ model, system, messages }) {
  const payload = { model, stream: false, messages: system ? [{ role: "system", content: system }, ...messages] : messages };
  const res = await fetch(`${OLLAMA_BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`Ollama error ${res.status}: ${await res.text()}`);
  return (await res.json()).message?.content || "";
}

async function anthropicChat({ system, messages, maxTokens = 4000 }) {
  if (!ANTHROPIC_KEY) throw new Error("ANTHROPIC_API_KEY not set in .env");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: maxTokens, system, messages }),
  });
  if (!res.ok) throw new Error(`Anthropic error ${res.status}: ${await res.text()}`);
  return (await res.json()).content?.map((c) => c.text || "").join("") || "";
}

// ── Server-side brick validation ─────────────────────────────────────────────
// Returns list of error strings (empty = valid)
function validateBricks(steps) {
  const errors = [];
  if (!Array.isArray(steps) || steps.length === 0) {
    errors.push("No steps returned.");
    return errors;
  }

  for (const step of steps) {
    if (!Array.isArray(step.bricks)) continue;

    // Check each brick has required fields and sane values
    for (const b of step.bricks) {
      if (typeof b.gx !== "number" || typeof b.gy !== "number" || typeof b.gz !== "number") {
        errors.push(`Step ${step.stepNumber}: brick "${b.id}" missing grid coords.`);
      }
      const w = b.studsWide || 0, d = b.studsDeep || 0;
      if (w < 1 || w > 12 || d < 1 || d > 12) {
        errors.push(`Step ${step.stepNumber}: brick "${b.id}" has invalid size ${w}x${d}.`);
      }
      if (b.gy < 0 || b.gy > 20) {
        errors.push(`Step ${step.stepNumber}: brick "${b.id}" has out-of-range layer gy=${b.gy}.`);
      }
    }

    // Check overlap within this step's cumulative brick set
    const cells = new Map(); // "gx,gy,gz" -> brick id
    for (const b of step.bricks) {
      const w = b.studsWide || 2, d = b.studsDeep || 2;
      for (let dx = 0; dx < w; dx++) {
        for (let dz = 0; dz < d; dz++) {
          const key = `${b.gx + dx},${b.gy},${b.gz + dz}`;
          if (cells.has(key)) {
            errors.push(`Step ${step.stepNumber}: bricks "${b.id}" and "${cells.get(key)}" overlap at cell ${key}.`);
          }
          cells.set(key, b.id);
        }
      }
    }

    // Check isNew continuity: every brick in step N-1 should appear in step N
    // (we'll enforce this lightly — just warn if cumulative shrinks)
  }

  // Check ids are stable across steps (same id = same position)
  const idPositions = new Map();
  for (const step of steps) {
    for (const b of (step.bricks || [])) {
      const pos = `${b.gx},${b.gy},${b.gz},${b.studsWide},${b.studsDeep}`;
      if (idPositions.has(b.id) && idPositions.get(b.id) !== pos) {
        errors.push(`Brick "${b.id}" moved between steps (was ${idPositions.get(b.id)}, now ${pos}).`);
      }
      idPositions.set(b.id, pos);
    }
  }

  return errors;
}

// ── Auto-fix: if AI placed all bricks as isNew every step, rebuild cumulative ─
function repairCumulative(steps) {
  const placed = new Map(); // id -> brick definition
  for (const step of steps) {
    if (!Array.isArray(step.bricks)) { step.bricks = []; continue; }
    // Mark truly new (not seen before)
    const newThisStep = [];
    for (const b of step.bricks) {
      if (!placed.has(b.id)) {
        b.isNew = true;
        placed.set(b.id, { ...b });
        newThisStep.push(b.id);
      } else {
        b.isNew = false;
        // Restore position from first sighting to prevent drift
        const orig = placed.get(b.id);
        b.gx = orig.gx; b.gy = orig.gy; b.gz = orig.gz;
        b.studsWide = orig.studsWide; b.studsDeep = orig.studsDeep;
        b.color = orig.color;
      }
    }
    // Ensure ALL previously placed bricks appear (add missing old bricks back)
    for (const [id, brick] of placed) {
      if (!step.bricks.find(b => b.id === id)) {
        step.bricks.push({ ...brick, isNew: false });
      }
    }
  }
  return steps;
}

app.get("/api/config", (req, res) => {
  res.json({ provider: AI_PROVIDER, ollamaBaseUrl: OLLAMA_BASE, visionModel: OLLAMA_VISION, textModel: OLLAMA_TEXT, hasRebrickableKey: !!RB_KEY_DEFAULT });
});

app.post("/api/scan-photo", upload.single("photo"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No image uploaded" });
  const base64 = req.file.buffer.toString("base64");
  const mime   = req.file.mimetype || "image/jpeg";
  const instruction = "This is a photo of a LEGO set box or manual. Find the LEGO set number — a 4-6 digit number printed prominently. Reply with ONLY the digits. If not found, reply: NOTFOUND";
  try {
    let text;
    if (AI_PROVIDER === "ollama") {
      const r = await fetch(`${OLLAMA_BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: OLLAMA_VISION, stream: false, messages: [{ role: "user", content: instruction, images: [base64] }] }) });
      if (!r.ok) throw new Error(`Ollama vision error ${r.status}`);
      text = (await r.json()).message?.content || "NOTFOUND";
    } else {
      text = await anthropicChat({ messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mime, data: base64 } }, { type: "text", text: instruction }] }] });
    }
    const setId = text.trim().replace(/[^0-9]/g, "");
    if (!setId || setId.length < 3) return res.json({ error: "Could not detect a set number. Try entering it manually." });
    res.json({ setId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/generate", async (req, res) => {
  const { prompt, parts } = req.body;
  if (!prompt || !parts?.length) return res.status(400).json({ error: "prompt and parts are required" });

  const partsList = parts.slice(0, 100).map((p) => `- ${p.qty}x ${p.name} (${p.color || "unknown"})`).join("\n");
  const totalUnique = parts.length, totalQty = parts.reduce((s, p) => s + p.qty, 0);

  const system = `You are a LEGO building instructor. Return ONLY a valid JSON object — no markdown, no backticks, no prose.

FEASIBILITY CHECK: First assess whether the requested build is achievable with the given parts.
- If the parts list is mostly decorative (flags, clips, axles, minifig accessories) with very few actual bricks, set feasible:false.
- If no recognisable structural bricks are available (2xN bricks, plates, tiles), set feasible:false.
- Otherwise set feasible:true and produce a design.

JSON schema:
{
  "feasible": true | false,
  "infeasibleReason": "<explain why not, or null if feasible>",
  "suggestions": ["<what kind of set would work better>", ...],
  "title": "Short catchy name",
  "tagline": "One fun sentence",
  "difficulty": "Beginner" | "Intermediate" | "Advanced",
  "estimatedPieces": <integer — total pieces actually used>,
  "steps": [
    {
      "stepNumber": <1-based integer>,
      "instruction": "Clear spatial imperative describing exactly what to place and where.",
      "tip": "<short tip or null>",
      "parts": [
        { "qty": <int>, "name": "<part name from inventory>", "color": "<color>" }
      ],
      "bricks": [
        {
          "id": "<stable unique id e.g. b1, b2 — NEVER reuse or change an id>",
          "color": "<color name>",
          "studsWide": <integer 1-8>,
          "studsDeep": <integer 1-8>,
          "gx": <integer >= 0>,
          "gy": <integer >= 0, 0=ground>,
          "gz": <integer >= 0>,
          "isNew": <true ONLY if this brick is placed for the first time in THIS step>
        }
      ]
    }
  ]
}

STRICT BRICK PLACEMENT RULES — follow these exactly or the 3D renderer will break:

1. CUMULATIVE BRICKS: Every step's "bricks" array must contain ALL bricks placed so far, including every brick from all previous steps. Never remove a brick from the array once placed.

2. STABLE IDs: A brick's id, gx, gy, gz, studsWide, studsDeep, and color must NEVER change after it is first placed. isNew=false for all previously placed bricks.

3. NO OVERLAP: Two bricks must not share any grid cell. A brick at (gx, gy, gz) with size (W, D) occupies ALL cells: x in [gx, gx+W-1], z in [gz, gz+D-1], at layer gy. Check every pair.

4. STACKING: To place a brick on top of another, use gy = (layer of brick below) + 1. Do NOT skip layers unless intentionally floating (never float).

5. GRID ORIGIN: Place the first brick at gx=2, gz=2. Keep the entire footprint within gx=[0,14], gz=[0,14].

6. SIZES: Only use these sizes (studsWide x studsDeep): 1x1, 1x2, 1x3, 1x4, 2x1, 2x2, 2x3, 2x4, 2x6, 4x2, 4x4. Map part names to closest size.

7. REALISTIC DESIGN: The assembled result should visually resemble the requested object from an isometric view. Use colour and shape intentionally.

8. STEPS: 6–10 steps. Each step adds 1–4 new bricks. Never remove bricks.

Return ONLY the JSON object. No other text.`;

  const userMessage = `Build: ${prompt}\n\nAvailable parts (${totalUnique} unique types, ${totalQty} total pieces):\n${partsList}${parts.length > 100 ? `\n...and ${parts.length - 100} more` : ""}\n\nRemember: return only the JSON object.`;

  try {
    let raw;
    if (AI_PROVIDER === "ollama") {
      raw = await ollamaChat({ model: OLLAMA_TEXT, system, messages: [{ role: "user", content: userMessage }] });
    } else {
      raw = await anthropicChat({ system, messages: [{ role: "user", content: userMessage }], maxTokens: 5000 });
    }

    const cleaned = raw.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
    let instructions;
    try { instructions = JSON.parse(cleaned); }
    catch {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) { try { instructions = JSON.parse(match[0]); } catch { throw new Error("AI returned malformed JSON. Try again or rephrase your prompt."); } }
      else throw new Error("AI did not return JSON. Try rephrasing your prompt.");
    }

    // Surface infeasibility to the client
    if (instructions.feasible === false) {
      return res.json({
        ok: false,
        infeasible: true,
        reason: instructions.infeasibleReason || "The available parts are not suitable for this build.",
        suggestions: instructions.suggestions || [],
      });
    }

    // Auto-repair cumulative brick arrays (fixes AI forgetting prior bricks)
    if (Array.isArray(instructions.steps)) {
      instructions.steps = repairCumulative(instructions.steps);
    }

    // Validate and surface warnings (non-fatal)
    const validationErrors = validateBricks(instructions.steps);
    if (validationErrors.length > 0) {
      console.warn("⚠️  Brick validation warnings:", validationErrors.slice(0, 5));
      // Still return the result — client gets warnings
      instructions._warnings = validationErrors.slice(0, 5);
    }

    res.json({ ok: true, instructions });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/rebrickable/*", async (req, res) => {
  const rbKey = req.headers["x-rebrickable-key"] || RB_KEY_DEFAULT;
  if (!rbKey) return res.status(401).json({ error: "No Rebrickable API key provided" });
  const path = req.params[0];
  const qs   = new URLSearchParams(req.query).toString();
  const url  = `https://rebrickable.com/api/v3/lego/${path}${qs ? "?" + qs : ""}`;
  try {
    const r = await fetch(url, { headers: { Authorization: `key ${rbKey}` } });
    res.status(r.status).json(await r.json());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ Server running → http://localhost:${PORT}`));
