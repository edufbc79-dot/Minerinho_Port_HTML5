import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';

// ---------------------------------------------------------------------------
// Miner Ultra Adventures 2 — port HTML5 (fase 1 em diante)
// Cena, transforms, colisores e parâmetros vêm do ExportedProject (Unity).
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const sceneName = params.get('scene') || 'fase1';
const hud = document.getElementById('hud');
const ui = {
  hearts: document.getElementById('hearts'),
  shotBadge: document.getElementById('shotBadge'),
  shotIco: document.querySelector('#shotBadge .ico'),
  shotName: document.querySelector('#shotBadge .name'),
  toast: document.getElementById('toast'),
  pause: document.getElementById('pause'),
  menu: document.getElementById('menu'),
  win: document.getElementById('win'),
};
// ícones do HUD original (hudhat / hudpao / hudpizza / hudburger / hudfrango / hudpimenta)
const SHOT_ICO = { 1: 'hat1', 2: 'pimentinha1', 3: 'hotdog1', 4: 'pizza1', 5: 'burger1', 6: 'frango1' };
const SHOT_HUD = { 1: 'hudhat', 2: 'hudpimenta', 3: 'hudpao', 4: 'hudpizza', 5: 'hudburger', 6: 'hudfrango' };
let hudLayouts = {};
let paused = false;
let winOpen = false;
let menuOpen = params.get('menu') !== '0';
ui.menu?.classList.toggle('hidden', !menuOpen);
let sceneMusic = null; // { clip, vol } da música original (MUSf1) quando o menu está aberto
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87b8e8);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 9000);

const gltfLoader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();
const meshCache = new Map();
const texCache = new Map();
const matCache = new Map();
let materialsDef = {};
let unityBindPoses = {};
let portalRoutes = {};
let mirroredMeshes = new Set();
let animIndex = {};
const animCache = new Map();
const animLoads = new Map();
let sc = null;
let root = null;
let terrainData = null; // heightmap original (TerrainData -> assets/terrains)
let terrainMesh = null;
const terrainInverse = new THREE.Matrix4();
const terrainPoint = new THREE.Vector3();
let sceneSun = null;
const waterSunDir = new THREE.Vector3(0.35, 0.8, 0.45).normalize();
const shadowAnchor = new THREE.Vector3(), shadowFocus = new THREE.Vector3();
let shadowReady = false;
const waterMats = []; // materiais de água com shader animado
let waterTime = 0;
let waterY = 3; // posição Y da água (nó Water)
let skybox = null;
const objs = new Map(); // id (Unity fileID) -> THREE.Object3D
let byId = new Map();
const animators = [];
const skinnedList = [];
const skinnedPending = [];
const stats = { nodes: 0, meshes: 0, skinned: 0, skinnedBound: 0, missingMesh: [], animsAuto: 0, clipsLoaded: 0, warnings: [], achievements: [], kills: 0 };

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

const BUILTIN = {
  cube: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.5, 24, 16),
  cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 2, 24),
  capsule: () => new THREE.CapsuleGeometry(0.5, 1, 8, 16),
  plane: () => new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2),
  quad: () => new THREE.PlaneGeometry(1, 1),
};

// ------------------------------- recursos ---------------------------------
function loadTexture(name, def) {
  if (!texCache.has(name)) {
    const t = texLoader.load('./assets/textures/' + encodeURIComponent(name));
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipMapLinearFilter;
    t.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
    texCache.set(name, t);
  }
  const base = texCache.get(name);
  if (def && (def.scale[0] !== 1 || def.scale[1] !== 1 || def.offset[0] || def.offset[1])) {
    const t = base.clone();
    t.needsUpdate = true;
    t.repeat.set(def.scale[0], def.scale[1]);
    t.offset.set(def.offset[0], def.offset[1]);
    return t;
  }
  return base;
}

// Gradiente de iluminação em faixas para os materiais segmentados da Unity.
const toonGradient = new THREE.DataTexture(
  new Uint8Array([80,80,80,255, 140,140,140,255, 205,205,205,255, 255,255,255,255]),
  4, 1, THREE.RGBAFormat
);
toonGradient.minFilter = toonGradient.magFilter = THREE.NearestFilter;
toonGradient.needsUpdate = true;
// Materiais difusos com uma normal por face, mantendo os mapas UV originais.
function getMaterial(name) {
  if (matCache.has(name)) return matCache.get(name);
  const d = materialsDef[name];
  if (d && d.shaderGuid === WATER_SHADER_GUID) return makeWaterMaterial(name, d);
  const m = d?.shaderGuid === '4bd12bde8abde424c99eddb88f21b0ea'
    ? new THREE.MeshToonMaterial({ gradientMap: toonGradient })
    : new THREE.MeshLambertMaterial();
  if (d) {
    const c = d.colors._Color || [1, 1, 1, 1];
    m.color.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
    if (d.textures._MainTex) m.map = loadTexture(d.textures._MainTex.file, d.textures._MainTex);
    const mode = d.floats._Mode || 0;
    if (mode === 1) { m.alphaTest = d.floats._Cutoff ?? 0.5; }
    if (mode === 2 || mode === 3 || c[3] < 1) { m.transparent = true; m.opacity = c[3]; m.depthWrite = false; }
    if (d.colors._EmissionColor && (d.keywords || '').includes('_EMISSION')) {
      const e = d.colors._EmissionColor;
      m.emissive.setRGB(e[0], e[1], e[2]);
      if (d.textures._EmissionMap) m.emissiveMap = loadTexture(d.textures._EmissionMap.file);
    }
  }
  m.name = name;
  matCache.set(name, m);
  return m;
}

function loadGLB(name) {
  if (!meshCache.has(name)) {
    meshCache.set(name, new Promise((res, rej) => gltfLoader.load('./assets/meshes/' + name + '.glb', g => {
      const geoms = [];
      g.scene.traverse(o => {
        if (!o.isMesh) return;
        const geometry = o.geometry.clone();
        if (mirroredMeshes.has(name)) {
          // Os modelos convertidos diretamente da Unity precisam do espelhamento X.
          geometry.scale(-1, 1, 1);
          const index = geometry.getIndex();
          if (index) {
            for (let i = 0; i + 2 < index.count; i += 3) {
              const b = index.getX(i + 1);
              index.setX(i + 1, index.getX(i + 2));
              index.setX(i + 2, b);
            }
            index.needsUpdate = true;
          }
        }
        geoms.push(geometry);
      });
      res(geoms); // uma geometria por submesh (mesma ordem do Unity)
    }, undefined, rej)));
  }
  return meshCache.get(name);
}

// ------------------------- água / terreno / céu ----------------------------
// Shader da água original (shaderGuid 17cc9510... = shader de água do projeto Unity).
// Usa o Foam.png original como textura de espuma, cor _BaseColor, direção _MoveDirection.
const WATER_SHADER_GUID = '17cc95103ac09374db3cf600e2b6a184';
// Parâmetros originais do WaterDeformation (nó WaterDen): deformAmount/scale/speed
const waterDeform = { amount: 4, scale: 1.5, speed: 1.5 };
function setupWaterDeform() {
  const def = sc.nodes.find(n => n.comps.some(c => c.t === 'Script' && c.script === 'WaterDeformation'));
  if (def) {
    const f = def.comps.find(c => c.t === 'Script' && c.script === 'WaterDeformation').f || {};
    waterDeform.amount = f.deformAmount ?? 4;
    waterDeform.scale = f.scale ?? 1.5;
    waterDeform.speed = f.speed ?? 1.5;
  }
  for (const m of waterMats) {
    m.uniforms.uDeform.value = waterDeform.amount;
    m.uniforms.uWScale.value = waterDeform.scale;
    m.uniforms.uWSpeed.value = waterDeform.speed;
  }
}
// Ondas em unidades do cenário, com inclinação calculada também por pixel.
const waterWaves = `
  vec3 waveTerms(vec2 p, float t, float scale) {
    vec2 q = p * scale;
    float a = dot(q, vec2(0.075, 0.035)) + t * 0.75;
    float b = dot(q, vec2(-0.045, 0.105)) - t * 0.62;
    float c = dot(q, vec2(0.21, 0.13)) + t * 1.10;
    float h = 0.70 * sin(a) + 0.40 * sin(b) + 0.13 * sin(c);
    vec2 slope = (0.70 * cos(a) * vec2(0.075, 0.035)
                + 0.40 * cos(b) * vec2(-0.045, 0.105)
                + 0.13 * cos(c) * vec2(0.21, 0.13)) * scale;
    return vec3(h, slope);
  }`;
function makeWaterMaterial(name, d) {
  const c = d.colors._BaseColor || [0.22, 0.61, 0.99, 0.55];
  const mv = d.colors._MoveDirection || [-0.7, 0, 0.3, 0];
  const foamTex = loadTexture(d.textures._ShoreTex ? d.textures._ShoreTex.file : 'Foam.png');
  const uniforms = Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.lights), {
    uTime: { value: 0 }, uColor: { value: new THREE.Color(c[0], c[1], c[2]) },
    uFoam: { value: foamTex }, uMove: { value: new THREE.Vector2(mv[0], mv[2]) },
    uDeform: { value: waterDeform.amount }, uWScale: { value: waterDeform.scale },
    uWSpeed: { value: waterDeform.speed }, uSunDir: { value: waterSunDir }
  });
  const mat = new THREE.ShaderMaterial({
    name, uniforms, lights: true, transparent: false, depthWrite: true, side: THREE.DoubleSide,
    vertexShader: `
      #include <common>
      #include <shadowmap_pars_vertex>
      uniform float uTime, uDeform, uWScale, uWSpeed;
      varying vec3 vWorld;
      ${waterWaves}
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        float scale = clamp(uWScale / 1.5, 0.6, 2.0);
        float amp = clamp(uDeform / 4.0, 0.25, 1.5);
        vec3 w = waveTerms(worldPosition.xz, uTime * uWSpeed, scale) * amp;
        worldPosition.y += w.x;
        vWorld = worldPosition.xyz;
        vec3 transformedNormal = mat3(viewMatrix) * normalize(vec3(-w.y, 1.0, -w.z));
        #include <shadowmap_vertex>
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }`,
    fragmentShader: `
      #include <common>
      #include <packing>
      uniform bool receiveShadow;
      #include <shadowmap_pars_fragment>
      #include <shadowmask_pars_fragment>
      uniform float uTime, uDeform, uWScale, uWSpeed;
      uniform vec3 uColor, uSunDir;
      uniform vec2 uMove;
      uniform sampler2D uFoam;
      varying vec3 vWorld;
      ${waterWaves}
      void main() {
        float t = uTime * uWSpeed;
        float scale = clamp(uWScale / 1.5, 0.6, 2.0);
        float amp = clamp(uDeform / 4.0, 0.25, 1.5);
        vec3 w = waveTerms(vWorld.xz, t, scale) * amp;
        vec3 n = normalize(vec3(-w.y * 1.8, 1.0, -w.z * 1.8));
        vec3 viewDir = normalize(cameraPosition - vWorld);
        float distFade = 1.0 - smoothstep(90.0, 260.0, distance(cameraPosition, vWorld));
        vec2 uv = vWorld.xz * 0.013;
        float foamA = texture2D(uFoam, uv + uMove * t * 0.006).r;
        float foamB = texture2D(uFoam, mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.73 - uMove * t * 0.004).r;
        float foam = smoothstep(0.43, 0.72, foamA * 0.62 + foamB * 0.38);
        foam *= smoothstep(0.22, 0.70, w.x) * distFade;
        vec3 base = uColor.b > uColor.g ? mix(uColor, vec3(0.012, 0.48, 0.72), 0.45) : uColor;
        float waveTone = smoothstep(-0.8, 0.8, w.x);
        float band = smoothstep(0.28, 0.34, waveTone) * 0.45 + smoothstep(0.68, 0.74, waveTone) * 0.55;
        vec3 color = base * mix(0.88, 1.10, band);
        vec3 halfDir = normalize(uSunDir + viewDir);
        float glint = smoothstep(0.91, 0.97, max(dot(n, halfDir), 0.0)) * distFade;
        float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
        color = mix(color, vec3(0.45, 0.82, 0.95), fresnel * 0.12);
        color = mix(color, vec3(0.72, 0.95, 1.0), clamp(foam * 0.38 + glint * 0.16, 0.0, 0.65));
        color *= mix(0.58, 1.0, getShadowMask());
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  waterMats.push(mat);
  return mat;
}

function loadSkybox() {
  const name = sc?.render?.skybox || 'FS000_Day_01';
  const cubes = new Set(['FS000_Day_01', 'FS000_Day_03', 'FS000_Night_01']);
  const apply = tex => {
    tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    skybox = tex;
  };
  if (cubes.has(name)) {
    new THREE.CubeTextureLoader().setPath('./assets/sky/' + name + '/')
      .load(['px','nx','py','ny','pz','nz'].map(n => n + '.png'), apply);
  } else {
    new THREE.TextureLoader().load('./assets/sky/' + name + '.png', tex => {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      apply(tex);
    });
  }
}

// Altura do terreno original (heightmap uint16 513x513, escala 1000x600x1000).
// Convenção do port: X espelhado (x' = -x). O terreno cobre x em [-1000,0], z em [0,1000].
function terrainHeightAt(x, z) {
  if (!terrainData) return -Infinity;
  const { vals, res, hmax, size } = terrainData;
  terrainPoint.set(x, 0, z).applyMatrix4(terrainInverse);
  const fx = (-terrainPoint.x) / size[0] * (res - 1);
  const fz = terrainPoint.z / size[2] * (res - 1);
  if (fx < 0 || fz < 0 || fx > res - 1 || fz > res - 1) return -Infinity;
  const ix = Math.min(res - 2, Math.floor(fx)), iz = Math.min(res - 2, Math.floor(fz));
  const tx = fx - ix, tz = fz - iz;
  const i00 = iz * res + ix;
  const v = vals[i00] * (1 - tx) * (1 - tz) + vals[i00 + 1] * tx * (1 - tz) +
    vals[i00 + res] * (1 - tx) * tz + vals[i00 + res + 1] * tx * tz;
  terrainPoint.y = v / hmax * size[1];
  return terrainPoint.applyMatrix4(terrainMesh.matrixWorld).y;
}

// Linecast contra o terreno (usado pela câmera): avança na reta e acha onde entra no relevo.
function terrainLinecast(o, d, len) {
  if (!terrainData) return null;
  const steps = 28;
  let prev = 0;
  for (let i = 1; i <= steps; i++) {
    const t = len * i / steps;
    const y = o.y + d.y * t;
    if (y < terrainHeightAt(o.x + d.x * t, o.z + d.z * t)) {
      let lo = prev, hi = t;
      for (let k = 0; k < 7; k++) {
        const mid = (lo + hi) / 2;
        if (o.y + d.y * mid < terrainHeightAt(o.x + d.x * mid, o.z + d.z * mid)) hi = mid; else lo = mid;
      }
      return hi;
    }
    prev = t;
  }
  return null;
}

const TERRAIN_PAINT = {"Terrain1MAT":[0.164457,0.442003,0.017553],"terrain9MAT":[0.563383,0.141666,0.013215],"T11MAT4c":[0.069792,0.054326,0.114585],"terreinF3MAT":[0.085315,0.48108,0.790364],"f5terrainMAT":[0.25362,0.10946,0.017506]};
async function loadTerrain() {
  const def = sc.nodes.find(n => n.comps.some(c => c.t === 'Terrain'));
  if (!def) return;
  let meta, buf;
  try {
    meta = await (await fetch(`./assets/terrains/${sceneName}.json`)).json();
    buf = await (await fetch(`./assets/terrains/${sceneName}.bin`)).arrayBuffer();
  } catch (e) { stats.warnings.push('terrain data ausente'); return; }
  const vals = new Uint16Array(buf);
  const res = meta.res || 513;
  if (vals.length < res * res) { stats.warnings.push('heightmap inválido'); return; }
  terrainData = { vals, res, hmax: meta.heightRawMax || 32767, size: meta.size || [1000, 600, 1000] };

  const displayRes = res;
  const stepX = terrainData.size[0] / (displayRes - 1), stepZ = terrainData.size[2] / (displayRes - 1);
  const tile = meta.texTile || 4;
  const n = displayRes * displayRes;
  const pos = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  for (let iz = 0; iz < displayRes; iz++) {
    for (let ix = 0; ix < displayRes; ix++) {
      const i = iz * displayRes + ix;
      pos[i * 3] = -ix * stepX;
      pos[i * 3 + 1] = vals[Math.round(iz * (res - 1) / (displayRes - 1)) * res + Math.round(ix * (res - 1) / (displayRes - 1))] / terrainData.hmax * terrainData.size[1];
      pos[i * 3 + 2] = iz * stepZ;
      uv[i * 2] = ix / (displayRes - 1) * tile;
      uv[i * 2 + 1] = iz / (displayRes - 1) * tile;
    }
  }
  const idx = new Uint32Array((displayRes - 1) * (displayRes - 1) * 6);
  let p = 0;
  for (let iz = 0; iz < displayRes - 1; iz++) {
    for (let ix = 0; ix < displayRes - 1; ix++) {
      const a = iz * displayRes + ix, b = a + 1, c = a + displayRes, d = c + 1;
      idx[p++] = a; idx[p++] = b; idx[p++] = c;
      idx[p++] = b; idx[p++] = d; idx[p++] = c;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  g.computeBoundingSphere();

  const mat = getMaterial(meta.material || 'Terrain1MAT').clone();
  const paint = TERRAIN_PAINT[meta.material];
  if (paint && mat.map) {
    mat.color.multiplyScalar(0.75);
    mat.onBeforeCompile = shader => {
      shader.uniforms.terrainPaint = { value: new THREE.Color().setRGB(...paint) };
      shader.fragmentShader = 'uniform vec3 terrainPaint;\n' + shader.fragmentShader.replace(
        '#include <map_fragment>',
        '#include <map_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, terrainPaint * diffuse, 0.38);'
      );
    };
  }
  terrainMesh = new THREE.Mesh(g, mat);
  terrainMesh.name = 'TerrainF1';
  terrainMesh.userData = { tag: def.tag || 'Untagged', terrain: true };
  const tObj = objs.get(def.id);
  (tObj || root).add(terrainMesh);
  terrainMesh.updateWorldMatrix(true, false);
  terrainInverse.copy(terrainMesh.matrixWorld).invert();
  stats.terrain = true;
}

// ------------------------------ animações ---------------------------------
function fetchAnim(name) {
  if (animCache.has(name)) return Promise.resolve(animCache.get(name));
  if (animLoads.has(name)) return animLoads.get(name);
  const entry = animIndex[name];
  const file = entry ? entry.file : name;
  const pending = fetch('./assets/anims/' + encodeURIComponent(file) + '.json')
    .then(r => { if (!r.ok) throw new Error('Animação ausente: ' + name); return r.json(); })
    .then(c => {
      animCache.set(name, c);
      if (entry) animCache.set(entry.file, c);
      stats.clipsLoaded = animCache.size;
      return c;
    }).finally(() => animLoads.delete(name));
  animLoads.set(name, pending);
  return pending;
}

function sampleKeys(keys, t, dim) {
  const n = keys.length;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid][0] <= t) lo = mid; else hi = mid;
  }
  const a = keys[lo], b = keys[hi];
  const span = b[0] - a[0];
  const u = span > 0 ? (t - a[0]) / span : 0;
  const va = a[1], vb = b[1];
  if (dim === 4) {
    return new THREE.Quaternion().fromArray(va).normalize()
      .slerp(new THREE.Quaternion().fromArray(vb).normalize(), u).toArray();
  }
  const out = new Array(dim);
  for (let i = 0; i < dim; i++) out[i] = va[i] + (vb[i] - va[i]) * u;
  return out;
}

// Toca um AnimationClip original (curvas por caminho relativo ao nó com Animation)
class Animator {
  constructor(host) {
    this.host = host;
    this.name = '';
    this.clip = null;
    this.time = 0;
    this.speed = 1;
    this.forceLoop = true;
    this.posed = new Set();
    this.rest = new Map();
    this.pathCache = new Map();
    this.reqId = 0;
    this.loading = false;
    this.failedName = '';
    this.blendFrom = new Map();
    this.blendElapsed = 0;
  }
  resolve(path) {
    if (this.pathCache.has(path)) return this.pathCache.get(path);
    let cur = this.host, ok = true;
    for (const seg of path.split('/')) {
      let nx = null;
      for (const c of cur.children) { if (c.name === seg) { nx = c; break; } }
      if (!nx) { ok = false; break; }
      cur = nx;
    }
    const r = ok ? cur : null;
    this.pathCache.set(path, r);
    return r;
  }
  restOf(o) {
    let r = this.rest.get(o);
    if (!r) { r = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }; this.rest.set(o, r); }
    return r;
  }
  play(name, opts = {}) {
    if (this.name === name && (this.clip || this.loading || this.failedName === name)) return false;
    this.blendFrom = new Map();
    for (const o of this.posed) {
      this.blendFrom.set(o, { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });
    }
    this.blendElapsed = 0;
    this.name = name;
    this.time = opts.time || 0;
    this.speed = opts.speed ?? 1;
    const id = ++this.reqId;
    this.clip = null;
    this.loading = false;
    if (animCache.has(name)) { this.clip = animCache.get(name); return true; }
    this.loading = true;
    fetchAnim(name).then(c => {
      if (this.reqId === id) { this.clip = c; this.loading = false; this.blendElapsed = 0; }
    }).catch(() => {
      if (this.reqId === id) { this.loading = false; this.failedName = name; }
    });
    return false;
  }
  update(dt) {
    if (!this.clip) return;
    const c = this.clip;
    const dur = c.length || 1;
    this.time += dt * this.speed;
    if (c.loop || this.forceLoop) this.time = ((this.time % dur) + dur) % dur;
    else if (this.time > dur) this.time = dur;
    // volta ossos tocados ao repouso e aplica as curvas do clip atual
    for (const o of this.posed) {
      const r = this.restOf(o);
      o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s);
    }
    const tracks = c.tracks;
    for (const path in tracks) {
      const o = this.resolve(path);
      if (!o) continue;
      this.restOf(o);
      this.posed.add(o);
      const tr = tracks[path];
      if (tr.p) { const v = sampleKeys(tr.p, this.time, 3); o.position.set(v[0], v[1], v[2]); }
      if (tr.r) { const v = sampleKeys(tr.r, this.time, 4); o.quaternion.set(v[0], v[1], v[2], v[3]).normalize(); }
      if (tr.s) { const v = sampleKeys(tr.s, this.time, 3); o.scale.set(v[0], v[1], v[2]); }
    }
    if (this.blendFrom.size) {
      this.blendElapsed += dt;
      const weight = Math.min(1, this.blendElapsed / 0.12);
      for (const [o, from] of this.blendFrom) {
        o.position.lerp(from.p, 1 - weight);
        o.quaternion.slerp(from.q, 1 - weight);
        o.scale.lerp(from.s, 1 - weight);
      }
      if (weight >= 1) this.blendFrom.clear();
    }
  }
}

// ------------------------------ construção --------------------------------
function buildNode(def) {
  const o = new THREE.Object3D();
  o.name = def.name;
  o.position.fromArray(def.pos || [0, 0, 0]);
  o.quaternion.fromArray(def.rot || [0, 0, 0, 1]);
  o.scale.fromArray(def.scale || [1, 1, 1]);
  o.visible = def.active !== false;
  o.userData = { id: def.id, tag: def.tag, layer: def.layer, comps: def.comps };
  objs.set(def.id, o);
  return o;
}

function attachStatic(def, o) {
  const mf = def.comps.find(c => c.t === 'MeshFilter');
  const mr = def.comps.find(c => c.t === 'MeshRenderer');
  if (!(mf && mr && mf.mesh && mr.enabled !== false)) return;
  const mats = mr.mats && mr.mats.length ? mr.mats : [null];
  const isColliderNode = def.comps.some(c => c.t === 'MeshCollider' || c.t === 'BoxCollider');
  if (mf.mesh.startsWith('builtin:')) {
    const g = (BUILTIN[mf.mesh.slice(8)] || BUILTIN.cube)();
    const mesh = new THREE.Mesh(g, getMaterial(mats[0]));
    mesh.userData = { tag: def.tag, isCollider: isColliderNode, layer: def.layer };
    o.add(mesh);
    stats.meshes++;
    return;
  }
  meshCache.has(mf.mesh); // garante cache
  return gltfLoaderDone(mf.mesh).then(geoms => {
    geoms.forEach((g, i) => {
      const mesh = new THREE.Mesh(g, getMaterial(mats[Math.min(i, mats.length - 1)]));
      mesh.userData = { tag: def.tag, isCollider: isColliderNode, layer: def.layer };
      o.add(mesh);
    });
    stats.meshes++;
  }).catch(() => stats.missingMesh.push(mf.mesh));
}

function gltfLoaderDone(name) { return loadGLB(name); }

async function attachSkinned() {
  await Promise.all(skinnedList.map(async ({ def, o, sk }) => {
    if (sk.enabled === false || !sk.mesh) return;
    let geoms;
    try { geoms = await loadGLB(sk.mesh); } catch (e) { stats.missingMesh.push(sk.mesh); return; }
    const mats = sk.mats && sk.mats.length ? sk.mats : [null];
    const boneObjs = (sk.bones || []).map(id => objs.get(id) || o);
    if (!boneObjs.length) { stats.warnings.push('sem ossos: ' + def.name); return; }
    const bindPoses = unityBindPoses[sk.mesh];
    const inverseMeshWorld = new THREE.Matrix4().copy(o.matrixWorld).invert();
    const inverses = boneObjs.map((b, i) => bindPoses && bindPoses[i]
      ? new THREE.Matrix4().fromArray(bindPoses[i]).multiply(inverseMeshWorld)
      : new THREE.Matrix4().copy(b.matrixWorld).invert());
    geoms.forEach((g, i) => {
      const mat = getMaterial(mats[Math.min(i, mats.length - 1)]);
      if (!g.attributes.skinIndex || !g.attributes.skinWeight) {
        // sem dados de skin: mantém como mesh estático para não sumir
        const mesh = new THREE.Mesh(g, mat);
        o.add(mesh);
        stats.meshes++;
        return;
      }
      const mesh = new THREE.SkinnedMesh(g, mat);
      mesh.frustumCulled = false;
      mesh.name = def.name + '_skinned';
      mesh.userData = { tag: def.tag };
      const skel = new THREE.Skeleton(boneObjs, inverses);
      // bind com a matriz mundial do nó (mesh local = identidade) antes de entrar na cena
      mesh.bind(skel, o.matrixWorld);
      o.add(mesh);
      skinnedPending.push({ mesh, skel });
      stats.skinnedBound++;
    });
  }));
}

function registerAnimators() {
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Animation');
    if (!comp) continue;
    const host = objs.get(def.id);
    const a = new Animator(host);
    animators.push(a);
    // o personagem do jogador é controlado pelo PlayerMovement portado
    let p = def;
    let underPlayer = false;
    while (p && p.parent) { p = byId.get(p.parent); if (p && p.tag === 'Player') { underPlayer = true; break; } }
    if (underPlayer) { a.playerChar = true; continue; }
    const list = comp.clips || [];
    const auto = comp.defaultClip || list.find(c => !c.startsWith('Default Take')) || list[0];
    if (comp.play !== false && auto) {
      a.forceLoop = true;
      a.play(auto);
      stats.animsAuto++;
    }
  }
}

// -------------------------------- áudio -----------------------------------
let audioCtxReady = false;
const listener = new THREE.AudioListener();
camera.add(listener);
const audioLoader = new THREE.AudioLoader();
// Baixa a música do menu assim que o módulo inicia, em paralelo ao carregamento da cena.
let menuMusicBuffer = null;
let menuMusicLoadError = null;
const menuMusicPromise = new Promise((resolve, reject) => {
  audioLoader.load('./assets/audio/MUSMenu1.ogg', buffer => {
    menuMusicBuffer = buffer;
    resolve(buffer);
  }, undefined, error => {
    menuMusicLoadError = error;
    reject(error);
  });
});
menuMusicPromise.catch(() => {});
const sfxBuffers = new Map();
const sfxRequests = new Map();
let musicAudio = null;
let pendingMusic = false;
let requestedMusic = null;

function ensureAudio() {
  audioCtxReady = true;
  const ctx = listener.context;
  const resume = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve();
  resume.then(() => {
    if (musicAudio && pendingMusic && !musicAudio.isPlaying && ctx.state === 'running') {
      pendingMusic = false;
      try { musicAudio.play(); } catch (e) { pendingMusic = true; }
    }
  }).catch(() => { pendingMusic = true; });
}
function loadSfx(file) {
  if (!sfxRequests.has(file)) {
    sfxRequests.set(file, new Promise((res, rej) => audioLoader.load('./assets/audio/' + encodeURIComponent(file), b => { sfxBuffers.set(file, b); res(b); }, undefined, rej)));
  }
  return sfxRequests.get(file);
}
function playSfx(file, volume = 0.7, rate = 1) {
  ensureAudio();
  loadSfx(file).then(buf => {
    const a = new THREE.Audio(listener);
    a.setBuffer(buf); a.setVolume(volume); a.setPlaybackRate(rate);
    a.onEnded = () => listener.remove(a);
    a.play();
  }).catch(e => { if (!stats.warnings.includes('sfx ' + file)) stats.warnings.push('sfx ' + file); });
}
function startMusic(file, volume = 0.1) {
  requestedMusic = { file, volume };
  pendingMusic = true;

  const begin = buffer => {
    // Ignore stale async completions if another track was requested meanwhile.
    if (!requestedMusic || requestedMusic.file !== file) return;
    if (musicAudio && musicAudio.isPlaying) {
      try { musicAudio.stop(); } catch (_) {}
    }
    musicAudio = new THREE.Audio(listener);
    musicAudio.setBuffer(buffer);
    musicAudio.setLoop(true);
    musicAudio.setVolume(volume);
    // Browser autoplay policy: start immediately after the first user gesture.
    if (audioCtxReady || listener.context.state === 'running') {
      ensureAudio();
      if (listener.context.state === 'running') {
        pendingMusic = false;
        try { musicAudio.play(); } catch (_) { pendingMusic = true; }
      }
    } else {
      pendingMusic = true;
    }
  };

  if (file === 'MUSMenu1.ogg') {
    if (menuMusicBuffer) begin(menuMusicBuffer);
    else menuMusicPromise.then(begin).catch(err => {
      console.error('Não foi possível pré-carregar MUSMenu1.ogg:', err);
    });
  } else {
    audioLoader.load('./assets/audio/' + encodeURIComponent(file), begin, undefined, err => {
      console.error('Não foi possível carregar a música:', file, err);
      pendingMusic = true;
    });
  }
}

// ------------------------------ jogador -----------------------------------
// Parâmetros originais do PlayerMovement.cs (scene fase1)
const ORIG = Object.freeze({
  moveSpeed: 10, slideSpeed: 100, airMultiplier: 0.3, movementMultiplier: 3, walkSpeed: 8.2,
  acceleration: 10, jumpForce: 15, groundDrag: 1.2, airDrag: 0.07, slopeForceRayLength: 1.5,
  gravity: 9.81, maxHealth: 5,
});

const P = {
  ready: false, obj: null, char: null, anim: null, start: new THREE.Vector3(), baseYaw: 0,
  vel: new THREE.Vector3(), grounded: false, onSlide: false, canDoubleJump: true, prevJump: false,
  moveSpeed: ORIG.moveSpeed, health: ORIG.maxHealth, canDamage: true, damageTimer: 0,
  mass: 2, radius: 0.3, halfHeight: 1.0, charYaw: 0,
  camNode: null, anchor: null, camYaw: 0, pitch: 0.20, orbit: { lookSensitivity: 5, minXLook: -60, maxXLook: 50 },
  hazards: [], rayTargets: [], water: null, dead: false, platform: null, msg: '', msgUntil: 0,
};

// Deslize automático e gotas de água atrás do jogador.
const slideDir = new THREE.Vector3(), slideNormal = new THREE.Vector3(0, 1, 0);
const slideVelocity = new THREE.Vector3(), slideSteer = new THREE.Vector3();
const slideSpray = new THREE.InstancedMesh(
  new THREE.IcosahedronGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0xb9f4ff, transparent: true, opacity: 0.76, depthWrite: false }), 96
);
slideSpray.frustumCulled = false;
slideSpray.count = 0;
scene.add(slideSpray);
const sprayParticles = Array.from({ length: 96 }, () => ({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, maxLife: 1 }));
const sprayTransform = new THREE.Object3D();
let sprayIndex = 0, sprayBudget = 0;

function getSlideDirection(hit, velocity, forward, out) {
  if (hit?.face) {
    slideNormal.copy(hit.face.normal).applyMatrix3(shadowNormalMatrix.getNormalMatrix(hit.object.matrixWorld)).normalize();
    if (slideNormal.y < 0) slideNormal.negate();
    out.set(slideNormal.x * slideNormal.y, 0, slideNormal.z * slideNormal.y);
    if (out.lengthSq() > 0.0025) return out.normalize();
    const mesh = hit.object;
    if (mesh.geometry) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox;
      if (box) {
        const size = box.getSize(new THREE.Vector3());
        const axes = [new THREE.Vector3(size.x, 0, 0), new THREE.Vector3(0, size.y, 0), new THREE.Vector3(0, 0, size.z)];
        let best = 0;
        for (const axis of axes) {
          axis.applyMatrix3(new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld));
          axis.y = 0;
          if (axis.lengthSq() > best) { best = axis.lengthSq(); out.copy(axis); }
        }
        if (best > 1e-6) {
          out.normalize();
          const reference = velocity.x * out.x + velocity.z * out.z;
          if (Math.abs(reference) > 0.5 ? reference < 0 : forward.dot(out) < 0) out.negate();
          return out;
        }
      }
    }
  }
  out.set(velocity.x, 0, velocity.z);
  if (out.lengthSq() < 0.25) out.copy(forward);
  return out.normalize();
}

function updateSlideSpray(dt) {
  if (P.onSlide && P.grounded) {
    sprayBudget += dt * 75;
    while (sprayBudget >= 1) {
      sprayBudget--;
      const p = sprayParticles[sprayIndex++ % sprayParticles.length];
      const side = (Math.random() - 0.5) * 1.1;
      p.pos.copy(P.obj.position);
      p.pos.y -= P.halfHeight - 0.12;
      p.pos.x += -slideDir.x * 0.35 + slideDir.z * side;
      p.pos.z += -slideDir.z * 0.35 - slideDir.x * side;
      const back = 2 + Math.random() * 4;
      p.vel.set(-slideDir.x * back + slideDir.z * side * 3, 1.5 + Math.random() * 2.2,
        -slideDir.z * back - slideDir.x * side * 3);
      p.life = p.maxLife = 0.28 + Math.random() * 0.35;
    }
  } else sprayBudget = 0;
  let count = 0;
  for (const p of sprayParticles) {
    if (p.life <= 0) continue;
    p.life -= dt;
    if (p.life <= 0) continue;
    p.pos.addScaledVector(p.vel, dt);
    p.vel.y -= 8 * dt;
    const radius = 0.085 * Math.sqrt(p.life / p.maxLife);
    sprayTransform.position.copy(p.pos);
    sprayTransform.scale.set(radius, radius * 0.8, radius * 1.5);
    sprayTransform.updateMatrix();
    slideSpray.setMatrixAt(count++, sprayTransform.matrix);
  }
  slideSpray.count = count;
  slideSpray.instanceMatrix.needsUpdate = true;
}

const playerShadow = new THREE.Mesh(
  new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({
    color: 0x19200d, transparent: true, opacity: 0.26, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    side: THREE.DoubleSide
  })
);
playerShadow.visible = false;
playerShadow.renderOrder = 1;
scene.add(playerShadow);
const shadowNormal = new THREE.Vector3(0, 1, 0);
const shadowUp = new THREE.Vector3(0, 1, 0);
const shadowNormalMatrix = new THREE.Matrix3();

const raycaster = new THREE.Raycaster();
const keys = new Set();
let drag = false;
// CameraGo.cs: direção local da câmera (posição inicial normalizada) e alcance 1.5..10
const CAM_DIR = new THREE.Vector3(-0.00225, 0.072, -0.997).normalize();
const CAM_MIN = 1.5, CAM_MAX = 10;
const _camOrigin = new THREE.Vector3(), _camEnd = new THREE.Vector3(), _camRay = new THREE.Vector3();

function setupPlayer() {
  const def = sc.nodes.find(n => n.tag === 'Player');
  if (!def) return;
  const o = objs.get(def.id);
  const cc = def.comps.find(c => c.t === 'CapsuleCollider');
  const rb = def.comps.find(c => c.t === 'Rigidbody');
  const orbit = def.comps.filter(c => c.t === 'Script').find(c => c.script === 'CameraOrbit');
  P.obj = o;
  P.def = def;
  P.start.copy(o.position);
  P.mass = rb ? rb.mass : 2;
  P.radius = cc ? cc.radius : 0.3;
  P.halfHeight = cc ? (cc.height || 2) / 2 : 1;
  P.health = ORIG.maxHealth;
  if (orbit && orbit.f) P.orbit = { lookSensitivity: orbit.f.lookSensitivity ?? 5, minXLook: orbit.f.minXLook ?? -60, maxXLook: orbit.f.maxXLook ?? 50 };

  // personagem (MinerChar32) e animação
  const charDef = sc.nodes.find(n => n.parent === def.id && n.comps.some(c => c.t === 'Animation'));
  if (charDef) {
    P.char = objs.get(charDef.id);
    const a = animators.find(x => x.host === P.char);
    if (a) {
      P.anim = a; P.anim.forceLoop = true; P.anim.play('parado');
      for (const clip of ['frente','tras','lateral','jump','jumpdouble1','jumpdesce','slide1','dano'])
        fetchAnim(clip).catch(() => {});
    }
  }
  // rotação base do Player (Unity: euler Y -90)
  P.baseYaw = new THREE.Euler().setFromQuaternion(o.quaternion, 'YXZ').y;
  // câmera: usa o nó original PlayerCamera (filho de CameraAnchor)
  const camDef = sc.nodes.find(n => n.comps.some(c => c.t === 'Camera'));
  if (camDef) {
    P.camNode = objs.get(camDef.id);
    const camComp = camDef.comps.find(c => c.t === 'Camera');
    camera.fov = camComp.fov || 60; camera.near = camComp.near || 0.01; camera.far = Math.min(camComp.far || 9000, 9000);
    camera.updateProjectionMatrix();
    P.camNode.add(camera);
    camera.position.set(0, 0, 0);
    // Unity: câmera olha para +Z local; three.js: olha para -Z -> vira 180° em Y
    camera.quaternion.setFromEuler(new THREE.Euler(0, Math.PI, 0));
    P.anchor = P.camNode.parent || P.camNode;
    if (P.camNode.position.lengthSq() > 1e-6) CAM_DIR.copy(P.camNode.position).normalize();
  }
  // alvos de raycast (chão/paredes): meshes de nós com MeshCollider/BoxCollider
  root.traverse(m => { if (m.isMesh && !m.isSkinnedMesh && m.userData && m.userData.isCollider) P.rayTargets.push(m); });
  // perigos (tag Damage)
  for (const n of sc.nodes) {
    if (n.tag !== 'Damage') continue;
    const col = n.comps.find(c => c.t === 'CapsuleCollider' || c.t === 'SphereCollider' || c.t === 'BoxCollider');
    if (!col) continue;
    P.hazards.push({ obj: objs.get(n.id), col });
  }
  const wdef = sc.nodes.find(n => n.tag === 'Water');
  if (wdef) P.water = objs.get(wdef.id);
  P.ready = true;
  updateHud();
}

// HUD original da cena (Coracao, Crosshair, hudhat...hudpimenta): desenhado em HTML/SVG
function updateHud(extra = '') {
  const h = P.ready ? P.health : ORIG.maxHealth;
  const tipo = SHOT_TYPES[shotState.tipotiro]?.name || '-';
  const layout = hudLayouts[sceneName] || {};
  // RectTransforms da CanvasPlayer original, em unidades da referência 1920 x 1024.
  const place = (el, pos) => {
    if (!el || !pos) return;
    el.style.left = ((960 + pos[0] - 100) / 1920 * 100) + 'vw';
    el.style.top = ((512 - pos[1] - 100) / 1920 * 100) + 'vw';
  };
  if (ui.hearts) {
    if (!ui.hearts.firstElementChild) {
      ui.hearts.innerHTML = '<img alt="" src="./assets/ui/coracao1.png"><span class="health-number" aria-hidden="true"></span>';
    }
    ui.hearts.querySelector('.health-number').textContent = h;
    ui.hearts.setAttribute('aria-label', 'Vida: ' + h);
    place(ui.hearts, layout.Coracao || [-866.32, 432.73]);
    const number = ui.hearts.querySelector('.health-number');
    const [x,y] = layout.Energia || [-809.9, 458.3];
    number.style.left = ((960 + x - 80) / 1920 * 100) + 'vw';
    number.style.top = ((512 - y - 15) / 1920 * 100) + 'vw';
  }
  const icon = SHOT_ICO[shotState.tipotiro] || 'hat1';
  if (ui.shotIco && ui.shotIco.dataset.icon !== icon) {
    ui.shotIco.innerHTML = '<img alt="" src="./assets/ui/' + icon + '.png">';
    ui.shotIco.dataset.icon = icon;
  }
  place(ui.shotBadge, layout[SHOT_HUD[shotState.tipotiro]] || [861.8, 430]);
  if (ui.shotName) ui.shotName.textContent = tipo;
  ui.shotBadge?.setAttribute('aria-label', 'Arma: ' + tipo);
}

// ------------------------------- pausa / menu ------------------------------
function setPaused(v) {
  paused = !!v;
  if (ui.pause) ui.pause.classList.toggle('hidden', !paused);
  if (paused && document.pointerLockElement === renderer.domElement) document.exitPointerLock();
  if (!paused) clock.getDelta();
}
function setMenuOpen(v) {
  menuOpen = !!v;
  if (ui.menu) ui.menu.classList.toggle('hidden', !menuOpen);
}
function initUi() {
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
  on('btnResume', () => setPaused(false));
  on('btnRestart', () => location.reload());
  on('btnMenu', () => { location.href = './index.html?menu=1'; });
  on('btnAgain', () => { location.href = location.pathname + '?scene=' + encodeURIComponent(sceneName) + '&frame=1'; });
  on('btnWinMenu', () => { location.href = './index.html?menu=1'; });
  const startP1 = () => {
    setMenuOpen(false);
    document.getElementById('controlsPanel')?.classList.add('hidden');
    document.getElementById('instructionsPanel')?.classList.add('hidden');
    audioCtxReady = true; ensureAudio();
    // Encerra a música do menu e inicia a música da fase original.
    if (musicAudio && musicAudio.isPlaying) { try { musicAudio.stop(); } catch (_) {} }
    if (sceneMusic) {
      const sm = sceneMusic; sceneMusic = null;
      startMusic(sm.clip, sm.vol);
    }
  };
  on('btnPlay', () => {
    try { localStorage.setItem('minerinhoSave', 'fase1'); } catch (_) {}
    location.href = './map.html?map=1';
  });
  // O port atual contém a fase 1; LOAD P1 retoma a fase disponível neste build.
  on('btnLoad', () => {
    let saved = 'fase1';
    try { saved = localStorage.getItem('minerinhoSave') || saved; } catch (_) {}
    if (/^fase([1-9]|1[0-3])$/.test(saved))
      location.href = './index.html?scene=' + saved + '&menu=0&frame=1';
  });
  on('btnControls', () => document.getElementById('controlsPanel')?.classList.remove('hidden'));
  on('btnInstructions', () => document.getElementById('instructionsPanel')?.classList.remove('hidden'));
  on('btnCloseArt', () => document.getElementById('controlsPanel')?.classList.add('hidden'));
  on('btnCloseInstructions', () => document.getElementById('instructionsPanel')?.classList.add('hidden'));
  if (menuOpen) setMenuOpen(true);
}
initUi();

// O menu fica por cima do canvas; por isso desbloqueamos o áudio no documento
// inteiro, antes do clique chegar ao botão NEW GAME/CONTROLS etc.
document.addEventListener('pointerdown', ensureAudio, { capture: true });
document.addEventListener('keydown', ensureAudio, { capture: true });

function angleLerp(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

const hazardPoint = new THREE.Vector3(), hazardScale = new THREE.Vector3(), hazardCenter = new THREE.Vector3();
function touchesHazard(h, position, radius) {
  const c = h.col;
  h.obj.getWorldScale(hazardScale);
  hazardCenter.fromArray(c.center || [0,0,0]);
  hazardPoint.copy(position);
  h.obj.worldToLocal(hazardPoint);
  hazardPoint.sub(hazardCenter);
  const sx = Math.max(1e-6, Math.abs(hazardScale.x));
  const sy = Math.max(1e-6, Math.abs(hazardScale.y));
  const sz = Math.max(1e-6, Math.abs(hazardScale.z));
  if (c.t === 'BoxCollider') {
    const size = c.size || [1,1,1];
    return Math.abs(hazardPoint.x) <= size[0]/2 + radius/sx &&
      Math.abs(hazardPoint.y) <= size[1]/2 + radius/sy &&
      Math.abs(hazardPoint.z) <= size[2]/2 + radius/sz;
  }
  const x = hazardPoint.x*sx, y = hazardPoint.y*sy, z = hazardPoint.z*sz;
  const r = (c.radius ?? 0.5) * Math.max(sx,sy,sz) + radius;
  if (c.t === 'CapsuleCollider') {
    const axis = c.dir ?? 1, scale = [sx,sy,sz][axis];
    const half = Math.max(0, (c.height ?? 2)*scale/2 - r + radius);
    const v = [x,y,z], along = THREE.MathUtils.clamp(v[axis],-half,half);
    v[axis] -= along;
    return v[0]*v[0]+v[1]*v[1]+v[2]*v[2] <= r*r;
  }
  return x*x+y*y+z*z <= r*r;
}
function hurtPlayer() {
  if (!P.canDamage || P.dead) return;
  P.health--;
  P.canDamage = false;
  P.damageTimer = 1.0;
  playSfx('Damage.ogg', 0.8);
  updateHud();
  if (P.health <= 0) respawnPlayer();
}

function respawnPlayer() {
  P.dead = true;
  P.obj.position.copy(P.start);
  P.vel.set(0, 0, 0);
  P.health = ORIG.maxHealth;
  P.canDamage = true;
  P.grounded = false;
  P.canDoubleJump = true;
  updateHud();
  setTimeout(() => { P.dead = false; }, 200);
}

function updateCameraRig() {
  if (!P.ready) return;
  // CameraOrbit.cs roda no Player: yaw gira o Player; pitch vai no CameraAnchor.
  if (P.obj) P.obj.quaternion.setFromEuler(new THREE.Euler(0, P.baseYaw + P.camYaw, 0));
  if (P.anchor) P.anchor.quaternion.setFromEuler(new THREE.Euler(P.pitch, 0, 0));
  root.updateMatrixWorld(true);
  // CameraGo.cs: Linecast do anchor até 10 unidades; aproxima se houver obstáculo (1.5..10)
  if (P.anchor && P.camNode) {
    _camOrigin.setFromMatrixPosition(P.anchor.matrixWorld);
    _camEnd.copy(CAM_DIR).multiplyScalar(CAM_MAX).applyMatrix4(P.anchor.matrixWorld);
    _camRay.copy(_camEnd).sub(_camOrigin);
    const len = _camRay.length() || 1;
    _camRay.divideScalar(len);
    let dist = CAM_MAX;
    if (P.rayTargets.length) {
      raycaster.set(_camOrigin, _camRay);
      raycaster.near = 0; raycaster.far = len;
      const hits = raycaster.intersectObjects(P.rayTargets, false);
      if (hits.length) dist = Math.min(dist, hits[0].distance);
    }
    const th = terrainLinecast(_camOrigin, _camRay, len);
    if (th !== null) dist = Math.min(dist, th);
    dist = THREE.MathUtils.clamp(dist - 0.15, CAM_MIN, CAM_MAX);
    P.camNode.position.copy(CAM_DIR).multiplyScalar(dist);
  }
}

function updatePlayer(dt) {
  if (!P.ready || !P.obj) return;
  const o = P.obj;
  const ax = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  const az = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);

  // direção relativa à câmera
  camera.getWorldDirection(_v1); _v1.y = 0;
  if (_v1.lengthSq() < 1e-6) _v1.set(0, 0, 1);
  _v1.normalize();
  const right = _v2.crossVectors(_v1, UP).normalize();
  const moveDir = new THREE.Vector3().addScaledVector(_v1, az).addScaledVector(right, ax);
  const moving = moveDir.lengthSq() > 1e-4;
  if (moving) moveDir.normalize();

  // pulo (GetButtonDown("Jump"))
  const jumpDown = keys.has('Space');
  if (jumpDown && !P.prevJump) {
    if (P.grounded) {
      P.vel.y = ORIG.jumpForce / P.mass;
      P.grounded = false;
      P.canDoubleJump = true;
      playSfx('Jump6.ogg', 0.6);
    } else if (P.canDoubleJump) {
      P.vel.y = ORIG.jumpForce / P.mass;
      P.canDoubleJump = false;
      playSfx('Jump6.ogg', 0.6);
    }
  }
  P.prevJump = jumpDown;

  // moveSpeed = Lerp(moveSpeed, walkSpeed, acceleration * dt)
  P.moveSpeed = THREE.MathUtils.lerp(P.moveSpeed, ORIG.walkSpeed, Math.min(1, ORIG.acceleration * dt));

  // aceleração / arraste (aproximação do Rigidbody do Unity)
  const sliding = P.grounded && P.onSlide && !(jumpDown && !P.prevJump) && P.vel.y <= 0;
  const drag = sliding ? 0.12 : (P.grounded ? ORIG.groundDrag : ORIG.airDrag);
  let accel = P.moveSpeed * ORIG.movementMultiplier / P.mass;
  if (!P.grounded) accel *= ORIG.airMultiplier;
  if (moving) {
    P.vel.x += moveDir.x * accel * dt;
    P.vel.z += moveDir.z * accel * dt;
  }
  const damp = 1 / (1 + drag * dt);
  P.vel.x *= damp;
  P.vel.z *= damp;
  if (sliding) {
    // A superfície impulsiona o jogador mesmo sem uma tecla pressionada.
    slideSteer.copy(slideDir);
    if (moving) {
      slideSteer.addScaledVector(moveDir, 0.16);
      if (slideSteer.lengthSq() > 1e-6) slideSteer.normalize();
    }
    slideVelocity.copy(slideSteer).multiplyScalar(24);
    const boost = 1 - Math.exp(-5 * dt);
    P.vel.x = THREE.MathUtils.lerp(P.vel.x, slideVelocity.x, boost);
    P.vel.z = THREE.MathUtils.lerp(P.vel.z, slideVelocity.z, boost);
  }
  P.vel.y -= ORIG.gravity * dt;

  o.position.x += P.vel.x * dt;
  o.position.y += P.vel.y * dt;
  o.position.z += P.vel.z * dt;

  // chão: Raycast(transform.position, Vector3.down, 2f) + TerrainCollider original (heightmap)
  let groundY = -Infinity, groundTag = 'Untagged', groundPlat = null, shadowHit = null;
  const th = terrainHeightAt(o.position.x, o.position.z);
  if (th > -Infinity) groundY = th;
  if (P.rayTargets.length) {
    raycaster.set(o.position, DOWN);
    raycaster.near = 0; raycaster.far = P.halfHeight + 1.0;
    const hits = raycaster.intersectObjects(P.rayTargets, false);
    if (hits.length && hits[0].point.y >= groundY) {
      groundY = hits[0].point.y;
      shadowHit = hits[0];
      groundTag = hits[0].object.userData.tag || 'Untagged';
      groundPlat = hits[0].object.userData.platform || null;
    }
  }
  P.grounded = false;
  P.onSlide = false;
  P.platform = null;
  if (groundY > -Infinity && o.position.y - groundY <= P.halfHeight + 0.35) {
    P.grounded = true;
    P.platform = groundPlat;
    if (P.vel.y <= 0) {
      o.position.y = groundY + P.halfHeight;
      P.vel.y = 0;
    }
    P.canDoubleJump = true;
    P.onSlide = groundTag === 'Slide' && P.vel.y <= 0;
    if (P.onSlide) {
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward); forward.y = 0; forward.normalize();
      const nextDir = getSlideDirection(shadowHit, P.vel, forward, new THREE.Vector3());
      if (slideDir.lengthSq() < 1e-6) slideDir.copy(nextDir);
      else slideDir.lerp(nextDir, 1 - Math.exp(-12 * dt)).normalize();
    } else slideDir.set(0, 0, 0);
  } else slideDir.set(0, 0, 0);
  updateSlideSpray(dt);

  const shadowHeight = o.position.y - P.halfHeight - groundY;
  playerShadow.visible = !renderer.shadowMap.enabled && Number.isFinite(groundY) && groundY > waterY &&
    shadowHeight >= -0.5 && shadowHeight < 1.5;
  if (playerShadow.visible) {
    shadowNormal.copy(shadowUp);
    if (shadowHit?.face) {
      shadowNormal.copy(shadowHit.face.normal)
        .applyMatrix3(shadowNormalMatrix.getNormalMatrix(shadowHit.object.matrixWorld)).normalize();
      if (shadowNormal.y < 0) shadowNormal.negate();
    } else {
      const dx = terrainHeightAt(o.position.x + 0.2, o.position.z) - groundY;
      const dz = terrainHeightAt(o.position.x, o.position.z + 0.2) - groundY;
      if (Number.isFinite(dx) && Number.isFinite(dz)) shadowNormal.set(-dx, 0.2, -dz).normalize();
    }
    playerShadow.position.set(o.position.x, groundY + 0.025, o.position.z);
    playerShadow.quaternion.setFromUnitVectors(shadowUp, shadowNormal);
    const radius = Math.max(0.35, P.radius * 1.65);
    playerShadow.scale.setScalar(radius);
    playerShadow.material.opacity = 0.26 * (1 - Math.max(0, shadowHeight) / 2);
  }

  // água = morte
  if (P.water) {
    P.water.getWorldPosition(_v1);
    waterY = _v1.y;
    if (o.position.y < waterY + 0.3) { P.health = 0; updateHud(); respawnPlayer(); return; }
  }

  // dano por contato com inimigos (tag Damage)
  if (P.canDamage) {
    for (const hz of P.hazards) {
      if (!hz.obj || !hz.obj.visible) continue;
      if (touchesHazard(hz, o.position, P.radius)) { hurtPlayer(); break; }
    }
  } else {
    P.damageTimer -= dt;
    if (P.damageTimer <= 0) P.canDamage = true;
  }
}

function updatePlayerAnim() {
  if (!P.ready || !P.anim) return;
  const horizontal = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  const vertical = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  let clip;
  if (!P.canDamage) clip = 'dano';
  else if (P.onSlide) clip = 'slide1';
  else if (!P.grounded) {
    if (P.canDoubleJump) clip = 'jump';
    else if (P.vel.y > 0) clip = 'jumpdouble1';
    else clip = 'jumpdesce';
  } else if (vertical > 0) clip = 'frente';
  else if (vertical < 0) clip = 'tras';
  else if (horizontal !== 0) clip = 'lateral';
  else clip = 'parado';
  P.anim.play(clip);
}

// ------------------------------ inimigos ----------------------------------
// Port de scrEnemy1 / scrEnemy2 / scrENEMY4 / scrEnemy6 (Assembly-CSharp).
const enemies = [];
let alvoObj = null;
const _eTarget = new THREE.Vector3();
const _eDir = new THREE.Vector3();
const _eTmp = new THREE.Vector3();

function randomInSphere(out) {
  do {
    out.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
  } while (out.lengthSq() > 1);
  return out;
}

const spawnPrefabs = new Map();
async function loadSpawnPrefab(name) {
  const data = await (await fetch('./assets/prefabs/' + name + '.json')).json();
  const group = new THREE.Group(), local = new Map(), loads = [], skins = [];
  for (const n of data.nodes) {
    const o = new THREE.Object3D();
    o.name = n.name; o.position.fromArray(n.pos); o.quaternion.fromArray(n.rot);
    o.scale.fromArray(n.scale); o.visible = n.active !== false;
    o.userData.animSpec = n.comps.find(c => c.t === 'Animation') || null;
    const script = n.comps.find(c => c.t === 'Script' && /^scrEnemy/i.test(c.script || ''));
    if (script) o.userData.enemySpec = script;
    local.set(n.id, o);
  }
  for (const n of data.nodes) {
    const o = local.get(n.id);
    (local.get(n.parent) || group).add(o);
    const load = attachStatic(n, o); if (load) loads.push(load);
    const sk = n.comps.find(c => c.t === 'SkinnedMeshRenderer');
    if (sk?.mesh) skins.push({o, sk});
  }
  await Promise.all(loads);
  group.updateMatrixWorld(true);
  for (const {o, sk} of skins) {
    const gs = await loadGLB(sk.mesh);
    const bones = (sk.bones || []).map(id => local.get(id) || o);
    const poses = unityBindPoses[sk.mesh];
    const inv = new THREE.Matrix4().copy(o.matrixWorld).invert();
    const inverses = bones.map((b,i) => poses?.[i]
      ? new THREE.Matrix4().fromArray(poses[i]).multiply(inv)
      : new THREE.Matrix4().copy(b.matrixWorld).invert());
    gs.forEach((g,i) => {
      const mat = getMaterial(sk.mats?.[i] || sk.mats?.[0]);
      if (g.attributes.skinIndex && g.attributes.skinWeight && bones.length) {
        const mesh = new THREE.SkinnedMesh(g, mat);
        mesh.frustumCulled = false;
        mesh.bind(new THREE.Skeleton(bones, inverses), o.matrixWorld);
        o.add(mesh);
      } else o.add(new THREE.Mesh(g, mat));
    });
  }
  return group;
}
function spawnEnemyFromSource(position) {
  const names = ['Enemy11','Enemy12'];
  const name = names[Math.floor(Math.random() * names.length)];
  const template = spawnPrefabs.get(name);
  if (!template) return false;
  const group = cloneSkeleton(template);
  group.position.copy(position); root.add(group);
  group.traverse(configureMeshShadows);
  let host = null;
  group.traverse(o => {
    if (o.userData.enemySpec) host = o;
    const spec = o.userData.animSpec;
    if (spec) {
      const a = new Animator(o); animators.push(a);
      const clip = spec.defaultClip || spec.clips?.[0];
      if (clip) a.play(clip);
    }
  });
  if (!host) { root.remove(group); return false; }
  const spec = host.userData.enemySpec, f = spec.f || {};
  const type = name === 'Enemy11' ? 11 : 12;
  const p = host.getWorldPosition(new THREE.Vector3());
  // Os prefabs originais têm o corpo na raiz. A IA usa coordenadas locais do mundo.
  root.attach(host);
  root.remove(group);
  enemies.push({
    type, script: spec.script, patrol: type === 11, shooter: false, host,
    minDistance: f.minDistance ?? 999999, moveSpeed: 5 + Math.random()*2,
    gravity: true, floorOffset: 1, vel: new THREE.Vector3(),
    basePos: p.clone(), start: p.clone(), dest: p.clone().add(randomInSphere(new THREE.Vector3()).multiplyScalar(f.Patrolradius ?? 10)),
    progress: 0, life: f.enemy11life ?? f.enemy2life ?? 1, hitR: 1.5,
    patrolRadius: f.Patrolradius ?? 10, patrolSpeed: f.Patrolspeed ?? 1,
    canShoot: false, shootTimer: 0, delayTiro: 1
  });
  return true;
}

function setupEnemies() {
  if (sc.nodes.some(n => n.comps.some(c => c.script === 'scrENEMY9'))) {
    for (const name of ['Enemy11','Enemy12']) {
      loadSpawnPrefab(name).then(p => spawnPrefabs.set(name,p)).catch(() => {});
    }
  }
  const alvoDef = sc.nodes.find(n => n.tag === 'Alvo');
  alvoObj = alvoDef ? objs.get(alvoDef.id) : null;
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Script' && /^scrENEMY|^scrEnemy/.test(c.script || ''));
    if (!comp) continue;
    const host = objs.get(def.id);
    if (!host) continue;
    const f = comp.f || {};
    const animeKey = Object.keys(f).find(k => /Anime$/.test(k));
    const animeRef = animeKey && f[animeKey] ? f[animeKey].ref : null;
    const animHost = animeRef != null ? objs.get(animeRef) : null;
    const anim = animHost ? (animators.find(a => a.host === animHost) || null) : null;
    // Start(): anim[clip].speed = Random.Range(0.8f, 1.8f); localRotation Y aleatória
    if (anim) anim.speed = 0.8 + Math.random() * 1.0;
    host.quaternion.setFromEuler(new THREE.Euler(0, Math.random() * Math.PI * 2, 0));
    const rb = def.comps.find(c => c.t === 'Rigidbody');
    const col = def.comps.find(c => c.t === 'CapsuleCollider' || c.t === 'SphereCollider' || c.t === 'BoxCollider');
    const type = Number((comp.script.match(/(\d+)$/) || [0,0])[1]);
    const patrol = [5,6,7,11,14].includes(type);
    const shooter = [4,5,7,9,10,14].includes(type);
    const lifeKey = Object.keys(f).find(k => /^enemy\d+life$/i.test(k));
    const e = {
      type, patrol, shooter,
      id: def.id, name: def.name, script: comp.script, host, anim,
      minDistance: f.minDistance ?? 20,
      moveSpeed: 2,
      gravity: rb ? rb.gravity !== false : true,
      floorOffset: col && col.t === 'CapsuleCollider' ? (col.height || 2.5) / 2
        : col && col.t === 'SphereCollider' ? (col.radius || 0.7) : 1,
      vel: new THREE.Vector3(),
      life: 1, distance: 1e9,
      basePos: host.position.clone(), start: host.position.clone(), dest: host.position.clone(),
      progress: 0,
      life: lifeKey ? f[lifeKey] : (type === 14 ? 50 : [3,9,10].includes(type) ? 20 : 1),
      hitR: col && col.t === 'SphereCollider'
        ? Math.max(0.5, (col.radius || 1) * Math.max(...host.getWorldScale(new THREE.Vector3()).toArray().map(Math.abs)))
        : 1.5,
      patrolRadius: f.Patrolradius ?? 10, patrolSpeed: f.Patrolspeed ?? 1,
      canShoot: true, shootTimer: 0, delayTiro: f.delayTiro ?? 1,
      atirador: f.atirador && f.atirador.ref != null ? objs.get(f.atirador.ref) : null,
    };
    // Start(): moveSpeed = Random.Range(a, b)
    if (comp.script === 'scrEnemy1' || comp.script === 'scrENEMY4') e.moveSpeed = 3 + Math.random() * 2;
    else e.moveSpeed = 5 + Math.random() * 2;
    if (patrol) {
      e.progress = 0;
      e.dest.copy(e.basePos).add(randomInSphere(_eTmp).multiplyScalar(e.patrolRadius));
    }
    enemies.push(e);
  }
  stats.enemies = enemies.length;
}

function updateEnemies(dt) {
  if (!P.ready || !enemies.length) return;
  const hasTarget = !!alvoObj;
  const targetPos = hasTarget ? alvoObj.getWorldPosition(_eTarget) : null;
  for (const e of enemies) {
    const h = e.host;
    if (!h.visible) continue; // morto (Destroy)
    // Update(): se cair abaixo da água, morre
    if (h.position.y < waterY) { h.visible = false; continue; }
    if (!hasTarget) continue;
    e.distance = h.position.distanceTo(targetPos);
    let chasing = false;

    if (e.patrol) {
      if (e.distance < e.minDistance) chasing = true;
      else {
        // FixedUpdate: patrol entre start/destination (localPosition)
        e.progress = Math.min(1, e.progress + e.patrolSpeed * dt);
        h.position.lerpVectors(e.start, e.dest, e.progress);
        if (e.progress >= 1) {
          e.start.copy(e.dest);
          e.dest.copy(e.basePos).add(randomInSphere(_eTmp).multiplyScalar(e.patrolRadius));
          e.progress = 0;
        }
      }
    } else if (e.distance < e.minDistance) {
      chasing = true;
    }

    if ([8,9,10].includes(e.type)) chasing = false;
    if (e.shooter && [9,10].includes(e.type) && e.distance < e.minDistance && e.canShoot) {
      e.canShoot = false;
      e.shootTimer = e.delayTiro;
      shootEnemyBullet(e);
    }
    if (chasing) {
      // LookAt(alvo) + AddForce(forward.normalized * moveSpeed * 5f, ForceMode.Force), massa 2
      h.lookAt(targetPos);
      _eDir.set(0, 0, 1).applyQuaternion(h.quaternion);
      e.vel.addScaledVector(_eDir, e.moveSpeed * 5 / 2 * dt);
      if (e.shooter && ![9,10].includes(e.type)) {
        // FixedUpdate: atira quando canShoot; cooldown delayTiro (ShotCooldown)
        if (e.canShoot) {
          e.canShoot = false;
          e.shootTimer = e.delayTiro;
          shootEnemyBullet(e);
        }
      }
    }
    if (e.shootTimer > 0) { e.shootTimer -= dt; if (e.shootTimer <= 0) e.canShoot = true; }

    // integra velocidade (limita para não explodir com drag 0)
    const vmax = e.moveSpeed * 1.6;
    const sp = e.vel.length();
    if (sp > vmax) e.vel.multiplyScalar(vmax / sp);
    h.position.addScaledVector(e.vel, dt);

    // gravidade + TerrainCollider (para os inimigos com rb.gravity)
    if (e.gravity) {
      e.vel.y -= ORIG.gravity * dt;
      const floor = terrainHeightAt(h.position.x, h.position.z);
      if (floor > -Infinity) {
        const fy = floor + e.floorOffset;
        if (h.position.y <= fy) {
          h.position.y = fy;
          if (e.vel.y < 0) e.vel.y = 0;
        }
      }
    }
    // atrito leve para parar quando não está perseguindo
    const damp = 1 / (1 + 1.6 * dt);
    e.vel.x *= damp; e.vel.z *= damp;
  }
}

// ------------------------------ projéteis ---------------------------------
// Prefab INI4SHOT (tag Damage): esfera + collider 0.5, velocity = forward * 20.
const bullets = [];
let bulletGeo = null, bulletMat = null;
function shootEnemyBullet(e) {
  if (e.type === 9) {
    const pos = (e.atirador || e.host).getWorldPosition(new THREE.Vector3());
    spawnEnemyFromSource(pos);
    return;
  }
  if (!bulletGeo) {
    bulletGeo = new THREE.SphereGeometry(0.5, 12, 10);
    bulletMat = getMaterial('FireballMat');
  }
  const src = e.atirador || e.host;
  src.getWorldPosition(_eTmp);
  const m = new THREE.Mesh(bulletGeo, bulletMat);
  m.position.copy(_eTmp);
  m.quaternion.copy(e.host.quaternion);
  m.scale.setScalar(0.5);
  root.add(m);
  const vel = new THREE.Vector3(0, 0, 1).applyQuaternion(e.host.quaternion).multiplyScalar(20);
  bullets.push({ mesh: m, vel, life: 6 });
}
function updateBullets(dt) {
  for (let i = bullets.length - 1; i >= 0; i--) {
    const b = bullets[i];
    b.life -= dt;
    b.mesh.position.addScaledVector(b.vel, dt);
    const p = b.mesh.position;
    let dead = b.life <= 0 || p.y < waterY || p.y < terrainHeightAt(p.x, p.z);
    if (!dead && P.ready && p.distanceToSquared(P.obj.position) < (P.radius + 0.75) * (P.radius + 0.75)) {
      hurtPlayer();
      dead = true;
    }
    if (dead) { root.remove(b.mesh); bullets.splice(i, 1); }
  }
}

// --------------------- plataformas móveis (AutoMovRot + CarryRB) -----------
// Port de AutoMovRot.cs: move entre 'points' na velocidade 'speed', espera
// 'delay_time' ao chegar e passa para o próximo ponto; 'CarryRB' carrega o player.
const platforms = [];
const floaters = []; // Floater.cs: objetos boiando na água (oscilação suave)
let simTime = 0;
const _pv = new THREE.Vector3();
const _platformEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _platformTurn = new THREE.Quaternion();

function setupPlatforms() {
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Script' && c.script === 'AutoMovRot');
    if (!comp) continue;
    const host = objs.get(def.id);
    if (!host) continue;
    const f = comp.f || {};
    // Os pontos vêm em coordenadas Unity (X espelhado em relação ao port).
    const points = (f.points || []).map(p => new THREE.Vector3(-p.x, p.y, p.z));
    platforms.push({
      id: def.id, host, points,
      idx: f.point_number || 0,
      current: points.length ? points[0].clone() : host.position.clone(),
      speed: f.speed || 0,
      delay: f.delay_time || 0,
      automatic: !!f.automatic,
      delayStart: simTime,
      rot: [f.xSpeed || 0, f.ySpeed || 0, f.zSpeed || 0],
      prev: host.position.clone(),
      delta: new THREE.Vector3(),
      tagged: false,
    });
  }
  stats.platforms = platforms.length;
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Script' && c.script === 'Floater');
    if (!comp) continue;
    const host = objs.get(def.id);
    if (host) floaters.push({ host, baseY: host.position.y, phase: floaters.length * 1.7 });
  }
  stats.floaters = floaters.length;
}

function updatePlatforms(dt) {
  for (const p of platforms) {
    const h = p.host;
    if (!p.tagged) {
      let any = false;
      h.traverse(m => { if (m.isMesh) { m.userData.platform = p; any = true; } });
      if (any) p.tagged = true;
    }
    p.prev.copy(h.position);
    if (p.points.length) {
      _pv.subVectors(p.current, h.position);
      const dist = _pv.length();
      if (dist > 1e-4) {
        const step = p.speed * dt;
        if (dist <= step + 1e-4) {
          h.position.copy(p.current);
          p.delayStart = simTime;
        } else {
          h.position.addScaledVector(_pv.divideScalar(dist), step);
        }
      } else if (p.automatic && simTime - p.delayStart > p.delay) {
        p.idx = (p.idx + 1) % p.points.length;
        p.current.copy(p.points[p.idx]);
      }
    }
    if (p.rot[0] || p.rot[1] || p.rot[2]) {
      // Unity usa graus. O espelhamento em X inverte os eixos Y e Z da rotação.
      const rad = Math.PI / 180 * dt;
      _platformEuler.set(p.rot[0] * rad, -p.rot[1] * rad, -p.rot[2] * rad, 'YXZ');
      _platformTurn.setFromEuler(_platformEuler);
      h.quaternion.multiply(_platformTurn).normalize();
    }
    p.delta.subVectors(h.position, p.prev);
    // CarryRB: quem está em cima da plataforma acompanha o movimento
    if (P.ready && P.platform === p && p.delta.lengthSq() > 1e-10) P.obj.position.add(p.delta);
    h.updateMatrixWorld(true);
  }
  for (const f of floaters) {
    const y = f.baseY + Math.sin(simTime * 1.4 + f.phase) * 0.3;
    f.host.position.y = y;
  }
}

// ------------------------------ molas (MolaJump) ---------------------------
const springs = [];
function setupSprings() {
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Script' && c.script === 'MolaJump');
    if (!comp) continue;
    const host = objs.get(def.id);
    if (!host) continue;
    const col = def.comps.find(c => c.t === 'SphereCollider');
    const f = comp.f || {};
    const ws = host.getWorldScale(new THREE.Vector3());
    const r = (col ? (col.radius ?? 0.5) : 0.5) * Math.max(ws.x, ws.y, ws.z);
    springs.push({
      id: def.id, host, force: f.molaforce ?? 2000, r: Math.max(0.35, r),
      baseScale: host.scale.clone(), bounce: 0, cooldown: 0,
      pos: host.position.clone(),
    });
  }
  stats.springs = springs.length;
}

function updateSprings(dt) {
  if (!P.ready) return;
  const o = P.obj;
  for (const s of springs) {
    if (s.bounce > 0) {
      s.bounce = Math.max(0, s.bounce - dt * 4.5);
      s.host.scale.copy(s.baseScale).multiplyScalar(1 + 0.45 * Math.sin(s.bounce * Math.PI));
    }
    if (s.cooldown > 0) { s.cooldown -= dt; continue; }
    const dx = o.position.x - s.pos.x, dz = o.position.z - s.pos.z;
    const feet = o.position.y - P.halfHeight;
    const horiz = Math.sqrt(dx * dx + dz * dz);
    if (horiz < s.r + 0.6 && feet > s.pos.y - s.r - 1.2 && feet < s.pos.y + s.r + 0.6) {
      // MolaJump.cs: AddForce(Vector3.up * molaforce) ao colidir
      P.vel.y = Math.max(P.vel.y, s.force / 115);
      P.grounded = false;
      P.canDoubleJump = true;
      s.cooldown = 0.35;
      s.bounce = 1;
      playSfx('mola2.ogg', 0.85);
      o.position.y += 0.12;
    }
  }
}

// ------------------ coletáveis (coracaoGET / pimentaGET) ------------------
const pickups = [];
function setupPickups() {
  for (const def of sc.nodes) {
    const comp = def.comps.find(c => c.t === 'Script' && (c.script === 'coracaoGET' || c.script === 'pimentaGET'));
    if (!comp) continue;
    const host = objs.get(def.id);
    if (!host) continue;
    const col = def.comps.find(c => c.t === 'SphereCollider');
    const ws = host.getWorldScale(new THREE.Vector3());
    const r = (col ? (col.radius ?? 0.5) : 0.5) * Math.max(ws.x, ws.y, ws.z);
    pickups.push({
      id: def.id, host, r: Math.max(0.35, r), taken: false,
      type: comp.script === 'coracaoGET' ? 'coracao' : 'pimenta',
    });
  }
  stats.pickups = pickups.length;
}

function updatePickups(dt) {
  if (!P.ready) return;
  const o = P.obj;
  for (const k of pickups) {
    if (k.taken) continue;
    k.host.rotateY(1.2 * dt);
    if (k.host.position.distanceToSquared(o.position) > (k.r + 1.25) * (k.r + 1.25)) continue;
    k.taken = true;
    k.host.visible = false;
    if (k.type === 'coracao') {
      P.health = Math.min(ORIG.maxHealth, P.health + 2);
      showMsg('Coracao! +vida');
      playSfx('isso.ogg', 0.8);
      if (!stats.achievements.includes('ACH_6')) stats.achievements.push('ACH_6');
    } else {
      shotState.tipotiro = Math.min(6, shotState.tipotiro + 1);
      showMsg('Pimenta! Tiro nivel ' + shotState.tipotiro + ' (' + SHOT_TYPES[shotState.tipotiro].name + ')');
      playSfx('pimentinha.ogg', 0.85);
      if (!stats.achievements.includes('ACH_1')) stats.achievements.push('ACH_1');
    }
    updateHud();
  }
}

// --------------- tiro do jogador (ShotBullets / HideHat) ------------------
// Estrutura do ShotBullets.cs: 6 tipos de tiro (tipotiro), cooldowns
// delayTiro2..6 (0.5 / 0.2 / 0.5 / 0.7 / 0.5) e HUD por tipo.
const SHOT_TYPES = {
  1: { name: 'Chapeu', kind: 'hat', mesh: 'hatminer', mat: 'Hatminer', size: 1.25, speed: 26, life: 2.0, cooldown: 0.45, sound: 'chapeu.ogg', spin: 14, radius: 1.1, color: 0xd9b36a },
  2: { name: 'Pimenta', kind: 'mesh', mesh: 'pimentaitem', mat: 'pementaitenMAT', size: 0.9, speed: 28, life: 1.6, cooldown: 0.5, sound: 'pao.ogg', spin: 10, radius: 0.8, color: 0xff5522 },
  3: { name: 'Pao', kind: 'orb', size: 0.6, speed: 30, life: 1.6, cooldown: 0.2, sound: 'eSHOT.ogg', spin: 10, radius: 0.8, color: 0xd9a05a },
  4: { name: 'Pizza', kind: 'orb', size: 0.6, speed: 26, life: 2.0, cooldown: 0.5, sound: 'pizzaSHOT.ogg', spin: 8, radius: 0.9, color: 0xffaa33 },
  5: { name: 'Linguica', kind: 'orb', size: 0.55, speed: 25, life: 2.0, cooldown: 0.7, sound: 'shotLinguica.ogg', spin: 8, radius: 0.9, color: 0xcc4422 },
  6: { name: 'Frango', kind: 'orb', size: 0.6, speed: 28, life: 2.0, cooldown: 0.5, sound: 'franguinho.ogg', spin: 8, radius: 0.9, color: 0xd9a05a },
};
const shotState = { tipotiro: 1, canShoot: true, timer: 0, gunTip: null, hat: null };
const shotProtos = new Map();
const shots = [];
const _sv1 = new THREE.Vector3(), _sv2 = new THREE.Vector3(), _gv = new THREE.Vector3(), _gt = new THREE.Vector3();

function originalSprite(file, size = 1) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texLoader.load('./assets/textures/' + encodeURIComponent(file)),
    transparent: true, depthWrite: false
  }));
  sprite.scale.set(size, size, 1);
  return sprite;
}
function fitGroup(geoms, mat, size) {
  const grp = new THREE.Group();
  geoms.forEach(g => grp.add(new THREE.Mesh(g, mat)));
  const box = new THREE.Box3().setFromObject(grp);
  const c = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3()).length() || 1;
  grp.children.forEach(m => m.position.copy(c).multiplyScalar(-1));
  grp.scale.setScalar(size / sz);
  return grp;
}

function loadShotProto(tipo) {
  const resources = {
    1: ['hatminer', 'Hatminer', 1.25],
    2: ['fire-ball-texture.png', null, 0.9],
    3: ['_1_Default_001', 'boneMAT', 0.6],
    4: ['vsn_mesh_2_msh_Re_102_Mesh_mesh_2_msh_Re_102_Mesh_0', 'pizzaMAT', 0.6],
    5: ['Sausage', 'sausageMat', 0.55],
    6: ['torbellino_texture.png', null, 0.8]
  };
  const [name, mat, size] = resources[tipo];
  if (!mat) return Promise.resolve(originalSprite(name, size));
  return loadGLB(name).then(geoms => fitGroup(geoms, getMaterial(mat), size)).catch(() => null);
}

function setupShot() {
  const def = sc.nodes.find(n => n.comps.some(c => c.t === 'Script' && c.script === 'ShotBullets'));
  if (def) {
    const f = (def.comps.find(c => c.t === 'Script' && c.script === 'ShotBullets').f) || {};
    shotState.tipotiro = Math.max(1, Math.min(6, f.tipotiro || 1));
    shotState.gunTip = objs.get(f.atirador?.ref) || objs.get(def.id) || null;
  }
  
  const hide = sc.nodes.find(n => n.comps.some(c => c.t === 'Script' && c.script === 'HideHat'));
  if (hide) {
    const f = hide.comps.find(c => c.t === 'Script' && c.script === 'HideHat').f || {};
    shotState.hat = f.hat && f.hat.ref != null ? objs.get(f.hat.ref) : null;
  }
  for (let t = 1; t <= 6; t++) loadShotProto(t).then(p => shotProtos.set(t, p));
  stats.tipotiro = shotState.tipotiro;
}

function refreshHat() {
  if (shotState.hat) shotState.hat.visible = !shots.some(s => s.tipo === 1);
}

function tryShoot() {
  if (!P.ready || !shotState.canShoot || !shotState.gunTip) return;
  const tipo = shotState.tipotiro;
  const cfg = SHOT_TYPES[tipo];
  shotState.canShoot = false;
  shotState.timer = cfg.cooldown;
  const proto = shotProtos.get(tipo);
  if (!proto) { shotState.canShoot = true; return; }
  const obj = proto.clone(true);
  const dir = camera.getWorldDirection(_sv1).clone();
  shotState.gunTip.getWorldPosition(_sv2);
  obj.position.copy(_sv2).addScaledVector(dir, 1.4);
  camera.getWorldQuaternion(obj.quaternion);
  // Mantém a aba do chapéu de lado enquanto o modelo gira no próprio eixo.
  if (tipo === 1) obj.rotateZ(Math.PI / 2);
  root.add(obj);
  shots.push({ obj, tipo, dir, vel: dir.clone().multiplyScalar(cfg.speed), life: cfg.life, cfg });
  playSfx(cfg.sound, 0.7);
  if (tipo === 1) refreshHat();
  updateHud();
}

const explosions = [];
function spawnExplosion(pos, color = 0xffaa33, size = 2.4) {
  const m = originalSprite('FireballEXP.png', size);
  m.position.copy(pos);
  root.add(m);
  explosions.push({ mesh: m, t: 0, dur: 0.45, size });
}
function updateExplosions(dt) {
  for (let i = explosions.length - 1; i >= 0; i--) {
    const e = explosions[i];
    e.t += dt;
    const u = e.t / e.dur;
    if (u >= 1) { root.remove(e.mesh); e.mesh.material.dispose(); explosions.splice(i, 1); continue; }
    e.mesh.scale.set(e.size * (0.25 + u * 1.1), e.size * (0.25 + u * 1.1), 1);
    e.mesh.material.opacity = 0.9 * (1 - u);
  }
}

function updateShots(dt) {
  if (shotState.timer > 0) { shotState.timer -= dt; if (shotState.timer <= 0) shotState.canShoot = true; }
  if (keys.has('KeyF')) tryShoot();
  let hatChanged = false;
  for (let i = shots.length - 1; i >= 0; i--) {
    const s = shots[i];
    s.life -= dt;
    s.obj.position.addScaledVector(s.vel, dt);
    s.obj.rotateY(s.cfg.spin * dt);
    const p = s.obj.position;
    let dead = s.life <= 0 || p.y < waterY || p.y < terrainHeightAt(p.x, p.z);
    if (!dead) {
      for (const e of enemies) {
        if (!e.host.visible) continue;
        const hitR = (e.hitR || 1.4) + s.cfg.radius;
        if (p.distanceToSquared(e.host.position) < hitR * hitR) {
          // scrEnemy*: OnCollisionEnter com tag "Attack" → enemyXlife--
          e.life = (e.life ?? 1) - 1;
          if (e.life <= 0) {
            e.host.visible = false;
            stats.kills = (stats.kills || 0) + 1;
            spawnExplosion(e.host.position, 0xffaa33, 2.6);
            playSfx('enemyEXP.ogg', 0.85);
          } else {
            playSfx('eSHOT.ogg', 0.6);
          }
          dead = true;
          break;
        }
      }
    }
    if (dead) {
      root.remove(s.obj);
      shots.splice(i, 1);
      if (s.tipo === 1) hatChanged = true;
    }
  }
  if (hatChanged) refreshHat();
}

// -------------------------------- portal1 ---------------------------------
let portalObj = null, portalDone = false, portalTarget = null;
function setupPortal() {
  const def = sc.nodes.find(n => n.comps.some(c => c.t === 'Script' && /^portal\d*$/i.test(c.script || '')));
  if (def) {
    portalObj = objs.get(def.id) || null;
    const script = def.comps.find(c => /^portal\d*$/i.test(c.script || ''))?.script;
    portalTarget = portalRoutes[script] || null;
  }
}
function updatePortal(dt) {
  if (!portalObj || portalDone || !P.ready) return;
  portalObj.getWorldPosition(_v1);
  P.obj.getWorldPosition(_v2);
  if (_v2.distanceToSquared(_v1) < 4.2 * 4.2) {
    if (portalTarget) {
      location.href = portalTarget.startsWith('map')
        ? './map.html?map=' + portalTarget.slice(3)
        : './index.html?scene=' + encodeURIComponent(portalTarget) + '&menu=0&frame=1';
      return;
    }
    portalDone = true;
    winOpen = true;
    showMsg('Fase 1 concluida! Voce chegou ao portal.');
    playSfx('isso.ogg', 0.9);
    if (ui.win) ui.win.classList.remove('hidden');
    updateHud();
  }
}

// --------------------- gancho (GrapplingGun) ------------------------------
// GrapplingGun.cs: mira pela câmera, raycast apenas nas layers 8/9
// (whatIsGrappleable = 256 / 512), linha do GunTip até o ponto e puxa o player.
const grapple = { active: false, point: new THREE.Vector3(), line: null, targets: [], maxDist: 90, pull: 62, cooldown: 0 };

function setupGrapple() {
  const config = sc.nodes.flatMap(n => n.comps).find(c => c.t === 'Script' && c.script === 'GrapplingGun')?.f || {};
  const mask1 = config.whatIsGrappleable?.m_Bits ?? 256;
  const mask2 = config.whatIsGrappleable2?.m_Bits ?? 512;
  const hitMask = mask1 | mask2;
  grapple.targets = [];
  const hitMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const addTarget = (host, geometry) => {
    const mesh = new THREE.Mesh(geometry, hitMaterial);
    mesh.matrixAutoUpdate = false;
    grapple.targets.push({ host, mesh });
    stats.grappleTargets = grapple.targets.length;
  };
  for (const def of sc.nodes) {
    if (!(hitMask & (1 << def.layer)) || def.active === false) continue;
    const host = objs.get(def.id);
    if (!host) continue;
    const colliders = def.comps.filter(c => c.t.endsWith('Collider') && c.enabled !== false);
    const meshCollider = colliders.find(c => c.t === 'MeshCollider' && c.mesh);
    if (meshCollider) {
      const visibleMeshes = host.children.filter(c => c.isMesh && c.userData?.isCollider);
      if (visibleMeshes.length) {
        for (const child of visibleMeshes) addTarget(host, child.geometry);
      } else if (!meshCollider.mesh.startsWith('builtin:')) {
        loadGLB(meshCollider.mesh).then(gs => gs.forEach(g => addTarget(host, g))).catch(() => {});
      }
      continue;
    }
    for (const c of colliders) {
      if (c.t === 'BoxCollider' && c.size) {
        const g = new THREE.BoxGeometry(...c.size);
        if (c.center) g.translate(...c.center);
        addTarget(host, g);
      } else if (c.t === 'SphereCollider' && c.radius) {
        const g = new THREE.SphereGeometry(c.radius, 12, 8);
        if (c.center) g.translate(...c.center);
        addTarget(host, g);
      } else if (c.t === 'CapsuleCollider' && c.radius && c.height) {
        const g = new THREE.CapsuleGeometry(c.radius, Math.max(0, c.height - 2 * c.radius), 6, 12);
        if (c.dir === 0) g.rotateZ(Math.PI / 2);
        else if (c.dir === 2) g.rotateX(Math.PI / 2);
        if (c.center) g.translate(...c.center);
        addTarget(host, g);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xe99ae6 }));
  line.frustumCulled = false;
  line.visible = false;
  line.name = 'GrappleLine';
  root.add(line);
  grapple.line = line;
  stats.grappleTargets = grapple.targets.length;
  loadSfx('chicle4cut.ogg').catch(() => {});
}

function tryGrapple() {
  if (!P.ready || !grapple.targets.length) return;
  const candidates = [];
  for (const { host, mesh } of grapple.targets) {
    let active = true;
    for (let p = host; p; p = p.parent) if (!p.visible) { active = false; break; }
    if (!active) continue;
    host.updateWorldMatrix(true, false);
    mesh.matrixWorld.copy(host.matrixWorld);
    candidates.push(mesh);
  }
  camera.getWorldPosition(_sv1);
  camera.getWorldDirection(_sv2);
  raycaster.set(_sv1, _sv2);
  raycaster.near = 0;
  raycaster.far = grapple.maxDist;
  const hits = raycaster.intersectObjects(candidates, false);
  if (!hits.length) { grapple.cooldown = 0.08; return; }
  grapple.point.copy(hits[0].point);
  grapple.active = true;
  playSfx('chicle4cut.ogg', 0.85);
}

function updateGrapple(dt) {
  if (grapple.cooldown > 0) grapple.cooldown -= dt;
  const want = keys.has('KeyE');
  if (want && !grapple.active && grapple.cooldown <= 0) tryGrapple();
  if (!grapple.line) return;
  if (!grapple.active || !want) {
    if (grapple.active) grapple.cooldown = 0.25;
    grapple.active = false;
    grapple.line.visible = false;
    return;
  }
  _gv.subVectors(grapple.point, P.obj.position);
  const dist = _gv.length();
  if (dist < 2.3) {
    grapple.active = false;
    grapple.cooldown = 0.2;
    grapple.line.visible = false;
    return;
  }
  _gv.divideScalar(dist);
  P.vel.addScaledVector(_gv, grapple.pull * dt);
  P.vel.y += ORIG.gravity * dt * 0.9; // compensa parte da gravidade enquanto puxa
  const sp = P.vel.length();
  if (sp > 30) P.vel.multiplyScalar(30 / sp);
  P.grounded = false;
  if (shotState.gunTip) shotState.gunTip.getWorldPosition(_gt); else _gt.copy(P.obj.position);
  const arr = grapple.line.geometry.attributes.position.array;
  arr[0] = _gt.x; arr[1] = _gt.y; arr[2] = _gt.z;
  arr[3] = grapple.point.x; arr[4] = grapple.point.y; arr[5] = grapple.point.z;
  grapple.line.geometry.attributes.position.needsUpdate = true;
  grapple.line.visible = true;
}

function showMsg(text, ms = 2600) {
  P.msg = text;
  P.msgUntil = performance.now() + ms;
  if (ui.toast) {
    ui.toast.textContent = text;
    ui.toast.classList.add('show');
    clearTimeout(showMsg._t);
    showMsg._t = setTimeout(() => ui.toast.classList.remove('show'), ms);
  }
}

// Sombras direcionais próximas ao jogador.
function configureMeshShadows(o) {
  if (!o.isMesh) return;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  const water = mats.some(m => waterMats.includes(m));
  const transparent = mats.some(m => m && m.transparent);
  o.receiveShadow = !transparent;
  o.castShadow = !water && !transparent && o !== terrainMesh;
}
function updateSceneShadows() {
  if (!sceneSun) return;
  if (P.ready && P.obj) P.obj.getWorldPosition(shadowFocus);
  else camera.getWorldPosition(shadowFocus);
  if (!shadowReady || shadowFocus.distanceToSquared(shadowAnchor) > 64) {
    shadowAnchor.set(Math.round(shadowFocus.x / 8) * 8, Math.round(shadowFocus.y / 8) * 8, Math.round(shadowFocus.z / 8) * 8);
    sceneSun.target.position.copy(shadowAnchor);
    sceneSun.position.copy(shadowAnchor).addScaledVector(waterSunDir, 160);
    shadowReady = true;
  }
}

// -------------------------------- cena ------------------------------------
async function loadScene() {
  portalRoutes = await fetch('./assets/portal-routes.json').then(r => r.json());
  [unityBindPoses, mirroredMeshes] = await Promise.all([
    fetch('./assets/unity-bindposes.json').then(r => r.json()),
    fetch('./assets/mirrored-meshes.json').then(r => r.json()).then(a => new Set(a))
  ]);
  materialsDef = await (await fetch('./assets/materials.json')).json();
  hudLayouts = await fetch('./assets/hud-layout.json').then(r => r.json()).catch(() => ({}));
  animIndex = await fetch('./assets/anims/index.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
  sc = await (await fetch(`./assets/scenes/${sceneName}.json`)).json();
  if (sc.render?.fog) {
    const r = sc.render;
    const color = new THREE.Color().setRGB(...r.fogColor);
    scene.fog = r.fogMode === 1 ? new THREE.Fog(color, r.fogStart, r.fogEnd)
      : new THREE.FogExp2(color, r.fogDensity);
  }
  byId = new Map(sc.nodes.map(n => [n.id, n]));
  root = new THREE.Group();
  root.name = 'sceneRoot';
  scene.add(root);
  for (const n of sc.nodes) buildNode(n);
  const staticLoads = [];
  for (const n of sc.nodes) {
    const o = objs.get(n.id);
    const parent = n.parent && objs.get(n.parent) ? objs.get(n.parent) : root;
    parent.add(o);
    const load = attachStatic(n, o);
    if (load) staticLoads.push(load);
    const sk = n.comps.find(c => c.t === 'SkinnedMeshRenderer');
    if (sk) { skinnedList.push({ def: n, o, sk }); stats.skinned++; }
  }
  await Promise.all(staticLoads);
  stats.nodes = sc.nodes.length;
  setupWaterDeform();

  // terreno original (TerrainF1 + TerrainCollider) e céu (cubemap FS000_Day_01)
  await loadTerrain();
  loadSkybox();

  if (!menuOpen && /^fase([1-9]|1[0-3])$/.test(sceneName)) {
    try { localStorage.setItem('minerinhoSave', sceneName); } catch (_) {}
  }
  // iluminação
  scene.add(new THREE.AmbientLight(0xffffff, 1.05));
  const L = sc.nodes.find(n => n.comps.some(c => c.t === 'Light'));
  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  root.updateMatrixWorld(true);
  if (L) {
    const lo = objs.get(L.id);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(lo.getWorldQuaternion(new THREE.Quaternion()));
    sun.position.copy(dir.clone().multiplyScalar(-100));
    const lc = L.comps.find(c => c.t === 'Light');
    sun.color.setRGB(lc.color[0], lc.color[1], lc.color[2]);
  } else sun.position.set(30, 60, 20);
  waterSunDir.copy(sun.position).normalize();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -80, right: 80, top: 80, bottom: -80, near: 1, far: 330 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = 2;
  sceneSun = sun;
  scene.add(sun.target);
  scene.add(sun);

  registerAnimators();
  root.updateMatrixWorld(true);
  await attachSkinned();
  root.updateMatrixWorld(true);
  setupPlayer();
  setupEnemies();
  setupPlatforms();
  setupSprings();
  setupPickups();
  setupShot();
  setupPortal();
  setupGrapple();
  root.traverse(configureMeshShadows);
  updateSceneShadows();

  // música original (AudioSource playOnAwake)
  for (const n of sc.nodes) {
    const src = n.comps.find(c => c.t === 'AudioSource' && c.clip && c.playOnAwake);
    if (!src) continue;
    if (menuOpen) sceneMusic = { clip: src.clip, vol: src.volume ?? 0.3 };
    else startMusic(src.clip, src.volume ?? 0.3);
  }
  if (menuOpen) startMusic('MUSMenu1.ogg', 0.28);
  if (P.ready) { updateCameraRig(); root.updateMatrixWorld(true); }
}

// -------------------------------- input -----------------------------------
addEventListener('keydown', e => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Escape') {
    if (document.pointerLockElement === renderer.domElement || performance.now() - lastPointerUnlock < 300) return;
    if (P.ready && !menuOpen) setPaused(!paused);
    return;
  }
  if (menuOpen) return;
  keys.add(e.code);
  audioCtxReady = true; ensureAudio();
});
addEventListener('keyup', e => keys.delete(e.code));
let clickInfo = null;
let lastPointerUnlock = -Infinity;
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === renderer.domElement) return;
  if (pointerWasLocked) {
    lastPointerUnlock = performance.now();
    if (P.ready && !menuOpen && !paused && !winOpen) setPaused(true);
  }
  pointerWasLocked = false;
});
let pointerWasLocked = false;
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === renderer.domElement) pointerWasLocked = true;
});
renderer.domElement.addEventListener('pointerdown', e => {
  if (!P.ready || paused || menuOpen || winOpen) return;
  if (e.pointerType === 'mouse' && document.pointerLockElement !== renderer.domElement) {
    try {
      const request = renderer.domElement.requestPointerLock?.();
      if (request?.catch) request.catch(() => {});
    } catch (_) {}
  }
  drag = true;
  clickInfo = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
  if (document.pointerLockElement !== renderer.domElement) {
    try { renderer.domElement.setPointerCapture(e.pointerId); } catch (_) {}
  }
  audioCtxReady = true; ensureAudio();
});
addEventListener('pointerup', e => {
  drag = false;
  if (clickInfo && !clickInfo.moved && performance.now() - clickInfo.t < 450 &&
      Math.abs(e.clientX - clickInfo.x) < 6 && Math.abs(e.clientY - clickInfo.y) < 6) {
    tryShoot();
  }
  clickInfo = null;
});
addEventListener('pointermove', e => {
  if (paused || menuOpen || winOpen || (!drag && document.pointerLockElement !== renderer.domElement)) return;
  if (clickInfo && (Math.abs(e.clientX - clickInfo.x) > 6 || Math.abs(e.clientY - clickInfo.y) > 6)) clickInfo.moved = true;
  const sens = 0.003 * ((P.orbit.lookSensitivity || 5) / 5);
  P.camYaw -= (e.movementX || 0) * sens;
  // CameraOrbit.cs: curXRot -= Input.GetAxis("Mouse Y") * lookSensitivity (mouse p/ cima = olhar p/ cima)
  P.pitch = THREE.MathUtils.clamp(P.pitch + (e.movementY || 0) * sens, THREE.MathUtils.degToRad(P.orbit.minXLook), THREE.MathUtils.degToRad(P.orbit.maxXLook));
});
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

// --------------------------------- loop -----------------------------------
// Parâmetros opcionais de debug: ?dt=0.025&steps=10 (subdividem o tempo real do frame)
const SIM_DT = parseFloat(params.get('dt') || '') || 0;
const SIM_STEPS = Math.max(1, Math.min(120, parseInt(params.get('steps') || '1', 10) || 1));
const clock = new THREE.Clock();
let frameCount = 0;

function stepSim(dt) {
  simTime += dt;
  if (P.ready) {
    updatePlatforms(dt);
    updateSprings(dt);
    updatePickups(dt);
    updateShots(dt);
    updateGrapple(dt);
    updatePortal(dt);
    updatePlayer(dt);
    updateEnemies(dt);
    updateBullets(dt);
    updateExplosions(dt);
    updateCameraRig();
    updatePlayerAnim();
  }
  for (const a of animators) a.update(dt);
  if (waterMats.length) {
    waterTime += dt;
    for (const m of waterMats) m.uniforms.uTime.value = waterTime;
  }
}

const debugBox = params.has('debug') ? document.body.appendChild(document.createElement('pre')) : null;
if (debugBox) Object.assign(debugBox.style, { position:'fixed', right:'0', top:'0', zIndex:99,
  background:'#111d', color:'#fff', padding:'8px', font:'12px monospace', pointerEvents:'none' });
let debugClock = 0;
const debugRay = new THREE.Raycaster(), debugPoint = new THREE.Vector3();
function updateDebug() {
  if (!debugBox || !P.ready || performance.now() < debugClock) return;
  debugClock = performance.now() + 500;
  const p = P.obj.position;
  debugRay.set(debugPoint.set(p.x,p.y+3,p.z), DOWN); debugRay.far = 50;
  const hit = debugRay.intersectObjects(P.rayTargets, false)[0];
  let nearest = Infinity;
  for (const h of P.hazards) if (h.obj) nearest = Math.min(nearest,h.obj.getWorldPosition(new THREE.Vector3()).distanceTo(p));
  debugBox.textContent = 'Pos: '+p.toArray().map(x=>x.toFixed(1)).join(', ') +
    '\nGround: '+terrainHeightAt(p.x,p.z).toFixed(1)+'  ray: '+(hit ? hit.point.y.toFixed(1)+' '+hit.object.parent.name : 'none')+
    '\nTargets: '+P.rayTargets.length+' grounded: '+P.grounded+' water: '+waterY+
    '\nHazard: '+nearest.toFixed(1)+' health: '+P.health;
}
function tick() {
  requestAnimationFrame(tick);
  const frameDt = Math.min(clock.getDelta(), 0.05);
  const substeps = Math.min(120, Math.max(SIM_STEPS, SIM_DT > 0 ? Math.ceil(frameDt / SIM_DT) : 1));
  const dt = frameDt / substeps;
  frameCount++;
  window.__frames = frameCount;
  if (!paused && !menuOpen && !winOpen) for (let i = 0; i < substeps; i++) stepSim(dt);
  updateDebug();
  updateSceneShadows();
  renderer.render(scene, camera);
  if (frameCount === 1) window.__firstFrame = true;
}

loadScene().then(() => {
  window.__dbg = { THREE, scene, camera, root, renderer, objs, P, animators, stats, sc, enemies, bullets, terrainHeightAt, waterMats, platforms, springs, pickups, shots, shotState, SHOT_TYPES, grapple, explosions, tryShoot, respawnPlayer, showMsg, stepSim, updatePlatforms, setupSprings, setPaused, setMenuOpen, get paused() { return paused; }, get menuOpen() { return menuOpen; }, get winOpen() { return winOpen; }, get skybox() { return skybox; }, get terrainMesh() { return terrainMesh; } };
  window.__ready = { ...stats, player: !!P.ready, hazards: P.hazards.length, rayTargets: P.rayTargets.length, enemies: enemies.length, terrain: !!terrainMesh, sky: !!skybox, platforms: platforms.length, springs: springs.length, pickups: pickups.length, shots: shots.length };
  updateHud();
  // resumo de depuração no HUD (útil para diagnóstico no navegador)
  console.log('[MUA2] pronto', window.__ready);
}).catch(e => {
  hud.textContent = 'Erro: ' + e;
  hud.classList.add('error');
  console.error(e);
  window.__ready = { error: String(e) };
});
tick();
