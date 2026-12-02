/**
 * The practice page's WORLD: the frozen arena plus the identical warm toy
 * environment the match client renders (game/main.ts).
 *
 * This is a deliberate copy, not a shared module: game/main.ts is frozen for
 * this change, and the practice page is the one place allowed to diverge. The
 * environment numbers (sky gradient, fog range, light tint/direction, prop
 * spots) are ported 1:1 from that file so a drill and a match look like the
 * same product. Nothing here uses Math.random — the prop scatter is a
 * fixed-seed LCG, identical on every load.
 */
import * as THREE from 'three';
import { buildArena, ARENA, ARENA_COLLIDERS } from '../game/Arena';

/** Warm toy palette (matches Arena.ts's blockout art direction): the horizon
 *  band is the fog colour and the clear colour, so geometry at distance melts
 *  seamlessly into the sky dome. */
const SKY_HORIZON = 0xffd7a8;
const SUN_TINT = 0xfff3e0;

/** Sun direction (world units, not normalised — matches the key light below and
 *  the soft glow baked into the sky gradient, so shading and sky agree). */
const SUN_DIR = new THREE.Vector3(5, 10, 3);

/**
 * Sky: a large gradient dome on layer 0. `scene.background` is deliberately NOT
 * used — the renderer re-applies a background on EVERY render() call, which
 * would wipe the world pass when the view-model camera renders second in the
 * two-pass pipeline. The dome only exists in pass 1, and the clear colour (the
 * horizon band) covers anything the dome misses.
 */
function skyGradient(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#ffe9c7'); // zenith
  grad.addColorStop(0.42, '#ffe6c8');
  grad.addColorStop(0.5, '#ffd7a8'); // horizon band — matches the fog
  grad.addColorStop(0.62, '#ffcf94');
  grad.addColorStop(1.0, '#ffc48c');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 512);
  // Soft sun glow on the sun's side, at the horizon line. SphereGeometry maps
  // u = 0.25 + azimuth/(2π) (+Z = 0.25, +X = 0.5, -Z = 0.75), so the glow lands
  // in the same direction as SUN_DIR — turn toward the sun and you see it.
  const u = (0.25 + Math.atan2(SUN_DIR.x, SUN_DIR.z) / (Math.PI * 2)) * 64;
  const glow = g.createRadialGradient(u, 256, 4, u, 256, 96);
  glow.addColorStop(0, 'rgba(255,251,236,.85)');
  glow.addColorStop(1, 'rgba(255,251,236,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** True when (x,z) would sit inside a solid collider or on a spawn point. */
function blocked(x: number, z: number, r: number): boolean {
  for (const c of ARENA_COLLIDERS) {
    if (x > c.min[0] - r && x < c.max[0] + r && z > c.min[2] - r && z < c.max[2] + r) return true;
  }
  for (const [sx, , sz] of ARENA.SPAWNS) {
    if (Math.hypot(x - sx, z - sz) < r) return true;
  }
  return false;
}

/** Shared decoration geometry + materials (built once). */
const decoGeo = {
  cone: new THREE.ConeGeometry(0.8, 1.6, 12),
  ball: new THREE.SphereGeometry(0.9, 16, 12),
  rock: new THREE.IcosahedronGeometry(0.9, 0),
  hoop: new THREE.TorusGeometry(0.62, 0.09, 8, 18),
  crate: new THREE.BoxGeometry(1, 1, 1),
};
const decoMat = [
  new THREE.MeshStandardMaterial({ color: 0xff5a52, roughness: 0.6 }),
  new THREE.MeshStandardMaterial({ color: 0xffe9c7, roughness: 0.6 }),
  new THREE.MeshStandardMaterial({ color: 0xffc63f, roughness: 0.65 }),
];

type DecoKind = keyof typeof decoGeo;
/** FIXED prop list — no Math.random, identical every load. */
const PROP_SPOTS: Array<[DecoKind, number, number, number, number, number]> = [
  ['cone', -13, 13, 1.15, 0.5, 0],
  ['ball', 13, -13, 1.1, 0, 1],
  ['rock', 1.2, -17.5, 1.0, 0, 0],
  ['crate', -16.5, -8, 1.6, 0.4, 2],
  ['crate', -16.0, -6.8, 0.9, 0.2, 2],
  ['hoop', 17.4, 4, 1.3, 0.3, 0],
  ['cone', -9.5, 17.2, 0.9, 0, 1],
  ['ball', 17.2, 9.5, 0.8, 0, 0],
  ['rock', 12.5, 12.5, 0.75, 0, 2],
  ['crate', 5.5, 16.8, 1.1, -0.3, 1],
  ['hoop', -17.2, -2, 1.1, -0.2, 1],
  ['cone', 8, -16.8, 1.0, 0.7, 0],
  ['ball', -12.5, -12.5, 0.95, 0, 1],
  ['rock', 16.5, -4, 0.8, 0, 0],
  ['crate', -8, 16.9, 0.8, 0.5, 2],
  ['hoop', 2.5, -17.0, 1.2, 0, 0],
];

function buildProps(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'decor-props';
  for (const [kind, x, z, s, ry, mi] of PROP_SPOTS) {
    if (blocked(x, z, 0.75 + s * 0.5)) continue; // never inside a collider
    const m = new THREE.Mesh(decoGeo[kind], decoMat[mi] ?? decoMat[0]);
    m.position.set(x, 0, z);
    m.rotation.y = ry;
    if (kind === 'cone') m.position.y = 0.8 * s;
    else if (kind === 'ball' || kind === 'rock') m.position.y = 0.9 * s;
    else if (kind === 'hoop') m.position.y = 0.62 * s;
    else m.scale.set(1.2 * s, 0.6 * s, 1.2 * s);
    g.add(m);
  }
  return g;
}

/** Ground detail: a 5-unit inset grid + scattered pebbles (one instanced draw)
 *  so speed and distance read at a glance. */
function buildGroundDetail(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'decor-ground';

  const pts: number[] = [];
  const step = 5;
  const half = ARENA.HALF - 0.5;
  for (let i = -half; i <= half + 1e-6; i += step) {
    pts.push(i, 0, -half, i, 0, half, -half, 0, i, half, 0, i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const grid = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0x1a1410, transparent: true, opacity: 0.1,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  grid.position.y = 0.012;
  g.add(grid);

  const COUNT = 96;
  const mesh = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(0.075, 0),
    new THREE.MeshStandardMaterial({ color: 0x241c17, roughness: 0.9 }),
    COUNT,
  );
  // Deterministic scatter: a fixed-seed LCG, never Math.random.
  let seed = 0x5eed;
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  let i = 0;
  for (let n = 0; n < COUNT * 4 && i < COUNT; n++) {
    const x = (rnd() * 2 - 1) * (ARENA.HALF - 1.2);
    const z = (rnd() * 2 - 1) * (ARENA.HALF - 1.2);
    if (blocked(x, z, 0.5)) continue;
    const k = 0.6 + rnd() * 0.9;
    e.set(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI);
    q.setFromEuler(e);
    v.set(x, 0.04 * k, z);
    sc.set(k, k, k);
    mesh.setMatrixAt(i++, m4.compose(v, q, sc));
  }
  mesh.count = i;
  mesh.instanceMatrix.needsUpdate = true;
  g.add(mesh);
  return g;
}

/** Add the environment (sky, fog, lights, arena, decoration) to `scene`. */
export function buildEnvironment(scene: THREE.Scene): void {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(220, 32, 16),
    new THREE.MeshBasicMaterial({
      map: skyGradient(), side: THREE.BackSide, fog: false, depthWrite: false,
    }),
  );
  sky.name = 'sky';
  sky.renderOrder = -1; // painted first; the world draws over it
  scene.add(sky);

  scene.background = null;
  // Warm depth haze: the far walls melt into the horizon without flattening the
  // play space (the arena is 40 units across).
  scene.fog = new THREE.Fog(SKY_HORIZON, 22, 78);

  // Lighting: one warm sun key + hemisphere fill. The key sits along SUN_DIR so
  // the shading matches the sky glow.
  scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
  const key = new THREE.DirectionalLight(SUN_TINT, 1.35);
  key.position.copy(SUN_DIR);
  scene.add(key);

  // The frozen arena blockout (walls, crates, central platform, props).
  scene.add(buildArena());

  scene.add(buildProps(), buildGroundDetail());
}