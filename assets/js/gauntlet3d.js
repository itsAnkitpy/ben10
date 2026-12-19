// Prototype 3D viewer: an original wrist gauntlet ("MK-1") built in three.js.
// Loaded on demand from index.html, so the rest of the site never pays for three.js.
//
// To try a generated model instead (for example a Meshy GLB), drop the file in
// assets/models/ and set MODEL_URL to its path. The procedural build stays as the fallback.
const MODEL_URL = null; // e.g. 'assets/models/gauntlet.glb'

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const GREEN = 0x4fdb1f;
// Hologram tint per series era; Master Control's malfunction red overrides all of them.
const ERA_TINT = { 'ben10': 0x8cff3a, 'alien-force': 0x2ee86a, 'ultimate-alien': 0xffbf3a, 'omniverse': 0x34f0d0 };
const GREEN_HOT = 0xa6ff5a;
const RED = 0xff2a1a;

/* ───────── Hologram of the dial's current alien ───────── */
// The site's alien cards are a green diamond with a black silhouette on black. We turn each
// one into an alpha mask once: the silhouette becomes solid, the diamond panel a faint glass.
const holoCache = new Map();
// Finished textures by URL, so a twist to an alien we've already processed swaps instantly.
const holoReady = new Map();
// One key per image, whether the page passed a relative path or the browser's absolute src.
const holoKey = url => { try{ return new URL(url, location.href).href; }catch(e){ return url; } };

// H is the texture height: 256 for the hologram over the core, larger for the full-screen projection.
const texKey = (url, H) => H === 256 ? url : url + '#h' + H;
function silhouetteTexture(url, H = 256){
  url = holoKey(url);
  const ck = texKey(url, H);
  if(holoCache.has(ck)) return holoCache.get(ck);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const W = Math.max(1, Math.round(img.naturalWidth / img.naturalHeight * H));
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, W, H);
      const d = ctx.getImageData(0, 0, W, H), px = d.data;
      for(let y = 0; y < H; y++){
        let L = -1, R = -1;
        for(let x = 0; x < W; x++) if(px[(y * W + x) * 4 + 1] > 90){ if(L < 0) L = x; R = x; }
        for(let x = 0; x < W; x++){
          const i = (y * W + x) * 4, g = px[i + 1];
          let a = 0;
          if(L >= 0 && x >= L && x <= R) a = g > 90 ? 0.08 : 1 - 0.92 * (g / 90);
          px[i] = px[i + 1] = px[i + 2] = 255;
          px[i + 3] = Math.round(a * 255);
        }
      }
      ctx.putImageData(d, 0, 0);
      const tex = new THREE.CanvasTexture(c);
      tex.userData.aspect = W / H;
      holoReady.set(ck, tex);
      resolve(tex);
    };
    img.onerror = reject;
    img.src = url;
  });
  holoCache.set(ck, p);
  p.catch(() => holoCache.delete(ck));
  return p;
}

// Volumetric hologram: a stack of copies of the alien's silhouette, spaced in depth with falling
// brightness. Seen at an angle the layers separate and it reads as a solid shape made of light.
function makeHologram(layers = 10){
  const group = new THREE.Group();
  const uniforms = {
    map: { value: null }, uTime: { value: 0 }, uGlitch: { value: 0 },
    uOpacity: { value: 0 }, uColor: { value: new THREE.Color(GREEN) },
  };
  const vertexShader = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
  const fragmentShader = `
    uniform sampler2D map; uniform float uTime, uGlitch, uOpacity, uLayer, uWeight; uniform vec3 uColor; varying vec2 vUv;
    float h(float n){ return fract(sin(n) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      float band = floor(uv.y * 24.0) + floor(uTime * 18.0) + uLayer * 3.0;
      uv.x += (h(band) - 0.5) * 0.14 * uGlitch * step(0.5, h(band + 7.0));
      if(uv.x < 0.0 || uv.x > 1.0) discard;
      float a = texture2D(map, uv).a;
      float scan = 0.78 + 0.22 * sin(vUv.y * 160.0 - uTime * 4.0 + uLayer);
      float sweep = 0.55 * smoothstep(0.05, 0.0, abs(vUv.y - fract(uTime * 0.35 - uLayer * 0.012)));
      float flick = 1.0 - uGlitch * 0.6 * h(floor(uTime * 30.0) + uLayer);
      float base = smoothstep(0.0, 0.1, vUv.y);
      gl_FragColor = vec4(uColor * a * (scan + sweep) * flick * base * uOpacity * uWeight, 1.0);
    }`;

  // Brightness per layer: the front copy carries the detail, the rest fade back. Normalised so the
  // stack seen head-on is about as bright as a single image, which keeps the bloom in check.
  const n = Math.max(1, layers), FRONT = 0.62, BACK_TOTAL = n > 1 ? 0.62 : 0;
  const raw = [...Array(n)].map((_, k) => k === 0 ? 0 : Math.pow(1 - k / n, 1.6));
  const rawSum = raw.reduce((x, y) => x + y, 0) || 1;
  const SPACING = 0.042;

  const stack = new THREE.Group();          // scaled to the image; layers sit along its local z
  const geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  for(let k = 0; k < n; k++){
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uLayer: { value: k }, uWeight: { value: k === 0 ? FRONT : BACK_TOTAL * raw[k] / rawSum } },
      vertexShader, fragmentShader,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    const plane = new THREE.Mesh(geo, mat);
    plane.position.z = -k * SPACING;
    plane.scale.setScalar(1 + k * 0.012);    // back layers a touch larger, like light spreading
    plane.renderOrder = 2;
    stack.add(plane);
  }
  stack.position.z = (n - 1) * SPACING / 2; // centre the stack over the core
  const pivot = new THREE.Group();          // turns to face the camera
  pivot.add(stack);
  group.add(pivot);

  // Faint beam from the crystal up to the image.
  const beamMat = new THREE.MeshBasicMaterial({
    color: GREEN, transparent: true, opacity: 0.05, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.1, 0.3, 32, 1, true).translate(0, -0.15, 0), beamMat);
  group.add(beam);

  group.visible = false;
  return { group, pivot, stack, beam, uniforms, beamMat };
}

/* ───────── Materials ───────── */
function makeMaterials(){
  return {
    gunmetal: new THREE.MeshStandardMaterial({ color: 0x1b1f1c, metalness: 0.75, roughness: 0.42 }),
    plate:    new THREE.MeshStandardMaterial({ color: 0x2c312d, metalness: 0.7, roughness: 0.38 }),
    dark:     new THREE.MeshStandardMaterial({ color: 0x0a0c0a, metalness: 0.4, roughness: 0.7, side: THREE.DoubleSide }),
    edge:     new THREE.MeshStandardMaterial({ color: 0x585e59, metalness: 0.9, roughness: 0.3 }),
    glow:     new THREE.MeshStandardMaterial({ color: 0x0a0c0a, emissive: GREEN, emissiveIntensity: 1.5, roughness: 0.4 }),
    core:     new THREE.MeshStandardMaterial({ color: 0x0a0c0a, emissive: GREEN_HOT, emissiveIntensity: 2.4, roughness: 0.15, metalness: 0.1, flatShading: true }),
  };
}

/* ───────── Geometry helpers ───────── */
// Thick curved plate: an annulus sector extruded along the band's axis (X).
function arcPlate(rIn, rOut, a0, a1, depth, bevel = 0.025){
  const s = new THREE.Shape();
  s.absarc(0, 0, rOut, a0, a1, false);
  s.absarc(0, 0, rIn, a1, a0, true);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 36,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(Math.PI / 2);           // extrusion axis Z → X
  return g;
}

// Regular polygon prism that grows upward (+Y), with a soft bevel.
function polyPrism(sides, radius, height, bevel = 0.03, rotation = 0){
  const s = new THREE.Shape();
  for(let i = 0; i < sides; i++){
    const a = rotation + (i / sides) * Math.PI * 2;
    const x = Math.cos(a) * radius, y = Math.sin(a) * radius;
    i ? s.lineTo(x, y) : s.moveTo(x, y);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: height, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2,
  });
  g.rotateX(-Math.PI / 2);          // extrusion axis Z → Y
  return g;
}

// Place an object on the band's surface at angle `a` (0 = top, + toward the viewer) and axial offset x.
function onBand(obj, radius, a, x = 0){
  obj.position.set(x, Math.cos(a) * radius, Math.sin(a) * radius);
  obj.rotation.x = a;
  return obj;
}

/* ───────── The gauntlet ───────── */
// Band axis runs along X (wrist at -X, elbow at +X). Top of the device faces +Y.
export function buildGauntlet(M = makeMaterials()){
  const root = new THREE.Group();
  root.name = 'gauntlet';
  const glowParts = [];

  // Main sleeve: slightly tapered tube, open at both ends, with a dark liner.
  const LEN = 2.7, R_WRIST = 1.0, R_ELBOW = 1.16;
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(R_ELBOW, R_WRIST, LEN, 64, 1, true), M.gunmetal);
  sleeve.rotation.z = Math.PI / 2;  // axis Y → X (top radius ends up at +X)
  root.add(sleeve);
  const liner = new THREE.Mesh(new THREE.CylinderGeometry(R_ELBOW - 0.09, R_WRIST - 0.09, LEN, 64, 1, true), M.dark);
  liner.rotation.z = Math.PI / 2;
  root.add(liner);

  const rAt = x => R_WRIST + (R_ELBOW - R_WRIST) * ((x + LEN / 2) / LEN);

  // End cuffs: chunky metal rings with a thin glowing seam just inside each.
  for(const x of [-LEN / 2, LEN / 2]){
    const r = rAt(x);
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(r - 0.02, 0.085, 16, 72), M.edge);
    cuff.rotation.y = Math.PI / 2; cuff.position.x = x;
    root.add(cuff);
    const seam = new THREE.Mesh(new THREE.TorusGeometry(r + 0.01, 0.022, 8, 72), M.glow);
    seam.rotation.y = Math.PI / 2; seam.position.x = x + (x < 0 ? 0.2 : -0.2);
    root.add(seam); glowParts.push(seam);
  }

  // Segmented armour: four overlapping plates across the top and sides.
  const plateXs = [-0.95, -0.32, 0.32, 0.95];
  const plates = [];
  plateXs.forEach((x, i) => {
    const r = rAt(x);
    // the core sits between the middle two plates, so those leave a gap on top
    const top = i === 1 || i === 2;
    const spans = top ? [[0.78, 2.1], [-2.1, -0.78]] : [[-2.15, 2.15]];
    for(const [a0, a1] of spans){
      // shape angle θ maps to band angle a as θ = π/2 + a (see arcPlate's rotation)
      const p = new THREE.Mesh(arcPlate(r + 0.02, r + 0.13, Math.PI / 2 + a0, Math.PI / 2 + a1, 0.5), M.plate);
      p.position.x = x;
      p.userData.restX = x;
      root.add(p); plates.push(p);
    }
  });

  // Glowing grooves in the gaps between plates.
  for(const x of [-0.635, 0.635]){
    const groove = new THREE.Mesh(new THREE.TorusGeometry(rAt(x) + 0.03, 0.025, 8, 96), M.glow);
    groove.rotation.y = Math.PI / 2; groove.position.x = x;
    root.add(groove); glowParts.push(groove);
  }

  // Underside spine: a dark strap with three glowing grip lights.
  const strap = new THREE.Mesh(arcPlate(R_WRIST + 0.01, R_WRIST + 0.07, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5, LEN - 0.4), M.dark);
  root.add(strap);
  [-0.7, 0, 0.7].forEach(x => {
    const dot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.04, 0.12), M.glow);
    onBand(dot, rAt(x) + 0.08, Math.PI, x);
    root.add(dot); glowParts.push(dot);
  });

  // Side vents: a recessed housing on each flank with five glowing slats.
  for(const side of [1, -1]){
    const a = side * (Math.PI / 2);
    const housing = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.08, 0.5), M.dark);
    onBand(housing, rAt(0) + 0.16, a, 0);
    root.add(housing);
    for(let k = 0; k < 5; k++){
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.05, 0.36), M.glow);
      onBand(slat, rAt(0) + 0.2, a, -0.44 + k * 0.22);
      root.add(slat); glowParts.push(slat);
    }
    // bolts at the housing corners
    for(const bx of [-0.52, 0.52]) for(const bz of [-0.19, 0.19]){
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.05, 12), M.edge);
      const holder = new THREE.Group();
      onBand(holder, rAt(0) + 0.21, a, bx);
      bolt.position.z = bz;
      holder.add(bolt);
      root.add(holder);
    }
  }

  // Elbow fins: two swept blades on the rear top with glowing leading edges.
  for(const side of [1, -1]){
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(1.15, 0); s.lineTo(1.0, 0.46); s.lineTo(0.2, 0.16); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.06, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 1 });
    g.translate(0, 0, -0.03);
    const fin = new THREE.Mesh(g, M.plate);
    const holder = new THREE.Group();
    onBand(holder, rAt(0.6) + 0.1, side * 0.55, 0.3);
    holder.add(fin);
    root.add(holder);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.03, 0.08), M.glow);
    edge.position.set(0.6, 0.31, 0);
    edge.rotation.z = Math.atan2(0.3, 0.8);
    holder.add(edge); glowParts.push(edge);
  }

  // Core module on top: a bevelled hexagonal housing, a dark well, and a faceted crystal.
  const core = new THREE.Group();
  core.name = 'core';
  core.position.y = rAt(0) - 0.05;
  root.add(core);
  core.add(new THREE.Mesh(polyPrism(6, 0.9, 0.4, 0.05, Math.PI / 6), M.gunmetal));
  const rim = new THREE.Mesh(polyPrism(6, 0.76, 0.08, 0.02, Math.PI / 6), M.edge);
  rim.position.y = 0.44; core.add(rim);
  const well = new THREE.Mesh(polyPrism(6, 0.62, 0.06, 0.0, Math.PI / 6), M.dark);
  well.position.y = 0.52; core.add(well);

  // Crystal: a six-sided bipyramid, low and wide, with flat facets that catch the bloom.
  const crystal = new THREE.Mesh(new THREE.CylinderGeometry(0.0, 0.44, 0.42, 6), M.core);
  crystal.position.y = 0.85;
  const crystalBase = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.28, 0.16, 6), M.core);
  crystalBase.position.y = 0.56;
  crystal.name = 'crystal'; crystalBase.name = 'crystal';
  const rig = new THREE.Group();          // rises out of the housing on power-up
  rig.add(crystal, crystalBase);
  core.add(rig);
  glowParts.push(crystal, crystalBase);

  // Three clamps lean in over the crystal, 120° apart.
  const arms = [];
  for(let k = 0; k < 3; k++){
    const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.46, 0.14), M.edge);
    const holder = new THREE.Group();
    holder.rotation.y = a;
    // hinge at the clamp's foot, so it can fold flat and swing up on power-up
    const arm = new THREE.Group();
    arm.position.set(0.72, 0.524, 0);
    clamp.position.set(-0.12, 0.196, 0);
    clamp.rotation.z = 0.55;
    arm.add(clamp);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.06), M.glow);
    tip.position.set(-0.25, 0.406, 0);
    arm.add(tip); glowParts.push(tip);
    holder.add(arm); arms.push(arm);
    core.add(holder);
  }

  // Six small status pips around the housing's top face.
  for(let k = 0; k < 6; k++){
    const a = (k / 6) * Math.PI * 2;
    const pip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.03, 0.14), M.glow);
    pip.position.set(Math.cos(a) * 0.83, 0.465, Math.sin(a) * 0.83);
    pip.rotation.y = -a;
    core.add(pip); glowParts.push(pip);
  }

  // A light inside the crystal tints the nearby metal.
  const coreLight = new THREE.PointLight(GREEN, 1.2, 2.2, 2);
  coreLight.position.y = 0.9;
  core.add(coreLight);

  root.userData = { core, coreLight, glowParts, crystalParts: [crystal, crystalBase], plates, rig, arms };
  return root;
}

/* ───────── Viewer ───────── */
function webglAvailable(){
  try{
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  }catch{ return false; }
}

export function createViewer(container, { reducedMotion = false, preload = [], holoLayers } = {}){
  if(!webglAvailable()) throw new Error('webgl-unavailable');

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050605);
  scene.fog = new THREE.Fog(0x050605, 9, 16);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.22;

  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  camera.position.set(5.6, 3.4, 6.8);

  // Key, rim and a low green fill.
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, 6, 5); scene.add(key);
  const rimL = new THREE.DirectionalLight(0xd8f0d0, 1.2); rimL.position.set(-5, 2, -4); scene.add(rimL);
  scene.add(new THREE.HemisphereLight(0x3a403c, 0x050605, 0.35));

  // Holo pad under the device.
  const pad = new THREE.Group();
  const padRing = new THREE.Mesh(new THREE.RingGeometry(1.9, 1.96, 96),
    new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.35 }));
  const padRing2 = new THREE.Mesh(new THREE.RingGeometry(2.25, 2.27, 96),
    new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.15 }));
  const padDisc = new THREE.Mesh(new THREE.CircleGeometry(1.9, 96),
    new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0.03 }));
  for(const m of [padRing, padRing2, padDisc]){ m.rotation.x = -Math.PI / 2; pad.add(m); }
  pad.position.y = -1.75;
  scene.add(pad);

  const stage = new THREE.Group();   // what spins
  scene.add(stage);
  let model = buildGauntlet();
  model.rotation.set(0, 0, 0.12);    // slight tilt toward the elbow, like it's worn
  stage.add(model);

  // Hologram sits just above the crystal's tip.
  // Fewer layers on phones and low-core machines: each layer is one more transparent pass.
  const lowEnd = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || (navigator.hardwareConcurrency || 8) <= 4;
  const holo = makeHologram(holoLayers || (lowEnd ? 6 : 10));
  stage.add(holo.group);
  stage.updateMatrixWorld(true);
  const tip = new THREE.Vector3();
  const crystalTip = model.userData.crystalParts?.[0];
  if(crystalTip){ crystalTip.getWorldPosition(tip); tip.y += 0.21; } else tip.set(0, 2.1, 0);
  const HOLO_H = 1.15;
  holo.group.position.set(tip.x, tip.y + 0.3, tip.z);

  // The hologram always shows the latest alien the page named. A texture that is already built is
  // applied in the same frame; one that is still loading is applied when it lands, but only if it is
  // still the latest, so a slow image can never overwrite a newer pick.
  let holoTarget = null, holoPulse = 0, holoShown = 0, hiShown = false;
  // Projection: while the page shows a transform, the hologram rises off the core and grows to fill
  // most of the screen in front of the camera; on revert or timeout it collapses back onto the core.
  const PROJ_TEX_H = lowEnd ? 448 : 640;
  holo.pivot.rotation.order = 'YXZ';       // yaw, then tilt back toward the camera when projected
  let proj = 0, projGoal = 0;
  const restPos = new THREE.Vector3(), projPos = new THREE.Vector3(), camFwd = new THREE.Vector3();
  function applyHolo(tex){
    holo.uniforms.map.value = tex;
    holo.stack.scale.set(HOLO_H * Math.min(tex.userData.aspect, 1.4), HOLO_H, 1);
    holo.group.visible = true;
  }
  function setAlien(url){
    if(!url) return;
    const key = holoKey(url);
    if(key === holoTarget) return;
    holoTarget = key;
    holoPulse = 1;
    const ready = holoReady.get(texKey(key, PROJ_TEX_H)) || holoReady.get(key);
    if(ready) applyHolo(ready);
    else silhouetteTexture(key).then(tex => { if(key === holoTarget && !hiShown) applyHolo(tex); })
      .catch(err => console.warn('[gauntlet3d] hologram image failed', err));
    hiShown = !!(ready && ready === holoReady.get(texKey(key, PROJ_TEX_H)));
    if(projGoal > 0) wantHi();
  }
  // A sharper copy for the projection, so the silhouette holds up at screen size.
  function wantHi(){
    const key = holoTarget;
    if(!key || hiShown) return;
    silhouetteTexture(key, PROJ_TEX_H).then(tex => {
      if(key === holoTarget){ applyHolo(tex); hiShown = true; }
    }).catch(() => {});
  }
  if(window.__omniCurrent) setAlien(window.__omniCurrent.img);

  // Build every roster silhouette in the background, one at a time, so twists never wait on a load.
  let preloadAlive = true;
  (async () => {
    for(const url of preload){
      if(!preloadAlive) return;
      try{ await silhouetteTexture(url); }catch(e){}
      await new Promise(r => setTimeout(r, 16));
    }
  })();

  // Master Control: the page tells us when its scramble starts and ends.
  let surge = 0;
  let scrambling = false, scrambleMix = 0;
  // Era tint: eased toward the era of the alien the page names, so switching series fades the colour.
  const eraColor = new THREE.Color(ERA_TINT['alien-force']), eraGoal = eraColor.clone();
  const setEra = era => { if(era && ERA_TINT[era]) eraGoal.set(ERA_TINT[era]); };
  if(window.__omniCurrent) setEra(window.__omniCurrent.era);
  const onAlien = e => { setAlien(e.detail && e.detail.img); setEra(e.detail && e.detail.era); };
  const onScramble = e => {
    const st = e.detail && e.detail.state;
    if(st === 'start') scrambling = true;
    if(st === 'end'){ scrambling = false; surge = 1; }
  };
  window.addEventListener('omni:alien', onAlien);
  window.addEventListener('omni:scramble', onScramble);

  if(MODEL_URL){
    import('three/addons/loaders/GLTFLoader.js').then(({ GLTFLoader }) => {
      new GLTFLoader().load(MODEL_URL, gltf => {
        const g = gltf.scene;
        const box = new THREE.Box3().setFromObject(g);
        const size = box.getSize(new THREE.Vector3()).length();
        g.scale.setScalar(3.4 / size);
        box.setFromObject(g);
        g.position.sub(box.getCenter(new THREE.Vector3()));
        stage.remove(model);
        model = g;
        model.userData = { glowParts: [], crystalParts: [] };
        stage.add(model);
      }, undefined, err => console.warn('[gauntlet3d] GLB failed, keeping the built-in model', err));
    });
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 4.2;
  controls.maxDistance = 13;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.target.set(0, 0.85, 0);
  controls.autoRotate = !reducedMotion;
  controls.autoRotateSpeed = 1.1;
  controls.update();

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  // The scene renders in linear HDR, so a threshold above 1 keeps lit metal out of the bloom:
  // only the emissive core, vents and edge strips glow.
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.38, 0.3, 1.05);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // Tap the crystal for a power surge.
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
  renderer.domElement.addEventListener('pointerup', e => {
    if(!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6){ down = null; return; }
    down = null;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if(ray.intersectObject(model, true).some(h => h.object.name === 'crystal')) surge = 1;
  });

  function resize(){
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.setSize(w, h);
    camera.aspect = w / h;
    // keep the whole device in frame on tall phone screens
    camera.fov = w / h < 0.8 ? 48 : 35;
    // make room for the HUD readout: on wide screens it sits on the right, so the gauntlet moves left;
    // on portrait screens it sits below, so the gauntlet moves up. Matches the CSS breakpoints.
    if(w >= 640 && w >= h) camera.setViewOffset(w, h, Math.round(Math.min(170, w * 0.12)), 0, w, h);
    else camera.setViewOffset(w, h, 0, Math.round(h * 0.08), w, h);
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  const clock = new THREE.Clock();
  let running = false, raf = 0;

  // Power-up: plates slide apart from closed, the crystal rises, the clamps swing up, the glow climbs.
  // `recharge` replays only the core part (after a timeout), leaving the plates where they are.
  const POWER_S = 1.7;
  let powerT = reducedMotion ? POWER_S : 0, powerPlates = true;
  function powerUp(withPlates){ powerPlates = withPlates; powerT = reducedMotion ? POWER_S : 0; }

  // Timeout: blink (drain + red pulse in step with the page's 0.7s alarm), blast, then dead until revert.
  let toPhase = null, toT = 0, toMs = 0;
  const onTimeout = e => {
    const st = e.detail && e.detail.state;
    if(st === 'blink' || st === 'blast'){ toPhase = st; toT = 0; toMs = (e.detail.ms || 1000) / 1000; }
    else if(st === 'end' && toPhase){ toPhase = null; powerUp(false); }
  };
  window.addEventListener('omni:timeout', onTimeout);
  const glowMat = model.userData.glowParts?.[0]?.material;
  const coreMat = model.userData.crystalParts?.[0]?.material;
  const C_GREEN = new THREE.Color(GREEN), C_HOT = new THREE.Color(GREEN_HOT), C_RED = new THREE.Color(RED);

  function frame(){
    raf = requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    const clamp01 = v => Math.min(1, Math.max(0, v));
    const outCubic = v => 1 - Math.pow(1 - v, 3);
    const outBack = v => { const c = 1.6; return 1 + (c + 1) * Math.pow(v - 1, 3) + c * Math.pow(v - 1, 2); };

    // Power-up on open (and recharge after a timeout).
    if(powerT < POWER_S) powerT = Math.min(POWER_S, powerT + dt);
    const pt = powerT;
    const ud = model.userData;
    if(powerPlates){
      stage.scale.setScalar(0.88 + 0.12 * outCubic(clamp01(pt / 0.9)));
      const k = outBack(clamp01((pt - 0.05) / 0.55));
      ud.plates?.forEach(p => { p.position.x = p.userData.restX * (0.45 + 0.55 * k); });
    }
    if(ud.rig){
      const k = outBack(clamp01((pt - 0.35) / 0.6));
      ud.rig.position.y = -0.5 * (1 - k);
      ud.rig.scale.setScalar(0.6 + 0.4 * clamp01(k));
    }
    ud.arms?.forEach(arm => { arm.rotation.z = -1.3 * (1 - outCubic(clamp01((pt - 0.7) / 0.5))); });
    const ease = outCubic(clamp01((pt - 0.3) / 0.9));        // glow level during power-up

    surge = Math.max(0, surge - dt * 1.6);
    const breathe = reducedMotion ? 0 : Math.sin(t * 2.2) * 0.2;
    let glowI = (1.5 + breathe * 0.5 + surge * 1.2) * ease;
    let coreI = (2.4 + breathe + surge * 2.5) * ease;
    const light = model.userData.coreLight;
    let lightI = (1.2 + breathe + surge * 3) * ease;
    if(!reducedMotion){
      model.position.y = Math.sin(t * 1.3) * 0.05;
      pad.children[0].material.opacity = 0.3 + Math.sin(t * 2.2) * 0.06 + surge * 0.2;
    }

    // Timeout: the core drains and pulses red with the alarm, then one red blast, then dark.
    let red = 0, holoFade = 1, shake = 0;
    if(toPhase){
      toT += dt;
      red = 1;
      if(toPhase === 'blink'){
        const level = 1 - 0.85 * clamp01(toT / toMs);                     // drain
        const pulse = reducedMotion ? 0.6 : 0.5 - 0.5 * Math.cos(2 * Math.PI * toT / 0.7);
        coreI = 2.4 * level * (0.2 + 0.9 * pulse);
        glowI = 1.5 * level * (0.15 + 0.85 * pulse);
        lightI = 1.6 * level * (0.2 + pulse);
        holoFade = level * (reducedMotion ? 0.6 : (Math.random() < 0.15 ? 0.2 : 0.4 + 0.6 * pulse));
      }else if(toPhase === 'blast'){
        const u = clamp01(toT / toMs);
        const peak = u < 0.22 ? 0.4 + 0.6 * (u / 0.22) : 1 - (u - 0.22) / 0.78;   // matches the page's blast
        coreI = 5 * peak; glowI = 2.4 * peak; lightI = 5 * peak;
        holoFade = 0;
        shake = reducedMotion ? 0 : peak * 0.5;
      }
    }

    // Master Control glitch: core and light go red, the device shakes and the strips stutter.
    const goal = scrambling ? 1 : 0;
    scrambleMix = reducedMotion ? goal : scrambleMix + (goal - scrambleMix) * Math.min(1, dt * (scrambling ? 10 : 3));
    const m = Math.max(scrambleMix, red);
    shake = Math.max(shake, reducedMotion ? 0 : scrambleMix);
    if(scrambleMix > 0.05 && !reducedMotion && Math.random() < 0.3) glowI *= 0.15;
    if(glowMat){ glowMat.emissiveIntensity = glowI; glowMat.emissive.copy(C_GREEN).lerp(C_RED, red ? 0.9 : m * 0.45); }
    if(coreMat){ coreMat.emissiveIntensity = coreI; coreMat.emissive.copy(C_HOT).lerp(C_RED, m); }
    if(light){ light.intensity = lightI; light.color.copy(C_GREEN).lerp(C_RED, m); }
    if(shake > 0.01){
      model.position.x = (Math.random() - 0.5) * 0.06 * shake;
      model.position.z = (Math.random() - 0.5) * 0.06 * shake;
      model.rotation.z = 0.12 + (Math.random() - 0.5) * 0.06 * shake;
    }else{
      model.position.x = model.position.z = 0;
      model.rotation.z = 0.12;
    }

    // Hologram: faces the camera around its vertical axis, rides the bob, glitches on change.
    // It switches on once the crystal is up, and fades out as the watch times out.
    if(holo.group.visible){
      holoShown = Math.min(1, holoShown + dt * 2.5);
      holoPulse = Math.max(0, holoPulse - dt * 5);
      // Projection target: on during a transform, shrinking with the drain if it times out.
      const transforming = document.body.classList.contains('transforming');
      projGoal = !transforming ? 0 : toPhase === 'blink' ? Math.max(0, 1 - toT / toMs) : toPhase === 'blast' ? 0 : 1;
      if(projGoal > 0 && !hiShown) wantHi();
      const rate = projGoal > proj ? 1.6 : (toPhase ? 3 : 2.2);
      proj = reducedMotion ? projGoal : proj + Math.sign(projGoal - proj) * Math.min(Math.abs(projGoal - proj), dt * rate);
      const pe = proj * proj * (3 - 2 * proj);                      // smoothstep

      restPos.set(tip.x, tip.y + 0.3 + model.position.y, tip.z);
      let s = 1;
      if(pe > 0.001){
        // Size it to fill most of the frame, by height or width, whichever runs out first.
        const D = 3.2;
        const visH = 2 * D * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
        const portrait = camera.aspect < 1;
        const aspect = holo.stack.scale.x / HOLO_H;
        const sFull = Math.min((portrait ? 0.6 : 0.74) * visH / HOLO_H, 0.86 * visH * camera.aspect / (HOLO_H * Math.max(aspect, 0.5)));
        camera.getWorldDirection(camFwd);
        projPos.copy(camera.position).addScaledVector(camFwd, D);
        projPos.y -= sFull * HOLO_H * 0.5;                           // the image's origin is its base
        stage.worldToLocal(projPos);
        s = 1 + (sFull / stage.scale.x - 1) * pe;
        holo.group.position.lerpVectors(restPos, projPos, pe);
        holo.group.position.y += Math.sin(Math.PI * pe) * 0.7;       // rises off the watch on the way out
      }else{
        holo.group.position.copy(restPos);
      }
      holo.group.scale.setScalar(s);
      holo.beam.visible = pe < 0.05;
      // Mostly faces the camera, but swings up to about 30° off as the view orbits, so the depth layers
      // part and the hologram reads as solid. It never turns edge-on. Projected, it sways gently instead.
      const az = Math.atan2(camera.position.x - holo.group.position.x, camera.position.z - holo.group.position.z);
      const sway = reducedMotion ? 0.25 : 0.32 * Math.sin(t * 0.6);
      holo.pivot.rotation.y = az + (1 - pe) * 0.52 * Math.sin(az) + pe * sway;
      holo.pivot.rotation.x = pe > 0.001 ? -Math.asin(Math.max(-1, Math.min(1, -camFwd.y))) * pe : 0;
      eraColor.lerp(eraGoal, reducedMotion ? 1 : Math.min(1, dt * 4));
      const u = holo.uniforms;
      const on = clamp01((pt - 1.0) / 0.45);
      u.uTime.value = reducedMotion ? 0 : t;
      u.uGlitch.value = reducedMotion ? 0 : Math.max(holoPulse, m, 1 - on);
      u.uOpacity.value = holoShown * on * holoFade * (1 - 0.4 * pe) * (reducedMotion ? 1 : 0.9 + Math.sin(t * 3.1) * 0.1);
      u.uColor.value.copy(eraColor).lerp(C_RED, m);
      holo.beamMat.color.copy(u.uColor.value);
      holo.beamMat.opacity = 0.05 * u.uOpacity.value;
    }

    controls.update();
    composer.render();
  }

  function onVisibility(){ document.hidden ? stop() : (wantRunning && start()); }
  let wantRunning = false;
  document.addEventListener('visibilitychange', onVisibility);

  function start(){
    wantRunning = true;
    if(running || document.hidden) return;
    running = true;
    clock.getDelta();
    frame();
  }
  function stop(){
    running = false;
    cancelAnimationFrame(raf);
  }

  return {
    start,
    pause(){ wantRunning = false; stop(); },
    replayIntro(){ powerUp(true); },
    dispose(){
      wantRunning = false; stop(); ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      preloadAlive = false;
      window.removeEventListener('omni:alien', onAlien);
      window.removeEventListener('omni:scramble', onScramble);
      window.removeEventListener('omni:timeout', onTimeout);
      controls.dispose(); composer.dispose(); pmrem.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
