/**
 * lego3d.js  —  Three.js LEGO brick renderer  (v3)
 *
 * Grid units:  1 stud = STUD_PITCH (8) scene-units in X/Z
 *              1 layer = PLATE_H   (10) scene-units in Y  (gy=0 → ground)
 *
 * Brick objects:
 *   { id, color, studsWide, studsDeep, gx, gy, gz, isNew }
 *
 * New in v3:
 *  - Baseplate shows dimmed footprint "ghost" for all bricks placed in
 *    previous steps, so you can see where earlier layers sit.
 *  - New bricks pulse with a stronger yellow outline + slight emissive lift.
 *  - Old (non-new) bricks render with slightly desaturated colour + no outline.
 *  - Proper ambient-occlusion-style darkening between layers via a thin black
 *    shadow plane placed just under each brick body.
 *  - Camera framing accounts for the full cumulative bounding box of ALL bricks,
 *    not just new ones — so nothing ever gets clipped.
 */

const LEGO3D = (() => {

  // ── Physical constants ───────────────────────────────────────────────────────
  const SP   = 8;     // Stud pitch (X/Z)
  const PH   = 10;    // Plate height (Y per layer)
  const SR   = 2.2;   // Stud cylinder radius
  const SH   = 1.8;   // Stud cylinder height
  const WALL = 0.5;   // Gap between adjacent bricks (half per side)
  const BP_H = 3.2;   // Baseplate physical height
  const BP_PAD = 3;   // Extra studs of padding around build footprint

  // ── Colour map ───────────────────────────────────────────────────────────────
  const CM = {
    "red":"#c91a09","bright red":"#c91a09","dark red":"#720e0f",
    "blue":"#0055a3","bright blue":"#0055a3","medium blue":"#5a93db",
    "sand blue":"#6074a1","light blue":"#9fc3e0","dark blue":"#003152",
    "yellow":"#f2cd37","bright yellow":"#f2cd37",
    "green":"#237841","bright green":"#4b974a","dark green":"#184632",
    "lime":"#bbd96e","lime green":"#bbd96e","medium green":"#73dea7",
    "white":"#f4f4f4","black":"#1b2a34",
    "grey":"#9ba0a1","gray":"#9ba0a1",
    "light grey":"#bdc6c8","light gray":"#bdc6c8",
    "dark grey":"#595d60","dark gray":"#595d60",
    "orange":"#fe8a18","bright orange":"#fe8a18","dark orange":"#a95500",
    "purple":"#81007b","medium purple":"#9f6fa1",
    "tan":"#d7ba8c","dark tan":"#958a73",
    "brown":"#5f3109","reddish brown":"#82422a","dark brown":"#352100",
    "pink":"#fc97ac","bright pink":"#f2a5c0",
    "teal":"#00778b","azure":"#078bc9","medium azure":"#078bc9",
    "sand":"#dcc8a0","olive green":"#9b9a5a",
    "magenta":"#a625a0","lavender":"#b7b8c0",
  };

  function c2hex(name) {
    if (!name) return "#aaaaaa";
    const k = name.toLowerCase().trim();
    if (CM[k]) return CM[k];
    for (const [key, val] of Object.entries(CM))
      if (k.includes(key) || key.includes(k.split(" ")[0])) return val;
    return "#aaaaaa";
  }

  // ── THREE lazy-load ──────────────────────────────────────────────────────────
  let T = null;
  async function ensureThree() {
    if (T) return;
    T = await import("https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.module.js");
  }

  // ── Geometry / material caches ───────────────────────────────────────────────
  const _geo = new Map();
  const _mat = new Map();

  function studGeo() {
    if (!_geo.has("s")) _geo.set("s", new T.CylinderGeometry(SR, SR, SH, 16));
    return _geo.get("s");
  }
  function brickGeo(w, d) {
    const k = `${w}x${d}`;
    if (!_geo.has(k)) _geo.set(k, new T.BoxGeometry(w*SP - WALL*2, PH - 0.5, d*SP - WALL*2));
    return _geo.get(k);
  }
  function edgeGeo(w, d) {
    const k = `e${w}x${d}`;
    if (!_geo.has(k)) _geo.set(k, new T.EdgesGeometry(brickGeo(w, d)));
    return _geo.get(k);
  }
  function shadowGeo(w, d) {
    const k = `sh${w}x${d}`;
    if (!_geo.has(k)) _geo.set(k, new T.PlaneGeometry(w*SP - WALL*2, d*SP - WALL*2));
    return _geo.get(k);
  }

  function brickMat(hex, isNew) {
    const k = hex + (isNew ? "N" : "O");
    if (!_mat.has(k)) {
      const col = new T.Color(hex);
      // Old bricks: slightly darker + less saturated
      const c = isNew ? col : col.clone().lerp(new T.Color(0x888888), 0.18);
      _mat.set(k, new T.MeshPhongMaterial({
        color: c,
        shininess: isNew ? 70 : 30,
        specular: new T.Color(isNew ? 0x444444 : 0x222222),
        emissive: isNew ? col.clone().multiplyScalar(0.08) : new T.Color(0x000000),
      }));
    }
    return _mat.get(k);
  }
  function studMat(hex, isNew) {
    const k = hex + "st" + (isNew ? "N" : "O");
    if (!_mat.has(k)) {
      const col = new T.Color(hex);
      const lighter = (isNew ? col.clone() : col.clone().lerp(new T.Color(0x888888), 0.18))
                        .lerp(new T.Color(0xffffff), 0.18);
      _mat.set(k, new T.MeshPhongMaterial({ color: lighter, shininess: isNew ? 110 : 50, specular: new T.Color(0x444444) }));
    }
    return _mat.get(k);
  }
  const _shadowMat = () => {
    if (!_mat.has("shadow")) _mat.set("shadow", new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.12, depthWrite: false }));
    return _mat.get("shadow");
  };
  const _ghostMat = () => {
    if (!_mat.has("ghost")) _mat.set("ghost", new T.MeshBasicMaterial({ color: 0x88aacc, transparent: true, opacity: 0.18, side: T.DoubleSide, depthWrite: false }));
    return _mat.get("ghost");
  };
  const _ghostEdgeMat = () => {
    if (!_mat.has("gedge")) _mat.set("gedge", new T.LineBasicMaterial({ color: 0x4488bb, transparent: true, opacity: 0.45 }));
    return _mat.get("gedge");
  };
  const _newEdgeMat = () => {
    if (!_mat.has("newedge")) _mat.set("newedge", new T.LineBasicMaterial({ color: 0xffdd00, transparent: true, opacity: 0.9 }));
    return _mat.get("newedge");
  };

  // ── World-space position of a brick's centre ─────────────────────────────────
  function brickWorldPos(b) {
    const w = b.studsWide || 2, d = b.studsDeep || 2;
    return {
      x: b.gx * SP + (w * SP - WALL*2) / 2,
      y: b.gy * PH + PH / 2,
      z: b.gz * SP + (d * SP - WALL*2) / 2,
    };
  }

  // ── Build a single brick mesh group ─────────────────────────────────────────
  function makeBrick(b) {
    const hex = c2hex(b.color);
    const isN = !!b.isNew;
    const w = b.studsWide || 2, d = b.studsDeep || 2;
    const g = new T.Group();

    // Body
    const body = new T.Mesh(brickGeo(w, d), brickMat(hex, isN));
    body.castShadow = body.receiveShadow = true;
    g.add(body);

    // Studs
    const sg = studGeo(), sm = studMat(hex, isN);
    const bw = w*SP - WALL*2, bd = d*SP - WALL*2;
    for (let sx = 0; sx < w; sx++) {
      for (let sz = 0; sz < d; sz++) {
        const stud = new T.Mesh(sg, sm);
        stud.castShadow = true;
        stud.position.set(-bw/2 + SP/2 + sx*SP, PH/2 + SH/2, -bd/2 + SP/2 + sz*SP);
        g.add(stud);
      }
    }

    // Subtle contact shadow under brick (only on gy > 0 so not z-fighting baseplate)
    if (b.gy > 0) {
      const shad = new T.Mesh(shadowGeo(w, d), _shadowMat());
      shad.rotation.x = -Math.PI / 2;
      shad.position.set(0, -PH/2 + 0.1, 0);
      shad.renderOrder = 1;
      g.add(shad);
    }

    // Outline
    if (isN) {
      // New brick: bright yellow outline
      const edges = new T.LineSegments(edgeGeo(w, d), _newEdgeMat());
      g.add(edges);
    }

    const p = brickWorldPos(b);
    g.position.set(p.x, p.y, p.z);
    return g;
  }

  // ── Ghost outline: drawn flat on baseplate for every OLD brick ───────────────
  function makeGhostFootprint(b) {
    const w = b.studsWide || 2, d = b.studsDeep || 2;
    const g = new T.Group();

    // Semi-transparent fill
    const fill = new T.Mesh(shadowGeo(w, d), _ghostMat());
    fill.rotation.x = -Math.PI / 2;
    fill.renderOrder = 2;
    g.add(fill);

    // Edge outline
    const outline2d = new T.EdgesGeometry(new T.PlaneGeometry(w*SP - WALL*2, d*SP - WALL*2));
    const line = new T.LineSegments(outline2d, _ghostEdgeMat());
    line.rotation.x = -Math.PI / 2;
    line.renderOrder = 3;
    g.add(line);

    // Position flat on baseplate surface
    const bw = w*SP - WALL*2, bd = d*SP - WALL*2;
    g.position.set(
      b.gx * SP + bw/2,
      BP_H + 0.15,   // just above baseplate surface
      b.gz * SP + bd/2
    );
    return g;
  }

  // ── Baseplate ────────────────────────────────────────────────────────────────
  function makeBaseplate(allBricks) {
    // Compute footprint from all bricks
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of allBricks) {
      const w = b.studsWide || 2, d = b.studsDeep || 2;
      minX = Math.min(minX, b.gx);
      maxX = Math.max(maxX, b.gx + w - 1);
      minZ = Math.min(minZ, b.gz);
      maxZ = Math.max(maxZ, b.gz + d - 1);
    }
    if (!isFinite(minX)) { minX=0; maxX=6; minZ=0; maxZ=6; }

    const x0 = Math.max(0, minX - BP_PAD);
    const z0 = Math.max(0, minZ - BP_PAD);
    const xN = maxX + BP_PAD + 1;
    const zN = maxZ + BP_PAD + 1;
    const W  = (xN - x0) * SP;
    const D  = (zN - z0) * SP;

    const grp = new T.Group();

    // Plate body
    if (!_geo.has("bp")) _geo.set("bp_body", null); // force unique per call
    const plateGeo = new T.BoxGeometry(W, BP_H, D);
    const plateMat = new T.MeshPhongMaterial({ color: 0x3d7a35, shininess: 25 });
    const plate = new T.Mesh(plateGeo, plateMat);
    plate.receiveShadow = true;
    grp.add(plate);

    // Plate studs
    const sg = studGeo();
    const sm = new T.MeshPhongMaterial({ color: 0x357030, shininess: 55 });
    for (let sx = x0; sx < xN; sx++) {
      for (let sz = z0; sz < zN; sz++) {
        const stud = new T.Mesh(sg, sm);
        stud.position.set(
          (sx - x0)*SP + SP/2 - W/2,
          BP_H/2 + SH/2,
          (sz - z0)*SP + SP/2 - D/2
        );
        grp.add(stud);
      }
    }

    // Centre group so brick coordinates are absolute from 0,0
    grp.position.set(
      (x0 + (xN - x0)/2) * SP - SP/2,
      -BP_H/2,
      (z0 + (zN - z0)/2) * SP - SP/2
    );
    return grp;
  }

  // ── Scene bounds ─────────────────────────────────────────────────────────────
  function bounds(bricks) {
    let minX=Infinity, maxX=-Infinity, minZ=Infinity, maxZ=-Infinity, maxY=0;
    for (const b of bricks) {
      const w = b.studsWide||2, d = b.studsDeep||2;
      minX = Math.min(minX, b.gx);       maxX = Math.max(maxX, b.gx+w-1);
      minZ = Math.min(minZ, b.gz);       maxZ = Math.max(maxZ, b.gz+d-1);
      maxY = Math.max(maxY, b.gy);
    }
    if (!isFinite(minX)) { minX=0; maxX=6; minZ=0; maxZ=6; }
    return { minX, maxX, minZ, maxZ, maxY };
  }

  // ── Main public render function ──────────────────────────────────────────────
  async function render(container, bricks, opts = {}) {
    await ensureThree();

    const W = opts.width  || container.clientWidth  || 300;
    const H = opts.height || container.clientHeight || 240;

    // Scene
    const scene = new T.Scene();
    scene.background = new T.Color(0xeceae6);
    scene.fog = new T.Fog(0xeceae6, 400, 1000);

    // Camera
    const cam = new T.PerspectiveCamera(42, W/H, 0.5, 2000);

    // Renderer
    const renderer = new T.WebGLRenderer({ antialias: true });
    renderer.setSize(W, H);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type    = T.PCFSoftShadowMap;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Lights
    scene.add(new T.AmbientLight(0xffffff, 0.6));

    const sun = new T.DirectionalLight(0xfff4e0, 1.0);
    sun.position.set(150, 220, 100);
    sun.castShadow = true;
    Object.assign(sun.shadow, { mapSize: { width: 1024, height: 1024 } });
    Object.assign(sun.shadow.camera, { near:1, far:900, left:-220, right:220, top:220, bottom:-220 });
    scene.add(sun);

    scene.add(Object.assign(new T.DirectionalLight(0xc8d8ff, 0.4), {
      position: new T.Vector3(-100, 80, -80)
    }));

    // Geometry
    const allBricks = bricks && bricks.length ? bricks : [];
    const oldBricks = allBricks.filter(b => !b.isNew);
    const newBricks = allBricks.filter(b =>  b.isNew);

    // Baseplate (always full footprint of all bricks)
    scene.add(makeBaseplate(allBricks));

    // Ghost footprints for old bricks on baseplate
    for (const b of oldBricks) {
      scene.add(makeGhostFootprint(b));
    }

    // Old bricks (dimmed)
    for (const b of oldBricks) scene.add(makeBrick(b));

    // New bricks (highlighted)
    for (const b of newBricks) scene.add(makeBrick(b));

    // Camera framing — use full bounding box
    let cx, cy, cz, dist;
    if (allBricks.length) {
      const bn = bounds(allBricks);
      cx = ((bn.minX + bn.maxX) / 2 + 0.5) * SP;
      cz = ((bn.minZ + bn.maxZ) / 2 + 0.5) * SP;
      cy = (bn.maxY * PH) / 2 + PH;
      const spanX = (bn.maxX - bn.minX + 4) * SP;
      const spanZ = (bn.maxZ - bn.minZ + 4) * SP;
      const spanY = (bn.maxY + 3) * PH;
      dist = Math.max(spanX, spanZ, spanY) * 1.75;
    } else {
      cx = cy = cz = 0; dist = 150;
    }

    // Isometric-ish angle: 35° elevation, 45° azimuth (like real LEGO instructions)
    const elev = Math.PI * 0.22;  // ~40°
    const azim = Math.PI * 0.28;  // ~50°
    cam.position.set(
      cx + dist * Math.cos(elev) * Math.sin(azim),
      cy + dist * Math.sin(elev),
      cz + dist * Math.cos(elev) * Math.cos(azim)
    );
    cam.lookAt(cx, cy, cz);
    sun.target.position.set(cx, cy, cz);
    scene.add(sun.target);

    // ── Orbit controls (pointer drag + wheel) ───────────────────────────────
    const target = new T.Vector3(cx, cy, cz);
    let radius = cam.position.distanceTo(target);
    let phi    = Math.acos((cam.position.y - target.y) / radius);
    let theta  = Math.atan2(cam.position.x - target.x, cam.position.z - target.z);
    let dragging = false, prev = {x:0, y:0};
    const autoSpeed = opts.autoRotate ? 0.004 : 0;

    const cv = renderer.domElement;
    const onDown  = e => { dragging=true; prev={x:e.clientX,y:e.clientY}; e.preventDefault(); };
    const onUp    = () => dragging = false;
    const onMove  = e => {
      if (!dragging) return;
      theta -= (e.clientX - prev.x) * 0.012;
      phi    = Math.max(0.08, Math.min(Math.PI/2.05, phi + (e.clientY - prev.y) * 0.012));
      prev = {x:e.clientX,y:e.clientY};
    };
    const onWheel = e => { radius = Math.max(40, Math.min(900, radius + e.deltaY * 0.35)); };

    cv.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup",   onUp);
    window.addEventListener("pointermove", onMove);
    cv.addEventListener("wheel", onWheel, { passive: true });

    // Touch pinch-zoom
    let lastPinch = null;
    cv.addEventListener("touchstart",  e => { if (e.touches.length===1) onDown(e.touches[0]); });
    cv.addEventListener("touchend",    () => { dragging=false; lastPinch=null; });
    cv.addEventListener("touchmove", e => {
      if (e.touches.length===1) onMove(e.touches[0]);
      else if (e.touches.length===2) {
        const d=Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY);
        if (lastPinch) radius = Math.max(40, Math.min(900, radius+(lastPinch-d)*0.5));
        lastPinch=d;
      }
    }, {passive:true});

    let alive=true, animId;
    function animate() {
      if (!alive) return;
      animId = requestAnimationFrame(animate);
      if (!dragging) theta += autoSpeed;
      cam.position.set(
        target.x + radius*Math.sin(phi)*Math.sin(theta),
        target.y + radius*Math.cos(phi),
        target.z + radius*Math.sin(phi)*Math.cos(theta)
      );
      cam.lookAt(target);
      renderer.render(scene, cam);
    }
    animate();

    return () => {
      alive=false; cancelAnimationFrame(animId);
      cv.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      cv.removeEventListener("wheel", onWheel);
      renderer.dispose();
    };
  }

  return { render };
})();
