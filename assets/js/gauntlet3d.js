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
const GREEN_HOT = 0xa6ff5a;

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
  plateXs.forEach((x, i) => {
    const r = rAt(x);
    // the core sits between the middle two plates, so those leave a gap on top
    const top = i === 1 || i === 2;
    const spans = top ? [[0.78, 2.1], [-2.1, -0.78]] : [[-2.15, 2.15]];
    for(const [a0, a1] of spans){
      // shape angle θ maps to band angle a as θ = π/2 + a (see arcPlate's rotation)
      const p = new THREE.Mesh(arcPlate(r + 0.02, r + 0.13, Math.PI / 2 + a0, Math.PI / 2 + a1, 0.5), M.plate);
      p.position.x = x;
      root.add(p);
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
  core.add(crystal, crystalBase);
  glowParts.push(crystal, crystalBase);

  // Three clamps lean in over the crystal, 120° apart.
  for(let k = 0; k < 3; k++){
    const a = (k / 3) * Math.PI * 2 + Math.PI / 6;
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.46, 0.14), M.edge);
    const holder = new THREE.Group();
    holder.rotation.y = a;
    clamp.position.set(0.6, 0.72, 0);
    clamp.rotation.z = 0.55;
    holder.add(clamp);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.06), M.glow);
    tip.position.set(0.47, 0.93, 0);
    holder.add(tip); glowParts.push(tip);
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

  root.userData = { core, coreLight, glowParts, crystalParts: [crystal, crystalBase] };
  return root;
}

/* ───────── Viewer ───────── */
function webglAvailable(){
  try{
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  }catch{ return false; }
}

export function createViewer(container, { reducedMotion = false } = {}){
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
  camera.position.set(4.6, 2.6, 5.4);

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
  controls.maxDistance = 10;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.target.set(0, 0.15, 0);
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
  let down = null, surge = 0;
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
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  const clock = new THREE.Clock();
  let running = false, raf = 0, intro = reducedMotion ? 1 : 0;
  const glowMat = model.userData.glowParts?.[0]?.material;
  const coreMat = model.userData.crystalParts?.[0]?.material;

  function frame(){
    raf = requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    // Power-up on open: scale in and let the glow climb.
    if(intro < 1){ intro = Math.min(1, intro + dt / 1.1); }
    const ease = 1 - Math.pow(1 - intro, 3);
    stage.scale.setScalar(0.82 + 0.18 * ease);

    surge = Math.max(0, surge - dt * 1.6);
    const breathe = reducedMotion ? 0 : Math.sin(t * 2.2) * 0.2;
    if(glowMat) glowMat.emissiveIntensity = (1.5 + breathe * 0.5 + surge * 1.2) * ease;
    if(coreMat) coreMat.emissiveIntensity = (2.4 + breathe + surge * 2.5) * ease;
    const light = model.userData.coreLight;
    if(light) light.intensity = (1.2 + breathe + surge * 3) * ease;
    if(!reducedMotion){
      model.position.y = Math.sin(t * 1.3) * 0.05;
      pad.children[0].material.opacity = 0.3 + Math.sin(t * 2.2) * 0.06 + surge * 0.2;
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
    replayIntro(){ if(!reducedMotion) intro = 0; },
    dispose(){
      wantRunning = false; stop(); ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      controls.dispose(); composer.dispose(); pmrem.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
