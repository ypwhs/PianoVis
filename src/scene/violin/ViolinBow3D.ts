import * as THREE from 'three';
import type {
  BowDirection,
  ManualViolinNote,
  ViolinNotePlan,
  ViolinStringIndex,
  ViolinVisualizerSettings,
} from '../../types/violin';
import {
  BOW_CONTACT_Z,
  VIOLIN_STRING_COLORS,
  clamp,
  getStringBowTiltAngle,
  getStringPointAtZ,
} from './ViolinGeometry3D';

const FROG_HAIR_X = 3.05;
const TIP_HAIR_X = -3.35;
const HAIR_LENGTH = FROG_HAIR_X - TIP_HAIR_X; // 6.40 units (64 cm)
const ROSIN_PARTICLE_COUNT = 28;

function createPernambucoTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#5a180c');
  grad.addColorStop(0.45, '#7c2411');
  grad.addColorStop(1, '#4a1208');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  for (let y = 0; y < h; y += 2) {
    const a = 0.06 + 0.06 * Math.sin(y * 0.45);
    ctx.fillStyle = `rgba(255, 166, 98, ${a})`;
    ctx.fillRect(0, y, w, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createBowMarkTexture(dir: BowDirection): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 52, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = dir === 'down' ? '#fbbf24' : '#38bdf8';
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (dir === 'down') {
    // Classic down-bow symbol (Π with thick top bar)
    ctx.fillRect(38, 38, 52, 12);
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(42, 46);
    ctx.lineTo(42, 90);
    ctx.moveTo(86, 46);
    ctx.lineTo(86, 90);
    ctx.stroke();
  } else {
    // Classic up-bow symbol (V)
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(40, 36);
    ctx.lineTo(64, 92);
    ctx.lineTo(88, 36);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSoftGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(255, 250, 225, 1.0)');
  grad.addColorStop(0.32, 'rgba(251, 191, 36, 0.65)');
  grad.addColorStop(0.7, 'rgba(245, 158, 11, 0.16)');
  grad.addColorStop(1.0, 'rgba(245, 158, 11, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface RosinParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

export class ViolinBow3D {
  public readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly bowPivot = new THREE.Group();
  private readonly bowAssembly = new THREE.Group();

  // Rosin contact glow & subtle spark particles
  private readonly contactGlowSprite: THREE.Sprite;
  private readonly contactGlowMat: THREE.SpriteMaterial;
  private readonly rosinParticles: RosinParticle[] = [];
  private readonly rosinPointsGeo: THREE.BufferGeometry;
  private readonly rosinPointsMat: THREE.PointsMaterial;
  private readonly rosinPositions: Float32Array;
  private rosinSpawnAccum = 0;

  // Bowing direction mark sprite
  private readonly bowMarkSprite: THREE.Sprite;
  private readonly bowMarkMat: THREE.SpriteMaterial;
  private readonly downBowTex: THREE.CanvasTexture;
  private readonly upBowTex: THREE.CanvasTexture;
  private currentMarkDir: BowDirection = 'down';

  // Smooth kinematic state
  private currentU = 0.36; // 0 = frog, 1 = tip
  private currentStringFloat = 1.5;
  private currentTilt = 0;
  private currentLiftY = 0.08;
  private currentContactZ = BOW_CONTACT_Z;
  private currentGlowOpacity = 0;
  private lastNoteId = '';
  private strokeStartU = 0.14;
  private strokeEndU = 0.86;
  private lastBowDir: BowDirection = 'down';
  private readonly tmpContactPos = new THREE.Vector3();
  private readonly tmpContactPos2 = new THREE.Vector3();

  constructor(maxAnisotropy = 4) {
    this.group.name = 'ViolinBow3D';

    const woodTex = this.trackTex(createPernambucoTexture(maxAnisotropy));
    const glowTex = this.trackTex(createSoftGlowTexture());
    this.downBowTex = this.trackTex(createBowMarkTexture('down'));
    this.upBowTex = this.trackTex(createBowMarkTexture('up'));

    const pernambucoMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        map: woodTex,
        color: 0x8c2a14,
        roughness: 0.24,
        metalness: 0.05,
        clearcoat: 0.85,
        clearcoatRoughness: 0.16,
      }),
    );

    const ebonyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x16171c,
        roughness: 0.34,
        metalness: 0.1,
      }),
    );

    const silverMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.2,
        metalness: 0.94,
      }),
    );

    const leatherMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1f1916,
        roughness: 0.68,
        metalness: 0.05,
      }),
    );

    const pearlMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xf8fafc,
        emissive: 0x93c5fd,
        emissiveIntensity: 0.16,
        roughness: 0.14,
        metalness: 0.25,
        iridescence: 0.8,
      }),
    );

    const ivoryMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf7f1e3,
        roughness: 0.3,
        metalness: 0.05,
      }),
    );

    const horsehairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf8f5ec,
        emissive: 0xfff7e6,
        emissiveIntensity: 0.12,
        roughness: 0.48,
        metalness: 0.02,
      }),
    );

    // 1. Cambered pernambuco stick (concave curve dipping toward the hair in the middle)
    const stickPts: THREE.Vector3[] = [];
    const stickSamples = 32;
    for (let i = 0; i <= stickSamples; i++) {
      const t = i / stickSamples; // 0 = butt/screw (+3.58), 1 = tip (-3.38)
      const x = 3.58 - t * (3.58 - TIP_HAIR_X + 0.04);
      // Classic Tourte camber: higher at frog (0.165) and tip (0.15), dipping to 0.088 near center
      const dip = Math.sin(Math.PI * clamp((t - 0.06) / 0.88, 0, 1));
      const y = 0.162 - 0.072 * Math.pow(dip, 1.35) - t * 0.012;
      stickPts.push(new THREE.Vector3(x, y, 0));
    }
    const stickCurve = new THREE.CatmullRomCurve3(stickPts);
    const stickGeo = this.trackGeo(new THREE.TubeGeometry(stickCurve, 44, 0.031, 8, false));
    // Taper stick gently toward tip
    const sPos = stickGeo.attributes.position;
    for (let i = 0; i < sPos.count; i++) {
      const vx = sPos.getX(i);
      const vy = sPos.getY(i);
      const vz = sPos.getZ(i);
      const t = clamp((3.58 - vx) / 7.0, 0, 1);
      const center = stickCurve.getPoint(t);
      const scale = 1.0 - t * 0.44;
      sPos.setXYZ(
        i,
        vx,
        center.y + (vy - center.y) * scale,
        center.z + (vz - center.z) * scale,
      );
    }
    stickGeo.computeVertexNormals();
    const stickMesh = new THREE.Mesh(stickGeo, pernambucoMat);
    stickMesh.castShadow = true;
    this.bowAssembly.add(stickMesh);

    // 2. Silver-wound grip & leather thumb pad just ahead of the frog
    const silverGripGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.42, 12));
    silverGripGeo.rotateZ(Math.PI / 2);
    const silverGrip = new THREE.Mesh(silverGripGeo, silverMat);
    silverGrip.position.set(2.55, 0.151, 0);
    this.bowAssembly.add(silverGrip);

    const leatherGripGeo = this.trackGeo(new THREE.CylinderGeometry(0.039, 0.038, 0.22, 12));
    leatherGripGeo.rotateZ(Math.PI / 2);
    const leatherGrip = new THREE.Mesh(leatherGripGeo, leatherMat);
    leatherGrip.position.set(2.86, 0.155, 0);
    this.bowAssembly.add(leatherGrip);

    // 3. Ebony frog with pearl eye, silver ferrule & end tension screw button
    const frogGeo = this.trackGeo(new THREE.BoxGeometry(0.46, 0.145, 0.088));
    const frogMesh = new THREE.Mesh(frogGeo, ebonyMat);
    frogMesh.position.set(3.25, 0.078, 0);
    frogMesh.castShadow = true;
    this.bowAssembly.add(frogMesh);

    // Pearl eyes on both sides of frog
    const eyeGeo = this.trackGeo(new THREE.CylinderGeometry(0.026, 0.026, 0.094, 14));
    eyeGeo.rotateX(Math.PI / 2);
    const pearlEye = new THREE.Mesh(eyeGeo, pearlMat);
    pearlEye.position.set(3.26, 0.072, 0);
    this.bowAssembly.add(pearlEye);

    // Silver ferrule holding hair at front of frog
    const ferruleGeo = this.trackGeo(new THREE.BoxGeometry(0.09, 0.072, 0.094));
    const ferrule = new THREE.Mesh(ferruleGeo, silverMat);
    ferrule.position.set(FROG_HAIR_X, 0.036, 0);
    this.bowAssembly.add(ferrule);

    // End tension screw button (silver-ebony-silver)
    const screwGeo = this.trackGeo(new THREE.CylinderGeometry(0.034, 0.034, 0.22, 12));
    screwGeo.rotateZ(Math.PI / 2);
    const screwMesh = new THREE.Mesh(screwGeo, silverMat);
    screwMesh.position.set(3.69, 0.162, 0);
    this.bowAssembly.add(screwMesh);

    const screwBandGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.07, 12));
    screwBandGeo.rotateZ(Math.PI / 2);
    const screwBand = new THREE.Mesh(screwBandGeo, ebonyMat);
    screwBand.position.set(3.68, 0.162, 0);
    this.bowAssembly.add(screwBand);

    // 4. Sculpted hatchet tip head with ivory/silver tip plate
    const tipShape = new THREE.Shape();
    tipShape.moveTo(0.06, 0.155);
    tipShape.lineTo(-0.10, 0.145);
    tipShape.quadraticCurveTo(-0.14, 0.06, -0.04, 0.0);
    tipShape.lineTo(0.04, 0.0);
    tipShape.quadraticCurveTo(0.03, 0.08, 0.06, 0.155);
    const tipGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(tipShape, { depth: 0.056, bevelEnabled: false }),
    );
    tipGeo.translate(0, 0, -0.028);
    const tipMesh = new THREE.Mesh(tipGeo, pernambucoMat);
    tipMesh.position.set(TIP_HAIR_X, 0.0, 0);
    tipMesh.castShadow = true;
    this.bowAssembly.add(tipMesh);

    const tipPlateGeo = this.trackGeo(new THREE.BoxGeometry(0.075, 0.016, 0.064));
    const tipPlate = new THREE.Mesh(tipPlateGeo, ivoryMat);
    tipPlate.position.set(TIP_HAIR_X - 0.01, 0.004, 0);
    this.bowAssembly.add(tipPlate);

    // 5. Stretched white horsehair ribbon (flat ribbon between frog ferrule and tip)
    const hairGeo = this.trackGeo(new THREE.BoxGeometry(HAIR_LENGTH, 0.011, 0.066));
    const hairMesh = new THREE.Mesh(hairGeo, horsehairMat);
    hairMesh.position.set((FROG_HAIR_X + TIP_HAIR_X) * 0.5, 0.0055, 0);
    this.bowAssembly.add(hairMesh);

    this.bowPivot.add(this.bowAssembly);
    this.group.add(this.bowPivot);

    // 6. Rosin friction glow sprite at contact point
    this.contactGlowMat = this.trackMat(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xfbbf24,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.contactGlowSprite = new THREE.Sprite(this.contactGlowMat);
    this.contactGlowSprite.scale.set(0.32, 0.32, 1);
    this.contactGlowSprite.renderOrder = 14;
    this.group.add(this.contactGlowSprite);

    // 7. Subtle rosin friction sparks/dust particles
    this.rosinPositions = new Float32Array(ROSIN_PARTICLE_COUNT * 3);
    for (let i = 0; i < ROSIN_PARTICLE_COUNT; i++) {
      this.rosinParticles.push({
        x: 0,
        y: -10,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.4,
      });
      this.rosinPositions[i * 3 + 1] = -10;
    }
    this.rosinPointsGeo = this.trackGeo(new THREE.BufferGeometry());
    this.rosinPointsGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.rosinPositions, 3),
    );
    this.rosinPointsMat = this.trackMat(
      new THREE.PointsMaterial({
        map: glowTex,
        color: 0xfde68a,
        size: 0.055,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const rosinPoints = new THREE.Points(this.rosinPointsGeo, this.rosinPointsMat);
    rosinPoints.frustumCulled = false;
    this.group.add(rosinPoints);

    // 8. Bowing direction cue indicator (Π / V)
    this.bowMarkMat = this.trackMat(
      new THREE.SpriteMaterial({
        map: this.downBowTex,
        transparent: true,
        opacity: 0,
        depthTest: false,
      }),
    );
    this.bowMarkSprite = new THREE.Sprite(this.bowMarkMat);
    this.bowMarkSprite.scale.set(0.18, 0.18, 1);
    this.bowMarkSprite.renderOrder = 16;
    this.group.add(this.bowMarkSprite);

    // Initialize resting bow pose
    this.applyBowTransform();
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

  private applyBowTransform(): void {
    const lo = Math.floor(clamp(this.currentStringFloat, 0, 3)) as ViolinStringIndex;
    const hi = Math.min(3, lo + 1) as ViolinStringIndex;
    const frac = clamp(this.currentStringFloat - lo, 0, 1);

    getStringPointAtZ(lo, this.currentContactZ, this.tmpContactPos);
    if (frac > 0.001) {
      getStringPointAtZ(hi, this.currentContactZ, this.tmpContactPos2);
      this.tmpContactPos.lerp(this.tmpContactPos2, frac);
    }

    this.bowPivot.position.set(
      this.tmpContactPos.x,
      this.tmpContactPos.y + this.currentLiftY,
      this.tmpContactPos.z,
    );
    this.bowPivot.rotation.set(0.03, 0, this.currentTilt);

    // Position bow assembly so hair point u in [0..1] sits directly at bowPivot origin
    const hairLocalX = FROG_HAIR_X - this.currentU * HAIR_LENGTH;
    this.bowAssembly.position.set(-hairLocalX, 0, 0);

    // Update contact glow & bowing mark positions
    this.contactGlowSprite.position.set(
      this.tmpContactPos.x,
      this.tmpContactPos.y + 0.015,
      this.tmpContactPos.z,
    );
    this.bowMarkSprite.position.set(
      this.tmpContactPos.x + 0.24,
      this.tmpContactPos.y + 0.30,
      this.tmpContactPos.z + 0.08,
    );
  }

  public setTheme(theme: 'dark' | 'light'): void {
    this.rosinPointsMat.opacity = theme === 'light' ? 0.58 : 0.82;
  }

  public update(
    dt: number,
    elapsedTime: number,
    currentBeat: number,
    isPlaying: boolean,
    activePlans: ViolinNotePlan[],
    manualNotes: ManualViolinNote[],
    settings: ViolinVisualizerSettings,
  ): boolean {
    this.group.visible = settings.showBow;
    if (!settings.showBow) return false;

    let animating = false;
    const hasPlans = activePlans.length > 0;
    const hasManual = manualNotes.length > 0;
    const isBowing = hasPlans || hasManual;

    let targetStringFloat = this.currentStringFloat;
    let targetU = this.currentU;
    let targetLiftY = 0.14;
    let targetContactZ = BOW_CONTACT_Z;
    let targetGlow = 0;
    let activeColorHex = 0xfbbf24;
    let bowDir: BowDirection = this.lastBowDir;
    let isPizzicato = false;

    if (hasPlans) {
      // Average string index for double stops so bow rests cleanly on both strings
      let sumString = 0;
      for (const p of activePlans) sumString += p.stringIndex;
      targetStringFloat = sumString / activePlans.length;

      const primary = activePlans[0];
      bowDir = primary.bowDirection;
      activeColorHex = VIOLIN_STRING_COLORS[primary.stringIndex];
      isPizzicato = primary.articulation === 'pizzicato';

      if (primary.noteId !== this.lastNoteId) {
        this.lastNoteId = primary.noteId;
        this.lastBowDir = bowDir;
        // Scale stroke span naturally with note duration
        const strokeSpan = clamp(0.26 + primary.durationBeats * 0.22, 0.26, 0.78);
        if (bowDir === 'down') {
          this.strokeStartU = clamp(this.currentU, 0.08, 0.42);
          this.strokeEndU = clamp(this.strokeStartU + strokeSpan, 0.48, 0.92);
        } else {
          this.strokeStartU = clamp(this.currentU, 0.58, 0.92);
          this.strokeEndU = clamp(this.strokeStartU - strokeSpan, 0.08, 0.52);
        }
      }

      const progress = clamp(
        (currentBeat - primary.startBeat) / Math.max(0.05, primary.durationBeats),
        0,
        1,
      );
      // Smooth S-curve easing at bow change turnaround for lifelike inertia
      const eased = progress < 0.08
        ? (progress / 0.08) * (progress / 0.08) * 0.08
        : progress > 0.92
          ? 1 - ((1 - progress) / 0.08) * ((1 - progress) / 0.08) * 0.08
          : progress;

      if (primary.articulation === 'tremolo') {
        targetU = 0.68 + Math.sin(elapsedTime * 34) * 0.11;
      } else {
        targetU = this.strokeStartU + (this.strokeEndU - this.strokeStartU) * eased;
      }

      if (isPizzicato) {
        targetLiftY = 0.24;
        targetGlow = 0;
      } else if (primary.articulation === 'spiccato') {
        const bounce = Math.sin(progress * Math.PI);
        targetLiftY = 0.008 + (1 - bounce) * 0.095;
        targetGlow = bounce * 0.85;
      } else {
        targetLiftY = 0.006;
        targetGlow = clamp(0.45 + primary.velocity * 0.55, 0.4, 1.0);
      }

      // Expressive sounding point: louder notes bow slightly closer to bridge
      targetContactZ = BOW_CONTACT_Z + (primary.velocity - 0.65) * 0.14;
      animating = true;
    } else if (hasManual) {
      let sumString = 0;
      for (const m of manualNotes) sumString += m.stringIndex;
      targetStringFloat = sumString / manualNotes.length;
      activeColorHex = VIOLIN_STRING_COLORS[manualNotes[0].stringIndex];
      targetLiftY = 0.006;
      targetGlow = 0.82;
      // Gentle continuous bowing back-and-forth while user holds a manual note
      const wave = Math.sin(elapsedTime * 2.2);
      targetU = 0.5 + wave * 0.34;
      bowDir = Math.cos(elapsedTime * 2.2) >= 0 ? 'down' : 'up';
      animating = true;
    } else {
      // Idle hover cleanly above the D/A center plane
      targetLiftY = isPlaying ? 0.09 : 0.14;
      targetGlow = 0;
    }

    const posRate = 1 - Math.exp(-dt / 0.075);
    const uRate = hasPlans ? 1 - Math.exp(-dt / 0.032) : 1 - Math.exp(-dt / 0.14);

    if (
      Math.abs(targetU - this.currentU) > 0.0008 ||
      Math.abs(targetStringFloat - this.currentStringFloat) > 0.0008 ||
      Math.abs(targetLiftY - this.currentLiftY) > 0.0008 ||
      Math.abs(targetGlow - this.currentGlowOpacity) > 0.002
    ) {
      animating = true;
    }

    this.currentU += (targetU - this.currentU) * uRate;
    this.currentStringFloat += (targetStringFloat - this.currentStringFloat) * posRate;
    const targetTilt = getStringBowTiltAngle(this.currentStringFloat);
    this.currentTilt += (targetTilt - this.currentTilt) * posRate;
    this.currentLiftY += (targetLiftY - this.currentLiftY) * posRate;
    this.currentContactZ += (targetContactZ - this.currentContactZ) * posRate;
    this.currentGlowOpacity += (targetGlow - this.currentGlowOpacity) * (1 - Math.exp(-dt / 0.06));

    this.applyBowTransform();

    // Update contact glow
    this.contactGlowMat.color.setHex(activeColorHex);
    this.contactGlowMat.opacity = this.currentGlowOpacity * 0.85;
    const glowScale = 0.24 + this.currentGlowOpacity * 0.18 + Math.sin(elapsedTime * 18) * 0.02;
    this.contactGlowSprite.scale.set(glowScale, glowScale, 1);

    // Update subtle rosin dust/spark particles
    let anyParticleAlive = false;
    if (isBowing && !isPizzicato && this.currentGlowOpacity > 0.2) {
      this.rosinSpawnAccum += dt * (22 + this.currentGlowOpacity * 20);
      while (this.rosinSpawnAccum >= 1) {
        this.rosinSpawnAccum -= 1;
        const p = this.rosinParticles.find((item) => item.life <= 0);
        if (p) {
          const dirSign = bowDir === 'down' ? 1 : -1;
          p.x = this.tmpContactPos.x + (Math.random() - 0.5) * 0.05;
          p.y = this.tmpContactPos.y + 0.015;
          p.z = this.tmpContactPos.z + (Math.random() - 0.5) * 0.04;
          p.vx = dirSign * (0.22 + Math.random() * 0.35);
          p.vy = 0.18 + Math.random() * 0.32;
          p.vz = (Math.random() - 0.5) * 0.22;
          p.maxLife = 0.28 + Math.random() * 0.26;
          p.life = p.maxLife;
        }
      }
    }

    for (let i = 0; i < ROSIN_PARTICLE_COUNT; i++) {
      const p = this.rosinParticles[i];
      if (p.life > 0) {
        anyParticleAlive = true;
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy -= 0.45 * dt;
        this.rosinPositions[i * 3] = p.x;
        this.rosinPositions[i * 3 + 1] = p.y;
        this.rosinPositions[i * 3 + 2] = p.z;
      } else {
        this.rosinPositions[i * 3 + 1] = -20;
      }
    }
    if (anyParticleAlive) {
      animating = true;
      (this.rosinPointsGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // Update down/up bow mark indicator
    if (settings.showBowingMarks && isBowing && !isPizzicato) {
      if (bowDir !== this.currentMarkDir) {
        this.currentMarkDir = bowDir;
        this.bowMarkMat.map = bowDir === 'down' ? this.downBowTex : this.upBowTex;
        this.bowMarkMat.needsUpdate = true;
      }
      this.bowMarkSprite.visible = true;
      this.bowMarkMat.opacity = Math.min(0.94, this.bowMarkMat.opacity + dt * 8);
    } else {
      this.bowMarkMat.opacity = Math.max(0, this.bowMarkMat.opacity - dt * 6);
      this.bowMarkSprite.visible = this.bowMarkMat.opacity > 0.01;
      if (this.bowMarkSprite.visible) animating = true;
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
  }
}
