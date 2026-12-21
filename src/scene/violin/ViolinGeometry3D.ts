import * as THREE from 'three';
import type {
  ManualViolinNote,
  ViolinNotePlan,
  ViolinStringIndex,
  ViolinStringName,
  ViolinVisualizerSettings,
} from '../../types/violin';

/** Open violin string MIDI pitches: G3, D4, A4, E5. */
export const VIOLIN_OPEN_MIDI: readonly [number, number, number, number] = [55, 62, 69, 76];
export const VIOLIN_STRING_NAMES: readonly [
  ViolinStringName,
  ViolinStringName,
  ViolinStringName,
  ViolinStringName,
] = ['G', 'D', 'A', 'E'];

/** Distinct jewel-toned string palette for G, D, A, E. */
export const VIOLIN_STRING_COLORS: readonly [number, number, number, number] = [
  0xf59e0b, // G: warm amber gold
  0x10b981, // D: emerald teal
  0x38bdf8, // A: sapphire sky
  0xc084fc, // E: luminous violet
];

export const VIOLIN_STRING_HEX: readonly [string, string, string, string] = [
  '#f59e0b',
  '#10b981',
  '#38bdf8',
  '#c084fc',
];

/**
 * Physical 4/4 violin coordinate constants (1 world unit = 10 cm).
 * Scroll points toward -Z; tailpiece/chinrest toward +Z;
 * strings G -> D -> A -> E run left (-X) to right (+X); top plate faces +Y.
 */
export const BODY_TOP_Z = -0.92;
export const BODY_BOTTOM_Z = 2.64;
export const NUT_Z = -2.25;
export const SCALE_LENGTH = 3.28; // 32.8 cm vibrating string length
export const BRIDGE_Z = NUT_Z + SCALE_LENGTH; // +1.03
export const FINGERBOARD_END_Z = 0.45; // 27.0 cm fingerboard length
export const BOW_CONTACT_Z = 0.76; // sweet spot between fingerboard end & bridge
export const TAILPIECE_TOP_Z = 1.58;
export const TAILPIECE_BOTTOM_Z = 2.50;

export const STRING_NUT_X: readonly [number, number, number, number] = [
  -0.0825, -0.0275, 0.0275, 0.0825,
];
export const STRING_NUT_Y: readonly [number, number, number, number] = [
  0.272, 0.282, 0.282, 0.272,
];

export const STRING_BRIDGE_X: readonly [number, number, number, number] = [
  -0.171, -0.057, 0.057, 0.171,
];
export const STRING_BRIDGE_Y: readonly [number, number, number, number] = [
  0.602, 0.646, 0.650, 0.606,
];

export const STRING_TAIL_X: readonly [number, number, number, number] = [
  -0.102, -0.034, 0.034, 0.102,
];
export const STRING_TAIL_Y: readonly [number, number, number, number] = [
  0.420, 0.432, 0.432, 0.420,
];

/** String tilt angles (radians around Z) matching the arched bridge tangents for G, D, A, E. */
const STRING_BOW_TILT_ANGLES: readonly [number, number, number, number] = [
  0.34, // G: frog (+X) high, tip (-X) low
  0.11, // D: slight upward tilt toward frog
  -0.11, // A: slight downward tilt toward frog
  -0.34, // E: frog (+X) low, tip (-X) high
];

/** Approximate first-finger semitone offset for left-hand positions 1..7. */
const POSITION_BASE_SEMITONES: readonly number[] = [2, 4, 5, 7, 9, 10, 12];

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Exact logarithmic pitch spacing from nut to bridge: L * (1 - 2^(-n/12)). */
export function getSemitoneZ(semitoneOffset: number): number {
  const n = Math.max(0, semitoneOffset);
  return NUT_Z + SCALE_LENGTH * (1 - Math.pow(2, -n / 12));
}

/** Inverse logarithmic mapping from world Z along fingerboard to semitone offset. */
export function getZToSemitone(z: number): number {
  const t = clamp((z - NUT_Z) / SCALE_LENGTH, 0, 0.88);
  return -12 * Math.log2(1 - t);
}

/** Interpolate exact 3D point on a vibrating string for normalized t in [0..1] (0=nut, 1=bridge). */
export function getStringPointAtT(
  stringIndex: ViolinStringIndex,
  t: number,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const u = clamp(t, 0, 1);
  const x = STRING_NUT_X[stringIndex] + (STRING_BRIDGE_X[stringIndex] - STRING_NUT_X[stringIndex]) * u;
  const y = STRING_NUT_Y[stringIndex] + (STRING_BRIDGE_Y[stringIndex] - STRING_NUT_Y[stringIndex]) * u;
  const z = NUT_Z + SCALE_LENGTH * u;
  return out.set(x, y, z);
}

/** Exact 3D point on a string at a given world Z between nut and bridge. */
export function getStringPointAtZ(
  stringIndex: ViolinStringIndex,
  z: number,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  return getStringPointAtT(stringIndex, (z - NUT_Z) / SCALE_LENGTH, out);
}

/** Exact 3D point on a string at a given semitone offset above the open string. */
export function getStringPointAtSemitone(
  stringIndex: ViolinStringIndex,
  semitoneOffset: number,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const t = 1 - Math.pow(2, -Math.max(0, semitoneOffset) / 12);
  return getStringPointAtT(stringIndex, t, out);
}

/** Bow plane tilt angle (radians around Z) supporting fractional indices for double stops. */
export function getStringBowTiltAngle(stringIndexFloat: number): number {
  const clamped = clamp(stringIndexFloat, 0, 3);
  const lo = Math.floor(clamped);
  const hi = Math.min(3, lo + 1);
  const frac = clamped - lo;
  return STRING_BOW_TILT_ANGLES[lo] + (STRING_BOW_TILT_ANGLES[hi] - STRING_BOW_TILT_ANGLES[lo]) * frac;
}

/** Semitone range [start, end] spanned by left-hand position (1..7). */
export function getPositionSemitoneRange(position: number): [number, number] {
  const idx = clamp(Math.round(position) - 1, 0, POSITION_BASE_SEMITONES.length - 1);
  const base = POSITION_BASE_SEMITONES[idx];
  return [Math.max(0.5, base - 0.55), base + 5.3];
}

const RIB_HALF_H = 0.155;

/** Smooth C1 Stradivari violin outline half-width at normalized body coordinate u in [0..1]. */
function violinBodyHalfWidth(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  const endCap = Math.pow(Math.sin(Math.PI * u), 0.45);
  const upper = 0.12 * Math.exp(-Math.pow((u - 0.21) / 0.16, 2));
  const lower = 0.18 * Math.exp(-Math.pow((u - 0.75) / 0.19, 2));
  const waistDip = 0.42 * Math.exp(-Math.pow((u - 0.45) / 0.105, 2));
  const upperCorner = 0.045 * Math.exp(-Math.pow((u - 0.34) / 0.022, 2));
  const lowerCorner = 0.055 * Math.exp(-Math.pow((u - 0.56) / 0.024, 2));
  const base = 0.86 + 0.24 * u + upper + lower - waistDip + upperCorner + lowerCorner;
  return base * endCap;
}

/** Exact spruce top-plate surface Y at any world (x, z) over the body. */
function topPlateSurfaceY(x: number, z: number): number {
  const bodyLen = BODY_BOTTOM_Z - BODY_TOP_Z;
  const u = clamp((z - BODY_TOP_Z) / bodyLen, 0.001, 0.999);
  const hw = Math.max(0.001, violinBodyHalfWidth(u));
  const s = clamp(x / hw, -1, 1);
  const zArchSoft = Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.72);
  const r2 = s * s;
  const xArch = Math.max(0, 1 - r2) * (1 - 0.18 * r2);
  const archHeight = 0.165 * zArchSoft * xArch;
  const edgeLip = 0.014 * Math.exp(-Math.pow((Math.abs(s) - 0.94) / 0.07, 2));
  return RIB_HALF_H + archHeight + edgeLip;
}

/** Create procedural Cremona amber spruce top-plate texture. */
function createSpruceTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Rich Cremona honey-amber radial varnish base
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.52, w * 0.08, w * 0.5, h * 0.52, h * 0.54);
  grad.addColorStop(0.0, '#e39b43');
  grad.addColorStop(0.38, '#c86d24');
  grad.addColorStop(0.72, '#994312');
  grad.addColorStop(1.0, '#5e2307');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Fine vertical spruce annual growth rings (tighter near center bookmatch seam)
  for (let x = 0; x < w; x += 2) {
    const distCenter = Math.abs(x - w * 0.5) / (w * 0.5);
    const freq = 0.55 + distCenter * 0.35;
    const wave = Math.sin(x * freq + Math.sin(x * 0.07) * 1.4);
    const alpha = 0.05 + 0.08 * (wave * 0.5 + 0.5);
    ctx.fillStyle = wave > 0 ? `rgba(74, 28, 6, ${alpha})` : `rgba(255, 206, 128, ${alpha * 0.55})`;
    ctx.fillRect(x, 0, 1.5, h);
  }

  // Subtle horizontal medullary silk rays
  for (let y = 0; y < h; y += 6) {
    const alpha = 0.02 + 0.025 * Math.sin(y * 0.13);
    ctx.fillStyle = `rgba(255, 224, 168, ${Math.max(0, alpha)})`;
    ctx.fillRect(0, y, w, 2);
  }

  // Subtle bookmatch center seam
  ctx.fillStyle = 'rgba(62, 22, 5, 0.18)';
  ctx.fillRect(w * 0.5 - 1, 0, 2, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Create procedural flamed tiger-stripe maple texture for back, ribs, neck, bridge. */
function createFlamedMapleTexture(maxAnisotropy: number, lightTone = false): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const baseGrad = ctx.createLinearGradient(0, 0, w, h);
  if (lightTone) {
    baseGrad.addColorStop(0, '#e8c48d');
    baseGrad.addColorStop(0.5, '#d8aa6d');
    baseGrad.addColorStop(1, '#c59254');
  } else {
    baseGrad.addColorStop(0, '#8f3f13');
    baseGrad.addColorStop(0.5, '#b85c1f');
    baseGrad.addColorStop(1, '#7a310d');
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  // Horizontal chevron tiger-stripe flame curl
  for (let y = 0; y < h; y += 2) {
    const chevron = Math.sin(y * 0.19) * 0.5 + 0.5;
    const band = Math.pow(chevron, 1.8);
    if (lightTone) {
      ctx.fillStyle = `rgba(145, 92, 38, ${0.06 + band * 0.11})`;
    } else {
      ctx.fillStyle =
        band > 0.5
          ? `rgba(248, 178, 86, ${(band - 0.5) * 0.34})`
          : `rgba(54, 18, 4, ${(0.5 - band) * 0.38})`;
    }
    ctx.fillRect(0, y, w, 2);
  }

  // Fine vertical grain pores
  for (let x = 0; x < w; x += 3) {
    ctx.fillStyle = lightTone ? 'rgba(92, 56, 22, 0.05)' : 'rgba(42, 14, 3, 0.06)';
    ctx.fillRect(x, 0, 1, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Create satin ebony texture with subtle micro-grain. */
function createEbonyTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#141519';
  ctx.fillRect(0, 0, w, h);

  for (let x = 0; x < w; x += 2) {
    const v = 16 + Math.floor(8 * (Math.sin(x * 0.43) * 0.5 + 0.5));
    ctx.fillStyle = `rgba(${v + 12}, ${v + 14}, ${v + 20}, 0.28)`;
    ctx.fillRect(x, 0, 1, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Create crisp circular badge CanvasTexture (used for finger numbers 0..4 and string labels G/D/A/E). */
function createBadgeTexture(
  label: string,
  accentHex: string,
  bgHex: string,
  textHex = '#ffffff',
): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);

  // Outer glow ring
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.44, 0, Math.PI * 2);
  ctx.fillStyle = bgHex;
  ctx.fill();
  ctx.lineWidth = 7;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Text
  ctx.fillStyle = textHex;
  ctx.font = '700 66px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, size / 2, size / 2 + 3);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Create subtle position numeral texture ("Pos I" .. "Pos VII"). */
function createPositionBadgeTexture(position: number): THREE.CanvasTexture {
  const romans = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  const text = `Pos ${romans[clamp(position - 1, 0, 6)]}`;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 256, 96);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
  ctx.lineWidth = 4;
  const r = 24;
  ctx.beginPath();
  ctx.moveTo(16 + r, 14);
  ctx.lineTo(240 - r, 14);
  ctx.quadraticCurveTo(240, 14, 240, 14 + r);
  ctx.lineTo(240, 82 - r);
  ctx.quadraticCurveTo(240, 82, 240 - r, 82);
  ctx.lineTo(16 + r, 82);
  ctx.quadraticCurveTo(16, 82, 16, 82 - r);
  ctx.lineTo(16, 14 + r);
  ctx.quadraticCurveTo(16, 14, 16 + r, 14);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fde68a';
  ctx.font = '700 40px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface FingerMarkerSlot {
  group: THREE.Group;
  padMesh: THREE.Mesh;
  padMat: THREE.MeshStandardMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  badgeSprite: THREE.Sprite;
  badgeMat: THREE.SpriteMaterial;
  lastBadgeKey: string;
}

interface StringVisual {
  stringIndex: ViolinStringIndex;
  vibratingMesh: THREE.Mesh;
  vibratingGeom: THREE.BufferGeometry;
  basePositions: Float32Array;
  material: THREE.MeshStandardMaterial;
  tailMesh: THREE.Mesh;
  pegMesh: THREE.Mesh;
  baseRadius: number;
  energy: number;
  stopT: number;
  vibPhase: number;
}

const STRING_SEGMENTS = 48;
const STRING_RADIAL_SEGS = 6;
const FINGER_POOL_SIZE = 8;

export class ViolinGeometry3D {
  public readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly strings: StringVisual[] = [];
  private readonly interactiveMeshes: THREE.Object3D[] = [];
  private readonly stringLabelGroup = new THREE.Group();
  private readonly fingerMarkersGroup = new THREE.Group();
  private readonly fingerSlots: FingerMarkerSlot[] = [];
  private readonly openNutRings: THREE.Mesh[] = [];
  private readonly openNutRingMats: THREE.MeshBasicMaterial[] = [];
  private readonly badgeTextures = new Map<string, THREE.CanvasTexture>();

  // Position 1..7 guide band
  private readonly positionGuideGroup = new THREE.Group();
  private readonly positionBandMesh: THREE.Mesh;
  private readonly positionBandMat: THREE.MeshBasicMaterial;
  private readonly positionLabelSprite: THREE.Sprite;
  private readonly positionLabelMat: THREE.SpriteMaterial;
  private readonly positionTextures: THREE.CanvasTexture[] = [];
  private currentGuideZ = -1.65;
  private currentGuideLen = 0.85;
  private currentGuideOpacity = 0;
  private lastPositionDisplayed = 1;

  // Theme-sensitive materials
  private readonly spruceMat: THREE.MeshPhysicalMaterial;
  private readonly mapleMat: THREE.MeshPhysicalMaterial;
  private readonly ebonyMat: THREE.MeshStandardMaterial;

  constructor(maxAnisotropy = 4) {
    this.group.name = 'ViolinGeometry3D';

    const spruceTex = this.trackTex(createSpruceTexture(maxAnisotropy));
    const mapleTex = this.trackTex(createFlamedMapleTexture(maxAnisotropy, false));
    const lightMapleTex = this.trackTex(createFlamedMapleTexture(maxAnisotropy, true));
    const ebonyTex = this.trackTex(createEbonyTexture(maxAnisotropy));

    this.spruceMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        map: spruceTex,
        roughness: 0.24,
        metalness: 0.04,
        clearcoat: 0.88,
        clearcoatRoughness: 0.14,
        reflectivity: 0.72,
      }),
    );

    this.mapleMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        map: mapleTex,
        roughness: 0.26,
        metalness: 0.04,
        clearcoat: 0.84,
        clearcoatRoughness: 0.16,
      }),
    );

    const neckMapleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: lightMapleTex,
        roughness: 0.42,
        metalness: 0.02,
      }),
    );

    this.ebonyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: ebonyTex,
        roughness: 0.34,
        metalness: 0.08,
      }),
    );

    const bridgeMapleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: lightMapleTex,
        color: 0xf4ddb7,
        roughness: 0.56,
        metalness: 0.02,
      }),
    );

    const chromeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdbe2ea,
        roughness: 0.22,
        metalness: 0.92,
      }),
    );

    const goldMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6b85c,
        roughness: 0.26,
        metalness: 0.88,
      }),
    );

    // 1. Body: arched spruce top, arched maple back, ribs, purfling, f-holes
    this.buildBody(this.spruceMat, this.mapleMat, this.ebonyMat);

    // 2. Neck, pegbox, sculpted spiral scroll, 4 ebony tuning pegs
    this.buildNeckAndScroll(neckMapleMat, this.ebonyMat, goldMat);

    // 3. Ebony fingerboard + nut + interactive hit plane
    this.buildFingerboard(this.ebonyMat);

    // 4. Carved maple bridge
    this.buildBridge(bridgeMapleMat);

    // 5. Ebony tailpiece, 4 fine tuners, saddle, endbutton, chinrest
    this.buildTailpieceAndChinrest(this.ebonyMat, goldMat, chromeMat);

    // 6. Four gauged metallic strings with dynamic standing-wave geometry
    this.buildStrings();

    // 7. String labels (G, D, A, E) near nut/fingerboard
    this.buildStringLabels();

    // 8. Position 1..7 subtle guide band
    for (let p = 1; p <= 7; p++) {
      this.positionTextures.push(this.trackTex(createPositionBadgeTexture(p)));
    }
    const bandGeo = this.trackGeo(new THREE.PlaneGeometry(0.42, 1.0));
    bandGeo.rotateX(-Math.PI / 2);
    this.positionBandMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.positionBandMesh = new THREE.Mesh(bandGeo, this.positionBandMat);
    this.positionBandMesh.renderOrder = 3;
    this.positionGuideGroup.add(this.positionBandMesh);

    this.positionLabelMat = this.trackMat(
      new THREE.SpriteMaterial({
        map: this.positionTextures[0],
        transparent: true,
        opacity: 0.9,
        depthTest: false,
      }),
    );
    this.positionLabelSprite = new THREE.Sprite(this.positionLabelMat);
    this.positionLabelSprite.scale.set(0.46, 0.175, 1);
    this.positionLabelSprite.renderOrder = 10;
    this.positionGuideGroup.add(this.positionLabelSprite);
    this.group.add(this.positionGuideGroup);

    // 9. Finger press markers pool + open-string nut rings
    this.buildFingerMarkerPool();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private buildBody(
    spruceMat: THREE.Material,
    mapleMat: THREE.Material,
    ebonyMat: THREE.Material,
  ): void {
    const bodyGroup = new THREE.Group();
    bodyGroup.name = 'ViolinBody';

    const ribHalfH = RIB_HALF_H;
    const zSteps = 120;
    const xSteps = 32;
    const bodyLen = BODY_BOTTOM_Z - BODY_TOP_Z;

    // Build arched top plate & arched back plate as smooth parametric surfaces
    const buildPlateGeometry = (isTop: boolean): THREE.BufferGeometry => {
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];

      for (let iz = 0; iz <= zSteps; iz++) {
        const u = iz / zSteps;
        const z = BODY_TOP_Z + u * bodyLen;
        const hw = violinBodyHalfWidth(u);
        // Longitudinal arch profile (peaks near bridge/waist)
        const zArch = Math.sin(Math.PI * u);
        const zArchSoft = Math.pow(Math.max(0, zArch), 0.72);

        for (let ix = 0; ix <= xSteps; ix++) {
          const s = (ix / xSteps) * 2 - 1; // -1 .. +1
          const x = s * hw;
          // Cross-section recurve (fluting near edge, proud crown in center)
          const r2 = s * s;
          const xArch = Math.max(0, 1 - r2) * (1 - 0.18 * r2);
          const archHeight = (isTop ? 0.165 : 0.155) * zArchSoft * xArch;
          const edgeLip = 0.014 * Math.exp(-Math.pow((Math.abs(s) - 0.94) / 0.07, 2));
          const y = isTop
            ? ribHalfH + archHeight + edgeLip
            : -ribHalfH - archHeight - edgeLip;

          positions.push(x, y, z);
          uvs.push(0.5 + x / 2.2, u);
        }
      }

      const row = xSteps + 1;
      for (let iz = 0; iz < zSteps; iz++) {
        for (let ix = 0; ix < xSteps; ix++) {
          const a = iz * row + ix;
          const b = a + 1;
          const c = a + row;
          const d = c + 1;
          if (isTop) {
            indices.push(a, c, b, b, c, d);
          } else {
            indices.push(a, b, c, b, d, c);
          }
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return this.trackGeo(geo);
    };

    const topPlate = new THREE.Mesh(buildPlateGeometry(true), spruceMat);
    topPlate.castShadow = true;
    topPlate.receiveShadow = true;
    bodyGroup.add(topPlate);

    const backPlate = new THREE.Mesh(buildPlateGeometry(false), mapleMat);
    backPlate.castShadow = true;
    backPlate.receiveShadow = true;
    bodyGroup.add(backPlate);

    // Build side ribs (connecting top and bottom edges around full perimeter, outward normals)
    const buildRibsGeometry = (): THREE.BufferGeometry => {
      const contour: Array<{ x: number; z: number }> = [];
      const steps = 128;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        contour.push({ x: violinBodyHalfWidth(u) * 0.985, z: BODY_TOP_Z + u * bodyLen });
      }
      for (let i = steps - 1; i >= 1; i--) {
        const u = i / steps;
        contour.push({ x: -violinBodyHalfWidth(u) * 0.985, z: BODY_TOP_Z + u * bodyLen });
      }

      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      const n = contour.length;

      for (let i = 0; i <= n; i++) {
        const pt = contour[i % n];
        positions.push(pt.x, ribHalfH + 0.005, pt.z);
        positions.push(pt.x, -ribHalfH - 0.005, pt.z);
        const uCoord = (i / n) * 4;
        uvs.push(uCoord, 1, uCoord, 0);
      }

      for (let i = 0; i < n; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        // Outward-facing winding (CCW viewed from outside the body)
        indices.push(a, c, b, b, c, d);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return this.trackGeo(geo);
    };

    const ribsMesh = new THREE.Mesh(buildRibsGeometry(), mapleMat);
    ribsMesh.castShadow = true;
    ribsMesh.receiveShadow = true;
    bodyGroup.add(ribsMesh);

    // Purfling inlay line strictly inset at 0.915 * hw with smooth end-cap arcs
    const purflingPts: THREE.Vector3[] = [];
    const pSteps = 96;
    const inset = 0.915;
    const uMin = 0.022;
    const uMax = 0.978;
    const pushPurfling = (x: number, z: number) => {
      purflingPts.push(new THREE.Vector3(x, topPlateSurfaceY(x, z) + 0.004, z));
    };
    for (let i = 0; i <= pSteps; i++) {
      const u = uMin + (i / pSteps) * (uMax - uMin);
      pushPurfling(violinBodyHalfWidth(u) * inset, BODY_TOP_Z + u * bodyLen);
    }
    // Smooth bottom bout closing arc strictly inside plate contour
    const botHw = violinBodyHalfWidth(uMax) * inset;
    const botZBase = BODY_TOP_Z + uMax * bodyLen;
    for (const frac of [0.6, 0.0, -0.6]) {
      const x = frac * botHw;
      const z = botZBase + (1 - frac * frac) * 0.032;
      pushPurfling(x, z);
    }
    for (let i = pSteps; i >= 0; i--) {
      const u = uMin + (i / pSteps) * (uMax - uMin);
      pushPurfling(-violinBodyHalfWidth(u) * inset, BODY_TOP_Z + u * bodyLen);
    }
    // Smooth upper bout closing arc strictly inside plate contour
    const topHw = violinBodyHalfWidth(uMin) * inset;
    const topZBase = BODY_TOP_Z + uMin * bodyLen;
    for (const frac of [-0.6, 0.0, 0.6]) {
      const x = frac * topHw;
      const z = topZBase - (1 - frac * frac) * 0.028;
      pushPurfling(x, z);
    }

    const purflingCurve = new THREE.CatmullRomCurve3(purflingPts, true, 'centripetal');
    const purflingGeo = this.trackGeo(new THREE.TubeGeometry(purflingCurve, 220, 0.006, 5, true));
    const purflingMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1b1109, roughness: 0.5, metalness: 0.05 }),
    );
    bodyGroup.add(new THREE.Mesh(purflingGeo, purflingMat));

    // Carved f-holes projected vertex-by-vertex onto the exact arched spruce dome
    const fHoleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x120804,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );

    const buildFHole = (side: -1 | 1): THREE.Group => {
      const fhGroup = new THREE.Group();
      const centerX = side * 0.425;
      const centerZ = BRIDGE_Z - 0.02;
      const yaw = side * -0.15;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      const toWorldOnDome = (lx: number, lz: number, lift = 0.0045): [number, number, number] => {
        const mx = side * lx;
        const rx = mx * cosY + lz * sinY;
        const rz = -mx * sinY + lz * cosY;
        const wx = centerX + rx;
        const wz = centerZ + rz;
        return [wx, topPlateSurfaceY(wx, wz) + lift, wz];
      };

      // Subdivided calligraphic S-curve stem ribbon conforming to the spruce arch
      const stemSegs = 28;
      const stemPos: number[] = [];
      const stemIdx: number[] = [];
      for (let i = 0; i <= stemSegs; i++) {
        const t = i / stemSegs; // 0 = upper eye (-0.34), 1 = lower eye (+0.36)
        const lz = -0.34 + t * 0.70;
        // Graceful S-curve centerline: upper curves inward, lower curves outward
        const cx = 0.028 * Math.sin(Math.PI * (t - 0.5)) - 0.012 * Math.sin(2 * Math.PI * t);
        // Authentic violin f-hole taper: slender near eyes, fuller across the central waist
        const halfW = 0.011 + 0.019 * Math.sin(Math.PI * t);
        const [lx1, ly1, lz1] = toWorldOnDome(cx - halfW, lz);
        const [lx2, ly2, lz2] = toWorldOnDome(cx + halfW, lz);
        stemPos.push(lx1, ly1, lz1, lx2, ly2, lz2);
      }
      for (let i = 0; i < stemSegs; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        stemIdx.push(a, c, b, b, c, d);
      }
      const stemGeo = this.trackGeo(new THREE.BufferGeometry());
      stemGeo.setAttribute('position', new THREE.Float32BufferAttribute(stemPos, 3));
      stemGeo.setIndex(stemIdx);
      stemGeo.computeVertexNormals();
      fhGroup.add(new THREE.Mesh(stemGeo, fHoleMat));

      // Helper to project a circular f-hole eye cleanly onto the spruce arch
      const buildProjectedDisk = (cx: number, cz: number, radius: number, segs: number): THREE.Mesh => {
        const pos: number[] = [];
        const idx: number[] = [];
        const [cwx, cwy, cwz] = toWorldOnDome(cx, cz, 0.005);
        pos.push(cwx, cwy, cwz);
        for (let i = 0; i <= segs; i++) {
          const ang = (i / segs) * Math.PI * 2;
          const [wx, wy, wz] = toWorldOnDome(
            cx + Math.cos(ang) * radius,
            cz + Math.sin(ang) * radius,
            0.005,
          );
          pos.push(wx, wy, wz);
        }
        for (let i = 1; i <= segs; i++) {
          idx.push(0, i + 1, i);
        }
        const geo = this.trackGeo(new THREE.BufferGeometry());
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        return new THREE.Mesh(geo, fHoleMat);
      };

      // Upper and lower circular eyes
      fhGroup.add(buildProjectedDisk(-0.024, -0.34, 0.036, 18));
      fhGroup.add(buildProjectedDisk(0.022, 0.36, 0.050, 20));

      // Inner bridge-alignment nick projected onto the dome
      const nickPos: number[] = [];
      const [n0x, n0y, n0z] = toWorldOnDome(-0.044, -0.008, 0.005);
      const [n1x, n1y, n1z] = toWorldOnDome(0.002, -0.008, 0.005);
      const [n2x, n2y, n2z] = toWorldOnDome(-0.044, 0.008, 0.005);
      const [n3x, n3y, n3z] = toWorldOnDome(0.002, 0.008, 0.005);
      nickPos.push(n0x, n0y, n0z, n1x, n1y, n1z, n2x, n2y, n2z, n3x, n3y, n3z);
      const nickGeo = this.trackGeo(new THREE.BufferGeometry());
      nickGeo.setAttribute('position', new THREE.Float32BufferAttribute(nickPos, 3));
      nickGeo.setIndex([0, 2, 1, 1, 2, 3]);
      nickGeo.computeVertexNormals();
      fhGroup.add(new THREE.Mesh(nickGeo, fHoleMat));

      return fhGroup;
    };

    bodyGroup.add(buildFHole(-1), buildFHole(1));

    // Subtle ebony button / neck-root collar
    const buttonGeo = this.trackGeo(new THREE.CylinderGeometry(0.095, 0.11, 0.05, 16));
    const buttonMesh = new THREE.Mesh(buttonGeo, ebonyMat);
    buttonMesh.position.set(0, -0.14, BODY_TOP_Z + 0.02);
    bodyGroup.add(buttonMesh);

    this.group.add(bodyGroup);
  }

  private buildNeckAndScroll(
    neckMapleMat: THREE.Material,
    ebonyMat: THREE.Material,
    goldMat: THREE.Material,
  ): void {
    const neckGroup = new THREE.Group();
    neckGroup.name = 'ViolinNeckScroll';

    // Neck shaft from body root (z=-0.92) to nut (z=-2.25)
    const neckLen = Math.abs(NUT_Z - BODY_TOP_Z);
    const neckGeo = this.trackGeo(new THREE.CylinderGeometry(0.105, 0.132, neckLen, 16));
    neckGeo.rotateX(Math.PI / 2);
    neckGeo.scale(1.0, 0.78, 1.0);
    const neckMesh = new THREE.Mesh(neckGeo, neckMapleMat);
    neckMesh.position.set(0, 0.165, (BODY_TOP_Z + NUT_Z) * 0.5);
    neckMesh.rotation.x = 0.06;
    neckMesh.castShadow = true;
    neckGroup.add(neckMesh);

    // Sculpted neck heel joining body
    const heelGeo = this.trackGeo(new THREE.CylinderGeometry(0.11, 0.16, 0.34, 16));
    const heelMesh = new THREE.Mesh(heelGeo, neckMapleMat);
    heelMesh.position.set(0, 0.03, BODY_TOP_Z - 0.03);
    heelMesh.rotation.x = 0.28;
    heelMesh.castShadow = true;
    neckGroup.add(heelMesh);

    // Pegbox cheeks (left and right walls angled slightly downward from nut)
    const pegboxGroup = new THREE.Group();
    pegboxGroup.position.set(0, 0.17, NUT_Z);
    pegboxGroup.rotation.x = -0.15;

    const cheekGeo = this.trackGeo(new THREE.BoxGeometry(0.032, 0.175, 0.78));
    const leftCheek = new THREE.Mesh(cheekGeo, this.mapleMat);
    leftCheek.position.set(-0.095, -0.02, -0.39);
    leftCheek.castShadow = true;
    const rightCheek = new THREE.Mesh(cheekGeo, this.mapleMat);
    rightCheek.position.set(0.095, -0.02, -0.39);
    rightCheek.castShadow = true;

    const floorGeo = this.trackGeo(new THREE.BoxGeometry(0.21, 0.035, 0.78));
    const floorMesh = new THREE.Mesh(floorGeo, this.mapleMat);
    floorMesh.position.set(0, -0.10, -0.39);

    const cavityMat = this.trackMat(new THREE.MeshStandardMaterial({ color: 0x160a05, roughness: 0.9 }));
    const cavityGeo = this.trackGeo(new THREE.BoxGeometry(0.155, 0.11, 0.74));
    const cavityMesh = new THREE.Mesh(cavityGeo, cavityMat);
    cavityMesh.position.set(0, -0.03, -0.39);

    pegboxGroup.add(leftCheek, rightCheek, floorMesh, cavityMesh);

    // Sculpted logarithmic spiral scroll at end of pegbox
    const scrollPts: THREE.Vector3[] = [];
    const turns = 1.85;
    const totalPts = 42;
    for (let i = 0; i <= totalPts; i++) {
      const t = i / totalPts;
      const angle = t * Math.PI * 2 * turns;
      const radius = 0.145 * Math.pow(0.28, t);
      const sz = -0.78 - 0.14 + Math.cos(angle) * radius;
      const sy = 0.04 + Math.sin(angle) * radius;
      scrollPts.push(new THREE.Vector3(0, sy, sz));
    }
    const scrollCurve = new THREE.CatmullRomCurve3(scrollPts);
    const scrollTubeGeo = this.trackGeo(new THREE.TubeGeometry(scrollCurve, 48, 0.068, 10, false));
    scrollTubeGeo.scale(1.55, 1.0, 1.0);
    const scrollMesh = new THREE.Mesh(scrollTubeGeo, this.mapleMat);
    scrollMesh.castShadow = true;
    pegboxGroup.add(scrollMesh);

    // Scroll eye volute bosses on left & right
    const eyeGeo = this.trackGeo(new THREE.CylinderGeometry(0.052, 0.062, 0.24, 16));
    eyeGeo.rotateZ(Math.PI / 2);
    const eyeMesh = new THREE.Mesh(eyeGeo, this.mapleMat);
    eyeMesh.position.set(0, 0.04, -0.92);
    pegboxGroup.add(eyeMesh);

    // 4 ebony tuning pegs (G, D on -X side; A, E on +X side)
    const pegConfigs: Array<{ z: number; side: -1 | 1 }> = [
      { z: -0.22, side: -1 }, // G
      { z: -0.54, side: -1 }, // D
      { z: -0.64, side: 1 }, // A
      { z: -0.34, side: 1 }, // E
    ];
    const pegShaftGeo = this.trackGeo(new THREE.CylinderGeometry(0.022, 0.028, 0.42, 12));
    pegShaftGeo.rotateZ(Math.PI / 2);
    const pegHeadGeo = this.trackGeo(new THREE.SphereGeometry(0.062, 14, 12));
    pegHeadGeo.scale(0.55, 1.35, 0.88);
    const pegCollarGeo = this.trackGeo(new THREE.TorusGeometry(0.028, 0.006, 8, 16));
    pegCollarGeo.rotateY(Math.PI / 2);

    for (const cfg of pegConfigs) {
      const peg = new THREE.Group();
      peg.position.set(0, -0.015, cfg.z);

      const shaft = new THREE.Mesh(pegShaftGeo, ebonyMat);
      shaft.position.x = cfg.side * 0.07;
      peg.add(shaft);

      const head = new THREE.Mesh(pegHeadGeo, ebonyMat);
      head.position.x = cfg.side * 0.285;
      head.castShadow = true;
      peg.add(head);

      const collar = new THREE.Mesh(pegCollarGeo, goldMat);
      collar.position.x = cfg.side * 0.14;
      peg.add(collar);

      pegboxGroup.add(peg);
    }

    neckGroup.add(pegboxGroup);
    this.group.add(neckGroup);
  }

  private buildFingerboard(ebonyMat: THREE.Material): void {
    const fbLen = FINGERBOARD_END_Z - NUT_Z;
    const zSegs = 28;
    const xSegs = 12;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const fbYTop = (u: number, s: number): number => {
      const baseTop = 0.258 + u * 0.218;
      // Subtle convex camber matching string arch
      const camber = 0.026 * (1 - s * s);
      return baseTop + camber;
    };

    const fbHalfW = (u: number): number => 0.125 + u * 0.088;

    // Top surface of curved fingerboard
    for (let iz = 0; iz <= zSegs; iz++) {
      const u = iz / zSegs;
      const z = NUT_Z + u * fbLen;
      const hw = fbHalfW(u);
      for (let ix = 0; ix <= xSegs; ix++) {
        const s = (ix / xSegs) * 2 - 1;
        positions.push(s * hw, fbYTop(u, s), z);
        uvs.push(ix / xSegs, u);
      }
    }

    const row = xSegs + 1;
    for (let iz = 0; iz < zSegs; iz++) {
      for (let ix = 0; ix < xSegs; ix++) {
        const a = iz * row + ix;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const fbTopGeo = this.trackGeo(new THREE.BufferGeometry());
    fbTopGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    fbTopGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    fbTopGeo.setIndex(indices);
    fbTopGeo.computeVertexNormals();

    const fbTopMesh = new THREE.Mesh(fbTopGeo, ebonyMat);
    fbTopMesh.castShadow = true;
    fbTopMesh.receiveShadow = true;
    this.group.add(fbTopMesh);

    // Solid tapered underside block for fingerboard thickness
    const blockShape = new THREE.Shape();
    blockShape.moveTo(-0.125, 0);
    blockShape.lineTo(0.125, 0);
    blockShape.lineTo(0.125, 0.045);
    blockShape.lineTo(-0.125, 0.045);
    blockShape.closePath();

    const fbSideGeo = this.trackGeo(new THREE.BoxGeometry(0.26, 0.048, fbLen));
    // Taper vertices to match nut -> fingerboard end width & slope
    const posAttr = fbSideGeo.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const u = clamp((vz + fbLen * 0.5) / fbLen, 0, 1);
      const hw = fbHalfW(u);
      posAttr.setX(i, (vx / 0.13) * hw);
      posAttr.setY(i, 0.258 + u * 0.218 - 0.024 + vy);
      posAttr.setZ(i, NUT_Z + u * fbLen);
    }
    fbSideGeo.computeVertexNormals();
    const fbSideMesh = new THREE.Mesh(fbSideGeo, ebonyMat);
    fbSideMesh.castShadow = true;
    this.group.add(fbSideMesh);

    // Ebony nut ridge at NUT_Z
    const nutGeo = this.trackGeo(new THREE.BoxGeometry(0.255, 0.042, 0.042));
    const nutMesh = new THREE.Mesh(nutGeo, ebonyMat);
    nutMesh.position.set(0, 0.268, NUT_Z - 0.018);
    this.group.add(nutMesh);

    // Subtle matte pitch reference dots along the edge of the fingerboard (not frets—subtle luthier ticks)
    const dotGeo = this.trackGeo(new THREE.CircleGeometry(0.0085, 10));
    dotGeo.rotateX(-Math.PI / 2);
    const dotMat = this.trackMat(
      new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.38 }),
    );
    for (const semi of [2, 5, 7, 12, 17, 19]) {
      const z = getSemitoneZ(semi);
      if (z > FINGERBOARD_END_Z - 0.04) continue;
      const u = (z - NUT_Z) / fbLen;
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.set(-fbHalfW(u) + 0.018, fbYTop(u, -0.86) + 0.002, z);
      this.group.add(dot);
    }

    // Invisible slightly-generous interactive raycast plane over the fingerboard strings
    const hitGeo = this.trackGeo(new THREE.PlaneGeometry(0.54, fbLen + 0.22));
    hitGeo.rotateX(-Math.PI / 2);
    const hitMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        visible: false,
        side: THREE.DoubleSide,
      }),
    );
    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.name = 'ViolinFingerboardHitPlane';
    hitMesh.position.set(0, 0.39, (NUT_Z + FINGERBOARD_END_Z) * 0.5);
    hitMesh.rotation.x = -Math.atan2(0.218, fbLen);
    this.group.add(hitMesh);
    this.interactiveMeshes.push(hitMesh);
  }

  private buildBridge(bridgeMapleMat: THREE.Material): void {
    // Classic carved maple bridge silhouette with arched top & two feet
    const shape = new THREE.Shape();
    shape.moveTo(-0.215, 0.0);
    shape.lineTo(-0.115, 0.0);
    shape.lineTo(-0.105, 0.048);
    shape.quadraticCurveTo(0, 0.068, 0.105, 0.048);
    shape.lineTo(0.115, 0.0);
    shape.lineTo(0.215, 0.0);
    shape.lineTo(0.205, 0.11);
    shape.quadraticCurveTo(0.235, 0.22, 0.215, 0.305);
    // Arched bridge crown matching string heights
    shape.quadraticCurveTo(0.0, 0.365, -0.215, 0.30);
    shape.quadraticCurveTo(-0.235, 0.22, -0.205, 0.11);
    shape.closePath();

    // Central heart cutout
    const heart = new THREE.Path();
    heart.absellipse(0, 0.22, 0.026, 0.032, 0, Math.PI * 2, false, 0);
    shape.holes.push(heart);

    // Left & right kidney cutouts
    const leftKidney = new THREE.Path();
    leftKidney.absellipse(-0.095, 0.155, 0.042, 0.030, 0, Math.PI * 2, false, 0);
    shape.holes.push(leftKidney);

    const rightKidney = new THREE.Path();
    rightKidney.absellipse(0.095, 0.155, 0.042, 0.030, 0, Math.PI * 2, false, 0);
    shape.holes.push(rightKidney);

    const extrudeGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(shape, {
        depth: 0.042,
        bevelEnabled: true,
        bevelThickness: 0.006,
        bevelSize: 0.005,
        bevelSegments: 2,
      }),
    );
    extrudeGeo.translate(0, 0, -0.021);

    const bridgeMesh = new THREE.Mesh(extrudeGeo, bridgeMapleMat);
    bridgeMesh.position.set(0, 0.305, BRIDGE_Z);
    bridgeMesh.castShadow = true;
    bridgeMesh.receiveShadow = true;
    this.group.add(bridgeMesh);
  }

  private buildTailpieceAndChinrest(
    ebonyMat: THREE.Material,
    goldMat: THREE.Material,
    chromeMat: THREE.Material,
  ): void {
    // Tapered ebony tailpiece
    const tpLen = TAILPIECE_BOTTOM_Z - TAILPIECE_TOP_Z;
    const tpGeo = this.trackGeo(new THREE.BoxGeometry(0.28, 0.052, tpLen));
    const pos = tpGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const u = clamp((vz + tpLen * 0.5) / tpLen, 0, 1); // 0=wide top, 1=narrow bottom
      const widthScale = 1.0 - u * 0.48;
      const archY = 0.015 * (1 - Math.pow(vx / 0.14, 2));
      pos.setX(i, vx * widthScale);
      pos.setY(i, vy + archY);
    }
    tpGeo.computeVertexNormals();

    const tpMesh = new THREE.Mesh(tpGeo, ebonyMat);
    tpMesh.position.set(0, 0.375, (TAILPIECE_TOP_Z + TAILPIECE_BOTTOM_Z) * 0.5);
    tpMesh.rotation.x = -0.11;
    tpMesh.castShadow = true;
    this.group.add(tpMesh);

    // 4 metallic fine tuners mounted along the tailpiece fret
    const screwGeo = this.trackGeo(new THREE.CylinderGeometry(0.022, 0.018, 0.048, 12));
    const headGeo = this.trackGeo(new THREE.CylinderGeometry(0.026, 0.026, 0.016, 14));
    for (let i = 0; i < 4; i++) {
      const tuner = new THREE.Group();
      tuner.position.set(STRING_TAIL_X[i], 0.425, TAILPIECE_TOP_Z + 0.08);
      tuner.add(new THREE.Mesh(screwGeo, chromeMat));
      const head = new THREE.Mesh(headGeo, goldMat);
      head.position.y = 0.028;
      tuner.add(head);
      this.group.add(tuner);
    }

    // Ebony saddle & tailgut loop
    const saddleGeo = this.trackGeo(new THREE.BoxGeometry(0.22, 0.038, 0.052));
    const saddle = new THREE.Mesh(saddleGeo, ebonyMat);
    saddle.position.set(0, 0.195, BODY_BOTTOM_Z - 0.03);
    this.group.add(saddle);

    const gutGeo = this.trackGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 8));
    gutGeo.rotateX(Math.PI / 2);
    for (const sx of [-0.042, 0.042]) {
      const gut = new THREE.Mesh(gutGeo, ebonyMat);
      gut.position.set(sx, 0.28, BODY_BOTTOM_Z - 0.08);
      gut.rotation.x = -0.62;
      this.group.add(gut);
    }

    // Endbutton at bottom rib
    const endBtnGeo = this.trackGeo(new THREE.CylinderGeometry(0.045, 0.055, 0.08, 16));
    endBtnGeo.rotateX(Math.PI / 2);
    const endBtn = new THREE.Mesh(endBtnGeo, ebonyMat);
    endBtn.position.set(0, 0.0, BODY_BOTTOM_Z + 0.032);
    this.group.add(endBtn);

    // Compact Guarneri ebony chinrest tucked cleanly inside the lower-left bout (-X, +Z)
    const crGroup = new THREE.Group();
    const cupGeo = this.trackGeo(new THREE.SphereGeometry(0.27, 28, 16));
    cupGeo.scale(1.06, 0.25, 0.72);
    // Dish the top subtly
    const crPos = cupGeo.attributes.position;
    for (let i = 0; i < crPos.count; i++) {
      const y = crPos.getY(i);
      if (y > 0) {
        const x = crPos.getX(i);
        const z = crPos.getZ(i);
        const r = Math.hypot(x / 0.29, z / 0.20);
        const dish = Math.max(0, 1 - r * r) * 0.032;
        crPos.setY(i, y - dish);
      }
    }
    cupGeo.computeVertexNormals();
    const cupMesh = new THREE.Mesh(cupGeo, ebonyMat);
    cupMesh.castShadow = true;
    cupMesh.receiveShadow = true;
    crGroup.add(cupMesh);

    const crX = -0.43;
    const crZ = 2.06;
    const crTopY = topPlateSurfaceY(crX, crZ) + 0.048;
    crGroup.position.set(crX, crTopY, crZ);
    crGroup.rotation.y = 0.34;
    crGroup.rotation.z = 0.05;
    this.group.add(crGroup);

    // Compact chrome chinrest clamp barrels hugging the lower-left rib rim
    const barrelGeo = this.trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 10));
    const footGeo = this.trackGeo(new THREE.BoxGeometry(0.075, 0.022, 0.045));
    const bodyLen = BODY_BOTTOM_Z - BODY_TOP_Z;
    for (const uClamp of [0.855, 0.905]) {
      const cz = BODY_TOP_Z + uClamp * bodyLen;
      const cx = -violinBodyHalfWidth(uClamp) * 0.99;
      const barrel = new THREE.Mesh(barrelGeo, chromeMat);
      barrel.position.set(cx, 0.01, cz);
      this.group.add(barrel);

      const foot = new THREE.Mesh(footGeo, ebonyMat);
      foot.position.set(cx + 0.028, -RIB_HALF_H - 0.014, cz);
      this.group.add(foot);
    }
  }

  private buildStrings(): void {
    const radii: readonly [number, number, number, number] = [0.0086, 0.0072, 0.0059, 0.0046];
    const baseColors: readonly [number, number, number, number] = [
      0xd9d2c5, // G: warm silver-wound
      0xe1e4ea, // D: bright aluminum-silver
      0xe6ecf5, // A: crisp silver-aluminum
      0xf4f8ff, // E: polished steel
    ];

    for (let i = 0; i < 4; i++) {
      const si = i as ViolinStringIndex;
      const radius = radii[i];
      const p0 = getStringPointAtT(si, 0);
      const p1 = getStringPointAtT(si, 1);

      // Build dynamic tube/cylinder along the vibrating length (nut -> bridge)
      const cylGeo = this.trackGeo(
        new THREE.CylinderGeometry(radius, radius, 1, STRING_RADIAL_SEGS, STRING_SEGMENTS, false),
      );
      const pos = cylGeo.attributes.position;
      const basePositions = new Float32Array(pos.count * 3);
      for (let v = 0; v < pos.count; v++) {
        // Map cylinder Y in [-0.5, +0.5] to t in [0, 1]
        const t = pos.getY(v) + 0.5;
        const cx = p0.x + (p1.x - p0.x) * t;
        const cy = p0.y + (p1.y - p0.y) * t;
        const cz = p0.z + (p1.z - p0.z) * t;
        const lx = pos.getX(v);
        const lz = pos.getZ(v);
        // Cross-section lies in XY plane (perpendicular to Z-aligned string)
        const wx = cx + lx;
        const wy = cy + lz;
        const wz = cz;
        pos.setXYZ(v, wx, wy, wz);
        basePositions[v * 3] = wx;
        basePositions[v * 3 + 1] = wy;
        basePositions[v * 3 + 2] = wz;
      }
      cylGeo.computeVertexNormals();

      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: baseColors[i],
          emissive: VIOLIN_STRING_COLORS[i],
          emissiveIntensity: 0.08,
          roughness: 0.22,
          metalness: 0.86,
        }),
      );

      const vibratingMesh = new THREE.Mesh(cylGeo, mat);
      vibratingMesh.castShadow = false;
      this.group.add(vibratingMesh);

      // Afterlength string segment (bridge -> tailpiece)
      const pTail = new THREE.Vector3(STRING_TAIL_X[i], STRING_TAIL_Y[i], TAILPIECE_TOP_Z + 0.05);
      const tailCurve = new THREE.LineCurve3(p1, pTail);
      const tailGeo = this.trackGeo(new THREE.TubeGeometry(tailCurve, 4, radius * 0.95, 6, false));
      const tailMesh = new THREE.Mesh(tailGeo, mat);
      this.group.add(tailMesh);

      // Pegbox string segment (nut -> pegbox)
      const pegZ = NUT_Z - 0.22 - i * 0.11;
      const pPeg = new THREE.Vector3(STRING_NUT_X[i] * 0.82, 0.17, pegZ);
      const pegCurve = new THREE.LineCurve3(p0, pPeg);
      const pegGeo = this.trackGeo(new THREE.TubeGeometry(pegCurve, 4, radius * 0.9, 5, false));
      const pegMesh = new THREE.Mesh(pegGeo, mat);
      this.group.add(pegMesh);

      this.strings.push({
        stringIndex: si,
        vibratingMesh,
        vibratingGeom: cylGeo,
        basePositions,
        material: mat,
        tailMesh,
        pegMesh,
        baseRadius: radius,
        energy: 0,
        stopT: 0,
        vibPhase: i * 1.7,
      });
    }
  }

  private buildStringLabels(): void {
    this.stringLabelGroup.name = 'ViolinStringLabels';
    for (let i = 0; i < 4; i++) {
      const si = i as ViolinStringIndex;
      const tex = this.trackTex(
        createBadgeTexture(VIOLIN_STRING_NAMES[i], VIOLIN_STRING_HEX[i], 'rgba(15, 23, 42, 0.88)'),
      );
      const mat = this.trackMat(
        new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          opacity: 0.92,
          depthTest: false,
        }),
      );
      const sprite = new THREE.Sprite(mat);
      const p = getStringPointAtZ(si, FINGERBOARD_END_Z - 0.14);
      sprite.position.set(p.x * 1.18, p.y + 0.075, p.z);
      sprite.scale.set(0.115, 0.115, 1);
      sprite.renderOrder = 12;
      this.stringLabelGroup.add(sprite);
    }
    this.group.add(this.stringLabelGroup);
  }

  private buildFingerMarkerPool(): void {
    this.fingerMarkersGroup.name = 'ViolinFingerMarkers';

    const padGeo = this.trackGeo(new THREE.SphereGeometry(0.036, 18, 14));
    padGeo.scale(1.0, 0.56, 1.18);
    const ringGeo = this.trackGeo(new THREE.RingGeometry(0.044, 0.062, 24));
    ringGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < FINGER_POOL_SIZE; i++) {
      const slotGroup = new THREE.Group();
      slotGroup.visible = false;

      const padMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.72,
          roughness: 0.25,
          metalness: 0.15,
          transparent: true,
          opacity: 0.94,
        }),
      );
      const padMesh = new THREE.Mesh(padGeo, padMat);
      slotGroup.add(padMesh);

      const ringMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.82,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = -0.012;
      slotGroup.add(ringMesh);

      const badgeMat = this.trackMat(
        new THREE.SpriteMaterial({
          transparent: true,
          opacity: 0.96,
          depthTest: false,
        }),
      );
      const badgeSprite = new THREE.Sprite(badgeMat);
      badgeSprite.position.set(0, 0.088, 0);
      badgeSprite.scale.set(0.125, 0.125, 1);
      badgeSprite.renderOrder = 15;
      slotGroup.add(badgeSprite);

      this.fingerMarkersGroup.add(slotGroup);
      this.fingerSlots.push({
        group: slotGroup,
        padMesh,
        padMat,
        ringMesh,
        ringMat,
        badgeSprite,
        badgeMat,
        lastBadgeKey: '',
      });
    }

    // Open-string glowing nut rings (one per string, shown when finger === 0)
    const openRingGeo = this.trackGeo(new THREE.TorusGeometry(0.036, 0.0085, 10, 24));
    openRingGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const si = i as ViolinStringIndex;
      const mat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: VIOLIN_STRING_COLORS[i],
          transparent: true,
          opacity: 0.95,
        }),
      );
      const ring = new THREE.Mesh(openRingGeo, mat);
      const p = getStringPointAtT(si, 0);
      ring.position.set(p.x, p.y + 0.004, p.z + 0.02);
      ring.visible = false;
      this.fingerMarkersGroup.add(ring);
      this.openNutRings.push(ring);
      this.openNutRingMats.push(mat);
    }

    this.group.add(this.fingerMarkersGroup);
  }

  private getFingerBadgeTexture(finger: number, stringIndex: ViolinStringIndex): THREE.CanvasTexture {
    const key = `${finger}:${stringIndex}`;
    let tex = this.badgeTextures.get(key);
    if (!tex) {
      tex = this.trackTex(
        createBadgeTexture(
          String(finger),
          VIOLIN_STRING_HEX[stringIndex],
          'rgba(10, 15, 28, 0.9)',
          '#ffffff',
        ),
      );
      this.badgeTextures.set(key, tex);
    }
    return tex;
  }

  public setTheme(theme: 'dark' | 'light'): void {
    if (theme === 'light') {
      this.spruceMat.clearcoat = 0.78;
      this.mapleMat.clearcoat = 0.76;
      this.ebonyMat.roughness = 0.38;
      this.positionBandMat.opacity = 0.18;
    } else {
      this.spruceMat.clearcoat = 0.88;
      this.mapleMat.clearcoat = 0.84;
      this.ebonyMat.roughness = 0.32;
      this.positionBandMat.opacity = 0.14;
    }
  }

  public getInteractiveMeshes(): THREE.Object3D[] {
    return this.interactiveMeshes;
  }

  public pickNoteFromIntersection(hit: THREE.Intersection): {
    midi: number;
    stringIndex: ViolinStringIndex;
    semitoneOffset: number;
    velocity: number;
  } | null {
    const localPt = this.group.worldToLocal(hit.point.clone());
    if (localPt.z < NUT_Z - 0.14 || localPt.z > FINGERBOARD_END_Z + 0.10) {
      return null;
    }

    // Choose nearest string at hit Z
    const t = clamp((localPt.z - NUT_Z) / SCALE_LENGTH, 0, 0.86);
    let bestString: ViolinStringIndex = 0;
    let bestDist = Infinity;
    for (let i = 0; i < 4; i++) {
      const si = i as ViolinStringIndex;
      const sx = STRING_NUT_X[si] + (STRING_BRIDGE_X[si] - STRING_NUT_X[si]) * t;
      const d = Math.abs(localPt.x - sx);
      if (d < bestDist) {
        bestDist = d;
        bestString = si;
      }
    }
    if (bestDist > 0.16) return null;

    // Clicking very near or slightly behind nut plays open string (0 semitones)
    const rawSemi = localPt.z <= NUT_Z + 0.045 ? 0 : Math.round(getZToSemitone(localPt.z));
    const semitoneOffset = clamp(rawSemi, 0, 22);
    const midi = VIOLIN_OPEN_MIDI[bestString] + semitoneOffset;
    const velocity = clamp(0.66 + (1 - bestDist / 0.16) * 0.24, 0.55, 0.92);
    return { midi, stringIndex: bestString, semitoneOffset, velocity };
  }

  public update(
    dt: number,
    elapsedTime: number,
    activePlans: ViolinNotePlan[],
    manualNotes: ManualViolinNote[],
    settings: ViolinVisualizerSettings,
  ): boolean {
    let animating = false;

    this.stringLabelGroup.visible = settings.showStringLabels;
    this.fingerMarkersGroup.visible = settings.showFingerMarkers;

    // Gather per-string active state (energy, stopped t, vibrato)
    const stringActive = [false, false, false, false];
    const stringStopT = [0, 0, 0, 0];
    const stringTargetEnergy = [0, 0, 0, 0];

    for (const plan of activePlans) {
      const si = plan.stringIndex;
      stringActive[si] = true;
      const t = 1 - Math.pow(2, -Math.max(0, plan.semitoneOffset) / 12);
      stringStopT[si] = Math.max(stringStopT[si], t);
      stringTargetEnergy[si] = Math.max(stringTargetEnergy[si], clamp(plan.velocity, 0.35, 1.0));
    }

    for (const mn of manualNotes) {
      const si = mn.stringIndex;
      stringActive[si] = true;
      const semi = Math.max(0, mn.midi - VIOLIN_OPEN_MIDI[si]);
      const t = 1 - Math.pow(2, -semi / 12);
      stringStopT[si] = Math.max(stringStopT[si], t);
      stringTargetEnergy[si] = Math.max(stringTargetEnergy[si], 0.85);
    }

    // 1. Animate standing-wave string vibrations & emissive cues
    const attackRate = 1 - Math.exp(-dt / 0.04);
    const decayRate = 1 - Math.exp(-dt / 0.22);

    for (let i = 0; i < 4; i++) {
      const sv = this.strings[i];
      const targetE = stringTargetEnergy[i];
      if (targetE > sv.energy) {
        sv.energy += (targetE - sv.energy) * attackRate;
      } else {
        sv.energy += (targetE - sv.energy) * decayRate;
      }
      if (sv.energy < 0.004 && targetE === 0) {
        sv.energy = 0;
      }

      if (stringActive[i]) {
        sv.stopT = stringStopT[i];
      }

      const targetEmissive = 0.08 + sv.energy * 1.15;
      sv.material.emissiveIntensity = targetEmissive;

      if (sv.energy > 0.004) {
        animating = true;
        // Higher strings vibrate faster
        const freq = 34 + i * 11;
        sv.vibPhase += dt * freq;
        const amp = (0.016 - i * 0.0022) * sv.energy;
        const pos = sv.vibratingGeom.attributes.position as THREE.BufferAttribute;
        const base = sv.basePositions;
        const stopT = sv.stopT;
        const span = Math.max(0.08, 1 - stopT);
        const waveVal = Math.sin(sv.vibPhase);
        const overtoneVal = Math.sin(sv.vibPhase * 2.07) * 0.28;

        for (let v = 0; v < pos.count; v++) {
          const wz = base[v * 3 + 2];
          const t = (wz - NUT_Z) / SCALE_LENGTH;
          if (t > stopT && t < 1.0) {
            const localU = (t - stopT) / span;
            // Standing wave fundamental + 2nd harmonic envelope
            const env = Math.sin(Math.PI * localU);
            const env2 = Math.sin(2 * Math.PI * localU);
            const disp = amp * (env * waveVal + env2 * overtoneVal);
            pos.setXYZ(v, base[v * 3] + disp, base[v * 3 + 1] + disp * 0.35, wz);
          } else {
            pos.setXYZ(v, base[v * 3], base[v * 3 + 1], wz);
          }
        }
        pos.needsUpdate = true;
      } else if (sv.energy === 0) {
        // Ensure clean rest positions once settled
        const pos = sv.vibratingGeom.attributes.position as THREE.BufferAttribute;
        const base = sv.basePositions;
        if (Math.abs(pos.getX(Math.floor(pos.count / 2)) - base[Math.floor(pos.count / 2) * 3]) > 1e-5) {
          for (let v = 0; v < pos.count; v++) {
            pos.setXYZ(v, base[v * 3], base[v * 3 + 1], base[v * 3 + 2]);
          }
          pos.needsUpdate = true;
        }
      }
    }

    // 2. Update finger press markers & open-string nut rings
    for (let i = 0; i < 4; i++) {
      this.openNutRings[i].visible = false;
    }

    let slotIdx = 0;
    const placeMarker = (
      stringIndex: ViolinStringIndex,
      semitoneOffset: number,
      finger: number,
      vibratoDepth: number,
    ) => {
      if (!settings.showFingerMarkers) return;
      if (finger === 0 || semitoneOffset <= 0) {
        const ring = this.openNutRings[stringIndex];
        ring.visible = true;
        const pulse = 1 + Math.sin(elapsedTime * 7.5) * 0.1;
        ring.scale.set(pulse, pulse, pulse);
        animating = true;
      }
      if (slotIdx >= FINGER_POOL_SIZE) return;
      const slot = this.fingerSlots[slotIdx++];
      slot.group.visible = true;

      const vibOsc =
        vibratoDepth > 0.02 && finger > 0
          ? Math.sin(elapsedTime * 36 + stringIndex * 1.3) * 0.024 * vibratoDepth
          : 0;
      const pt = getStringPointAtSemitone(stringIndex, semitoneOffset);
      slot.group.position.set(pt.x, pt.y + 0.014, pt.z + vibOsc);

      const colorHex = VIOLIN_STRING_COLORS[stringIndex];
      slot.padMat.emissive.setHex(colorHex);
      slot.padMat.emissiveIntensity = 0.72 + Math.sin(elapsedTime * 9) * 0.14;
      slot.ringMat.color.setHex(colorHex);
      const ringScale = 1 + Math.sin(elapsedTime * 8) * 0.12;
      slot.ringMesh.scale.set(ringScale, ringScale, 1);

      const badgeKey = `${finger}:${stringIndex}`;
      if (slot.lastBadgeKey !== badgeKey) {
        slot.badgeMat.map = this.getFingerBadgeTexture(finger, stringIndex);
        slot.badgeMat.needsUpdate = true;
        slot.lastBadgeKey = badgeKey;
      }
      if (vibratoDepth > 0.02) animating = true;
    };

    for (const plan of activePlans) {
      placeMarker(plan.stringIndex, plan.semitoneOffset, plan.finger, plan.vibratoDepth);
    }
    for (const mn of manualNotes) {
      const semi = Math.max(0, mn.midi - VIOLIN_OPEN_MIDI[mn.stringIndex]);
      const inferredFinger = semi === 0 ? 0 : clamp(Math.ceil(semi / 2), 1, 4);
      placeMarker(mn.stringIndex, semi, inferredFinger, 0.25);
    }
    for (let i = slotIdx; i < FINGER_POOL_SIZE; i++) {
      this.fingerSlots[i].group.visible = false;
    }

    // 3. Update left-hand position 1..7 subtle guide band
    if (settings.showPositionGuide) {
      const primaryPlan = activePlans.find((p) => p.finger > 0) ?? activePlans[0];
      const targetPos = primaryPlan ? clamp(Math.round(primaryPlan.position || 1), 1, 7) : this.lastPositionDisplayed;
      if (targetPos !== this.lastPositionDisplayed) {
        this.lastPositionDisplayed = targetPos;
        this.positionLabelMat.map = this.positionTextures[targetPos - 1];
        this.positionLabelMat.needsUpdate = true;
      }

      const [semiStart, semiEnd] = getPositionSemitoneRange(targetPos);
      const zStart = getSemitoneZ(semiStart);
      const zEnd = Math.min(FINGERBOARD_END_Z - 0.02, getSemitoneZ(semiEnd));
      const targetZ = (zStart + zEnd) * 0.5;
      const targetLen = Math.max(0.28, zEnd - zStart);
      const targetOpacity = activePlans.length > 0 ? 0.18 : 0.10;

      const rate = 1 - Math.exp(-dt / 0.16);
      if (
        Math.abs(targetZ - this.currentGuideZ) > 0.002 ||
        Math.abs(targetLen - this.currentGuideLen) > 0.002 ||
        Math.abs(targetOpacity - this.currentGuideOpacity) > 0.002
      ) {
        animating = true;
      }
      this.currentGuideZ += (targetZ - this.currentGuideZ) * rate;
      this.currentGuideLen += (targetLen - this.currentGuideLen) * rate;
      this.currentGuideOpacity += (targetOpacity - this.currentGuideOpacity) * rate;

      const u = clamp((this.currentGuideZ - NUT_Z) / (FINGERBOARD_END_Z - NUT_Z), 0, 1);
      const fbY = 0.286 + u * 0.218;
      this.positionGuideGroup.visible = true;
      this.positionBandMesh.position.set(0, fbY, this.currentGuideZ);
      this.positionBandMesh.scale.set(0.68 + u * 0.36, 1, this.currentGuideLen);
      this.positionBandMesh.rotation.x = -Math.atan2(0.218, FINGERBOARD_END_Z - NUT_Z);
      this.positionBandMat.opacity = this.currentGuideOpacity;

      this.positionLabelSprite.position.set(-0.68 - u * 0.08, fbY + 0.03, this.currentGuideZ);
      this.positionLabelMat.opacity = activePlans.length > 0 ? 0.92 : 0.62;
    } else {
      this.positionGuideGroup.visible = false;
    }

    return animating;
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.badgeTextures.clear();
  }
}
