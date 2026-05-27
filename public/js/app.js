// ─── STATE ────────────────────────────────────────────────────────────────────
const state = {
  sets: [],
  allParts: {},
  config: {},
  generating: false,
  partsFilter: "",
  cleanups: [],   // Three.js cleanup fns
};

// ─── INIT ─────────────────────────────────────────────────────────────────────
async function init() {
  try {
    const r = await fetch("/api/config");
    state.config = await r.json();
    renderProviderBadge();
    if (state.config.hasRebrickableKey) document.getElementById("rbKeySection").style.display = "none";
  } catch { /* standalone */ }
  bindEvents();
}

function renderProviderBadge() {
  const el = document.getElementById("provider-badge");
  el.style.display = "flex";
  const { provider, visionModel, textModel, ollamaBaseUrl } = state.config;
  el.innerHTML = provider === "ollama"
    ? `<span class="dot"></span> Ollama · ${textModel}`
    : `<span class="dot"></span> Anthropic · Claude`;
  if (provider === "ollama") el.title = `Vision: ${visionModel} @ ${ollamaBaseUrl}`;
}

// ─── EVENTS ───────────────────────────────────────────────────────────────────
function bindEvents() {
  document.getElementById("photoInput").addEventListener("change", (e) => handlePhoto(e.target.files[0]));
  const box = document.getElementById("scannerBox");
  box.addEventListener("dragover",  (e) => { e.preventDefault(); box.classList.add("drag-over"); });
  box.addEventListener("dragleave", ()  => box.classList.remove("drag-over"));
  box.addEventListener("drop", (e) => {
    e.preventDefault(); box.classList.remove("drag-over");
    const f = e.dataTransfer.files[0];
    if (f?.type.startsWith("image/")) handlePhoto(f);
  });
  document.getElementById("addBtn").addEventListener("click", addSetManually);
  document.getElementById("setIdInput").addEventListener("keydown", (e) => { if (e.key === "Enter") addSetManually(); });
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab, t)));
  document.getElementById("generateBtn").addEventListener("click", generateInstructions);
}

function switchTab(name, tabEl) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  document.querySelectorAll(".tab-content").forEach((c) => c.classList.add("hidden"));
  tabEl.classList.add("active");
  document.getElementById(`tab-${name}`).classList.remove("hidden");
}

// ─── PHOTO SCAN ───────────────────────────────────────────────────────────────
async function handlePhoto(file) {
  if (!file) return;
  showScanStatus("scanning", "📸 Analyzing your LEGO set photo…");
  const fd = new FormData(); fd.append("photo", file);
  try {
    const r = await fetch("/api/scan-photo", { method: "POST", body: fd });
    const d = await r.json();
    if (d.error) showScanStatus("error", `❌ ${d.error}`);
    else { showScanStatus("success", `✅ Found set number: ${d.setId} — loading…`); await addSet(d.setId); }
  } catch (err) { showScanStatus("error", `❌ ${err.message}`); }
  document.getElementById("photoInput").value = "";
}

async function addSetManually() {
  const input = document.getElementById("setIdInput");
  const id = input.value.trim().replace(/[^0-9]/g, "");
  if (!id) { toast("Enter a valid set number"); return; }
  input.value = "";
  await addSet(id);
}

async function addSet(setId) {
  if (state.sets.find((s) => s.id === setId)) { toast(`Set ${setId} already added`); return; }
  const rbKey = document.getElementById("rbKeyInput").value.trim();
  const headers = rbKey ? { "x-rebrickable-key": rbKey } : {};
  showScanStatus("scanning", `🔎 Looking up set ${setId}…`);
  document.getElementById("addBtn").disabled = true;
  try {
    const setResp = await fetch(`/api/rebrickable/sets/${setId}-1/`, { headers });
    if (!setResp.ok) throw new Error(`Set ${setId} not found.`);
    const setData = await setResp.json();
    let parts = [], url = `/api/rebrickable/sets/${setData.set_num}/parts/?page_size=500`;
    while (url) {
      const pu = url.startsWith("http") ? url.replace("https://rebrickable.com/api/v3/lego", "/api/rebrickable") : url;
      const pr = await fetch(pu, { headers }); const pd = await pr.json();
      parts = parts.concat(pd.results || []); url = pd.next || null;
    }
    state.sets.push({ id: setId, setNum: setData.set_num, name: setData.name, year: setData.year, numParts: setData.num_parts, imgUrl: setData.set_img_url, parts });
    mergeParts(parts); renderSets(); renderParts();
    showScanStatus("success", `✅ Added "${setData.name}" — ${setData.num_parts} parts`);
    toast(`✅ Added set ${setId}`);
  } catch (err) { showScanStatus("error", `❌ ${err.message}`); }
  document.getElementById("addBtn").disabled = false;
}

function mergeParts(parts) {
  for (const p of parts) {
    const key = `${p.part?.part_num}__${p.color?.id}`;
    if (state.allParts[key]) state.allParts[key].qty += p.quantity;
    else state.allParts[key] = { id: p.part?.part_num, name: p.part?.name, color: p.color?.name, colorHex: p.color?.rgb ? `#${p.color.rgb}` : "#888", imgUrl: p.part?.part_img_url, qty: p.quantity };
  }
}

function removeSet(setId) {
  state.sets = state.sets.filter((s) => s.id !== setId);
  state.allParts = {};
  for (const s of state.sets) mergeParts(s.parts);
  renderSets(); renderParts(); toast(`Removed set ${setId}`);
}

// ─── RENDER SETS / PARTS ──────────────────────────────────────────────────────
function renderSets() {
  const el = document.getElementById("setsList");
  if (!state.sets.length) { el.innerHTML = `<div class="empty-state"><div class="empty-icon">🧱</div><div class="empty-text">No sets added yet.</div></div>`; return; }
  el.innerHTML = state.sets.map((s) => `
    <div class="set-card">
      ${s.imgUrl ? `<img class="set-img" src="${esc(s.imgUrl)}" loading="lazy">` : `<div class="set-img-placeholder">🧱</div>`}
      <div class="set-info"><div class="set-name">${esc(s.name)}</div><div class="set-meta">#${esc(s.setNum)} · ${s.year} · ${s.numParts} parts</div></div>
      <button class="set-remove" onclick="removeSet('${esc(s.id)}')" title="Remove">✕</button>
    </div>`).join("");
}

function renderParts() {
  const panel = document.getElementById("parts-panel");
  const parts = Object.values(state.allParts);
  const total = parts.reduce((a, p) => a + p.qty, 0), unique = parts.length;
  document.getElementById("generateBtn").disabled = !unique;
  document.getElementById("parts-count-hint").textContent = unique
    ? `${unique} unique parts · ${total} total · ${state.sets.length} set(s)`
    : "Add sets first to load your parts";
  if (!unique) { panel.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><div class="empty-text">Add LEGO sets to see your parts inventory here.</div></div>`; return; }
  const q = state.partsFilter.toLowerCase();
  const filtered = q ? parts.filter((p) => p.name?.toLowerCase().includes(q) || p.color?.toLowerCase().includes(q)) : parts;
  const sorted = [...filtered].sort((a, b) => b.qty - a.qty);
  panel.innerHTML = `
    <div class="parts-header">
      <input class="parts-search" id="partsSearch" placeholder="Search parts, colors…" value="${esc(state.partsFilter)}"/>
      <span class="badge">${unique} unique · ${total} total</span>
    </div>
    <div class="parts-grid">
      ${sorted.slice(0, 200).map((p) => `
        <div class="part-tile" title="${esc(p.name)} — ${esc(p.color || '')}">
          ${p.imgUrl ? `<img class="part-img" src="${esc(p.imgUrl)}" loading="lazy">` : `<div class="part-img-ph" style="background:${esc(p.colorHex)}22">🟫</div>`}
          <div class="part-qty">×${p.qty}</div>
          <div class="part-name">${esc(p.name || p.id)}</div>
          <div class="part-col">${esc(p.color || "")}</div>
        </div>`).join("")}
    </div>
    ${sorted.length > 200 ? `<p style="text-align:center;color:var(--muted);font-size:0.8rem;padding:12px">Showing 200 of ${sorted.length} — search to filter</p>` : ""}`;
  document.getElementById("partsSearch").addEventListener("input", (e) => { state.partsFilter = e.target.value; renderParts(); });
}

// ─── GENERATE ─────────────────────────────────────────────────────────────────
async function generateInstructions() {
  if (state.generating) return;
  const prompt = document.getElementById("buildPrompt").value.trim();
  if (!prompt) { toast("Describe what you want to build"); return; }
  const parts = Object.values(state.allParts).sort((a, b) => b.qty - a.qty);
  if (!parts.length) { toast("Add sets first"); return; }

  state.cleanups.forEach((fn) => { try { fn(); } catch {} });
  state.cleanups = [];

  state.generating = true;
  document.getElementById("generateBtn").disabled = true;
  const output = document.getElementById("instructions-output");

  showProgress(output);
  await animateTo(5, "Sending request to AI\u2026", "ai", 400);

  try {
    // Phase 1: AI call with live ticking progress
    let fakePct = 5;
    const ticker = setInterval(() => {
      if (fakePct < 37) {
        fakePct += (37 - fakePct) * 0.07 + 0.3;
        setProgress(fakePct, "AI is designing your build\u2026", "ai");
      }
    }, 300);

    const res = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, parts: parts.map((p) => ({ qty: p.qty, name: p.name, color: p.color })) }),
    });
    clearInterval(ticker);

    // Phase 2: Parse
    await animateTo(42, "Parsing instructions\u2026", "parse", 400);
    const data = await res.json();
    if (data.error) throw new Error(data.error);

    // Infeasibility: AI said it cannot build this with available parts
    if (data.infeasible) {
      await animateTo(100, "Assessment complete.", "done", 400);
      output.innerHTML = renderInfeasible(data);
      state.generating = false;
      document.getElementById("generateBtn").disabled = false;
      return;
    }

    await animateTo(56, "Instructions ready!", "parse", 300);

    // Phase 3: Build HTML
    await animateTo(61, "Assembling manual pages…", "html", 350);
    await renderLegoInstructions(data.instructions, output);

  } catch (err) {
    output.innerHTML = `<div class="scan-status error">\u274c ${esc(err.message)}</div>`;
  }

  state.generating = false;
  document.getElementById("generateBtn").disabled = false;
}

// Progress bar helpers
const PHASES = [
  { id: "ai",    label: "AI thinking",          icon: "\U0001f916", pct: 0  },
  { id: "parse", label: "Parsing instructions",  icon: "\U0001f4d0", pct: 40 },
  { id: "html",  label: "Building manual",       icon: "\U0001f4cb", pct: 55 },
  { id: "3d",    label: "Rendering 3D scenes",   icon: "\U0001f9f1", pct: 70 },
  { id: "done",  label: "Done!",                 icon: "\u2705",    pct: 100 },
];

function showProgress(output) {
  output.innerHTML = `
    <div class="gen-progress-wrap" id="genProgressWrap">
      <div class="gen-stud-row">
        ${" ".join([f'<div class="gen-stud-cell" id="gsc{i}"></div>' for i in range(14)])}
      </div>
      <div class="gen-track-outer">
        <div class="gen-track-inner">
          <div class="gen-bar" id="genBar" style="width:0%"></div>
          <div class="gen-bar-studs" id="genBarStuds"></div>
        </div>
        <div class="gen-pct" id="genPct">0%</div>
      </div>
      <div class="gen-phase-row" id="genPhaseRow">
        ${" ".join([f'<div class="gen-phase" id="genPhase-{p["id"]}"><div class="gen-phase-icon">{p["icon"]}</div><div class="gen-phase-label">{p["label"]}</div></div>' for p in [{"id":"ai","icon":"\U0001f916","label":"AI thinking"},{"id":"parse","icon":"\U0001f4d0","label":"Parsing"},{"id":"html","icon":"\U0001f4cb","label":"Building manual"},{"id":"3d","icon":"\U0001f9f1","label":"Rendering 3D"}]])}
      </div>
      <div class="gen-status" id="genStatus">Sending request\u2026</div>
    </div>`;
  // Stagger stud pop-in
  for (let i = 0; i < 14; i++) {
    setTimeout(() => { const el = document.getElementById("gsc" + i); if (el) el.classList.add("active"); }, i * 55);
  }
}

function setProgress(pct, statusText, activePhaseId) {
  const bar   = document.getElementById("genBar");
  const barSt = document.getElementById("genBarStuds");
  const pctEl = document.getElementById("genPct");
  const statEl= document.getElementById("genStatus");
  if (!bar) return;
  bar.style.width = pct + "%";
  if (pctEl)  pctEl.textContent  = Math.round(pct) + "%";
  if (statEl && statusText) statEl.textContent = statusText;
  if (barSt) {
    const n = Math.floor(pct / 7);
    barSt.innerHTML = Array(n).fill('<div class="gen-bar-stud"></div>').join("");
  }
  PHASES.forEach(p => {
    const el = document.getElementById("genPhase-" + p.id);
    if (!el) return;
    el.classList.remove("active", "done");
    if (p.id === activePhaseId) el.classList.add("active");
    else if (p.pct < pct) el.classList.add("done");
  });
}

function animateTo(targetPct, statusText, activePhaseId, durationMs) {
  durationMs = durationMs || 600;
  const bar = document.getElementById("genBar");
  if (!bar) return Promise.resolve();
  const startPct = parseFloat(bar.style.width) || 0;
  const startTime = performance.now();
  return new Promise(resolve => {
    function tick(now) {
      const t    = Math.min(1, (now - startTime) / durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      setProgress(startPct + (targetPct - startPct) * ease, statusText, activePhaseId);
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    }
    requestAnimationFrame(tick);
  });
}

async function renderLegoInstructions(data, container) {
  const { title, tagline, difficulty, estimatedPieces, steps } = data;
  const diffColor = { Beginner: "#00a650", Intermediate: "#f0a500", Advanced: "#e3000b" }[difficulty] || "#006db7";
  const diffDots  = { Beginner: 1, Intermediate: 2, Advanced: 3 }[difficulty] || 2;

  container.innerHTML = `
    <div class="lego-manual">

      <!-- COVER -->
      <div class="lego-cover">
        <div class="lego-cover-studs">${studRow(16)}</div>
        <div class="lego-cover-body">
          <div class="lego-cover-logo"><span class="lego-logo-text">LEGO</span><span class="lego-logo-sub">®</span></div>
          <div class="lego-cover-3d" id="cover3d"></div>
          <div class="lego-cover-title">${esc(title)}</div>
          <div class="lego-cover-tagline">${esc(tagline)}</div>
          <div class="lego-cover-meta">
            <div class="lego-meta-pill" style="border-color:${diffColor};color:${diffColor}">${'●'.repeat(diffDots)}${'○'.repeat(3-diffDots)} ${difficulty}</div>
            <div class="lego-meta-pill">🧱 ~${estimatedPieces} pieces</div>
            <div class="lego-meta-pill">📋 ${steps?.length || 0} steps</div>
          </div>
        </div>
        <div class="lego-cover-studs">${studRow(16)}</div>
      </div>

      <!-- PARTS LIST -->
      <div class="lego-page lego-parts-page">
        <div class="lego-page-header">
          <div class="lego-step-badge" style="background:#006db7">PARTS</div>
          <div class="lego-page-title">Parts You'll Need</div>
        </div>
        <div class="lego-parts-callout">${buildPartsCallout(steps)}</div>
        <div class="lego-page-corner">▲</div>
      </div>

      <!-- STEPS -->
      ${(steps || []).map((step, i) => renderStepHTML(step, i, steps.length)).join("")}

      <!-- FINISH -->
      <div class="lego-page lego-finish-page">
        <div class="lego-finish-icon">🏆</div>
        <div class="lego-finish-title">You're Done!</div>
        <div class="lego-finish-sub">Your <strong>${esc(title)}</strong> is complete.</div>
        <div class="lego-finish-stars">★ ★ ★ ★ ★</div>
        <div class="lego-finish-studs">${studRow(8)}</div>
      </div>

    </div>`;

  // -- Mount 3D scenes with progress
  const stepCount = (steps || []).length;
  const pctPer3D  = stepCount > 0 ? 29 / (stepCount + 1) : 29;
  let   pctNow    = 61;

  const lastStep = steps?.[steps.length - 1];
  if (lastStep?.bricks) {
    const coverEl = document.getElementById("cover3d");
    if (coverEl) {
      await animateTo(pctNow, "Rendering cover scene…", "3d", 250);
      const cleanup = await LEGO3D.render(coverEl, lastStep.bricks, { width: 340, height: 200, autoRotate: true });
      state.cleanups.push(cleanup);
      pctNow += pctPer3D;
    }
  }

  for (let i = 0; i < stepCount; i++) {
    const step = steps[i];
    const el   = document.getElementById("step3d-" + i);
    if (el && step.bricks) {
      await animateTo(pctNow, "Rendering step " + (i + 1) + " of " + stepCount + "…", "3d", 200);
      const cleanup = await LEGO3D.render(el, step.bricks, { width: el.clientWidth || 280, height: 220, autoRotate: false });
      state.cleanups.push(cleanup);
      pctNow += pctPer3D;
    }
  }

  await animateTo(100, "All done! Enjoy building 🧱", "done", 500);
}

function renderStepHTML(step, index, total) {
  const colors  = ["#e3000b","#006db7","#00a650","#f0a500","#9b59b6","#e67e22"];
  const color   = colors[index % colors.length];
  const newBricks = (step.bricks || []).filter((b) => b.isNew);

  return `
    <div class="lego-page lego-step-page">
      <div class="lego-page-header">
        <div class="lego-step-badge" style="background:${color}">${step.stepNumber}</div>
        <div class="lego-step-progress">
          ${[...Array(total)].map((_, i) =>
            `<div class="lego-progress-dot ${i < step.stepNumber ? "filled" : ""}" style="${i < step.stepNumber ? `background:${color}` : ""}"></div>`
          ).join("")}
        </div>
      </div>

      <div class="lego-step-body">
        <!-- 3D viewport -->
        <div class="lego-step-viewport">
          <div class="lego-3d-canvas" id="step3d-${index}"></div>
          <div class="lego-3d-hint">🖱 drag to rotate · scroll to zoom</div>
          ${newBricks.length ? `<div class="lego-new-badge">+ ${newBricks.length} new piece${newBricks.length > 1 ? "s" : ""}</div>` : ""}
        </div>

        <div class="lego-step-right">
          <div class="lego-step-instruction">${esc(step.instruction)}</div>
          ${step.tip ? `<div class="lego-step-tip"><span class="lego-tip-icon">💡</span>${esc(step.tip)}</div>` : ""}

          <!-- New parts for this step -->
          <div class="lego-step-parts-label">Add these pieces:</div>
          <div class="lego-step-parts">
            ${(step.parts || []).map((p) => `
              <div class="lego-part-callout">
                <div class="lego-part-swatch" style="background:${colorNameToHex(p.color)}"></div>
                <div class="lego-part-info">
                  <div class="lego-part-qty">×${p.qty}</div>
                  <div class="lego-part-name">${esc(p.name)}</div>
                  <div class="lego-part-color">${esc(p.color)}</div>
                </div>
              </div>`).join("")}
          </div>
        </div>
      </div>
      <div class="lego-page-corner">▲</div>
    </div>`;
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function buildPartsCallout(steps) {
  if (!steps?.length) return "";
  const agg = {};
  for (const step of steps)
    for (const p of (step.parts || []))
      agg[`${p.name}__${p.color}`] = agg[`${p.name}__${p.color}`]
        ? { ...agg[`${p.name}__${p.color}`], qty: agg[`${p.name}__${p.color}`].qty + p.qty }
        : { ...p };
  return Object.values(agg).map((p) => `
    <div class="lego-parts-item">
      <div class="lego-parts-swatch" style="background:${colorNameToHex(p.color)}"></div>
      <div class="lego-parts-qty">×${p.qty}</div>
      <div class="lego-parts-desc">${esc(p.name)}<br><small>${esc(p.color)}</small></div>
    </div>`).join("");
}

function studRow(count) {
  return [...Array(count)].map(() => `<div class="lego-stud-deco"></div>`).join("");
}

function colorNameToHex(name) {
  const map = {
    red:"#c91a09","bright red":"#c91a09",blue:"#0055a3","bright blue":"#0055a3",
    yellow:"#f2cd37","bright yellow":"#f2cd37",green:"#237841","bright green":"#4b974a",
    white:"#f4f4f4",black:"#1b2a34",grey:"#9ba0a1",gray:"#9ba0a1",
    "light grey":"#bdc6c8","dark grey":"#595d60",orange:"#fe8a18",
    purple:"#81007b",tan:"#d7ba8c",brown:"#5f3109","dark brown":"#352100",
    pink:"#fc97ac",lime:"#bbd96e","lime green":"#bbd96e",teal:"#00778b",
    sand:"#dcc8a0",azure:"#078bc9","medium azure":"#078bc9",
    "reddish brown":"#82422a","dark red":"#720e0f","dark green":"#184632",
    "dark orange":"#a95500","light blue":"#9fc3e0","medium blue":"#5a93db",
  };
  if (!name) return "#aaa";
  const k = name.toLowerCase().trim();
  if (map[k]) return map[k];
  for (const [key, val] of Object.entries(map)) if (k.includes(key) || key.includes(k.split(" ")[0])) return val;
  return "#aaa";
}

function showScanStatus(type, msg) {
  const el = document.getElementById("scanStatus");
  el.classList.remove("hidden");
  el.innerHTML = `<div class="scan-status ${type}">${type === "scanning" ? '<div class="spinner"></div>' : ""}<span>${msg}</span></div>`;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}

function esc(s) {
  return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}


// ── Infeasibility card ────────────────────────────────────────────────────────
function renderInfeasible(data) {
  const suggestions = (data.suggestions || []).map(s => `<li>${esc(s)}</li>`).join("");
  return `
    <div class="lego-infeasible">
      <div class="lego-infeasible-icon">🚧</div>
      <div class="lego-infeasible-title">Can't Build That With These Parts</div>
      <div class="lego-infeasible-reason">${esc(data.reason || "The available parts are not suitable for this build.")}</div>
      ${suggestions ? `
        <div class="lego-infeasible-suggestions-label">What would work better:</div>
        <ul class="lego-infeasible-suggestions">${suggestions}</ul>` : ""}
      <div class="lego-infeasible-tip">
        💡 Try adding more sets with standard bricks, or ask for a simpler build.
      </div>
    </div>`;
}

init();
