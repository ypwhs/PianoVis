import * as THREE from 'three';
import type {
  BowDirection,
  ViolinNotePlan,
  ViolinStringIndex,
  ViolinVisualizerSettings,
} from '../../types/violin';
import {
  BOW_CONTACT_Z,
  VIOLIN_STRING_COLORS,
  VIOLIN_STRING_HEX,
  clamp,
  getStringPointAtZ,
} from './ViolinGeometry3D';

/** Highway runway geometry constants: floats cleanly above the fingerboard, aligned to G/D/A/E. */
const STRIKE_Z = BOW_CONTACT_Z;
const HIGHWAY_LENGTH = 5.2;
const STRIKE_Y = 0.96;
const FAR_Y = 1.48;
const LANE_X: readonly [number, number, number, number] = [-0.27, -0.09, 0.09, 0.27];
const LANE_WIDTH = 0.145;
const NOTE_POOL_SIZE = 96;

function highwayYAtZ(z: number): number {
  const u = clamp((STRIKE_Z - z) / HIGHWAY_LENGTH, 0, 1);
  return STRIKE_Y + (FAR_Y - STRIKE_Y) * u;
}

const HIGHWAY_PITCH_ANGLE = Math.atan2(FAR_Y - STRIKE_Y, HIGHWAY_LENGTH);

function createNoteBadgeTexture(
  finger: number,
  bowDir: BowDirection,
  stringIndex: ViolinStringIndex,
): THREE.CanvasTexture {
  const w = 160;
  const h = 96;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, w, h);

  // Rounded dark pill with string accent border
  const r = 20;
  ctx.beginPath();
  ctx.moveTo(8 + r, 10);
  ctx.lineTo(w - 8 - r, 10);
  ctx.quadraticCurveTo(w - 8, 10, w - 8, 10 + r);
  ctx.lineTo(w - 8, h - 10 - r);
  ctx.quadraticCurveTo(w - 8, h - 10, w - 8 - r, h - 10);
  ctx.lineTo(8 + r, h - 10);
  ctx.quadraticCurveTo(8, h - 10, 8, h - 10 - r);
  ctx.lineTo(8, 10 + r);
  ctx.quadraticCurveTo(8, 10, 8 + r, 10);
  ctx.closePath();
  ctx.fillStyle = 'rgba(10, 15, 28, 0.88)';
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = VIOLIN_STRING_HEX[stringIndex];
  ctx.stroke();

  // Finger numeral on left half
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 48px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(finger), w * 0.34, h * 0.52);

  // Bow direction icon on right half
  ctx.strokeStyle = bowDir === 'down' ? '#fbbf24' : '#38bdf8';
  ctx.fillStyle = bowDir === 'down' ? '#fbbf24' : '#38bdf8';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (bowDir === 'down') {
    ctx.fillRect(w * 0.59, 28, 34, 8);
    ctx.beginPath();
    ctx.moveTo(w * 0.62, 33);
    ctx.lineTo(w * 0.62, 66);
    ctx.moveTo(w * 0.78, 33);
    ctx.lineTo(w * 0.78, 66);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(w * 0.60, 28);
    ctx.lineTo(w * 0.70, 68);
    ctx.lineTo(w * 0.80, 28);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface NoteBarSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshPhysicalMaterial;
  badgeSprite: THREE.Sprite;
  badgeMat: THREE.SpriteMaterial;
  lastBadgeKey: string;
}

export class ViolinHighway3D {
  public readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly trackBackdropMat: THREE.MeshBasicMaterial;
  private readonly railMat: THREE.MeshBasicMaterial;
  private readonly strikeBarMat: THREE.MeshBasicMaterial;
  private readonly strikePads: THREE.MeshBasicMaterial[] = [];
  private readonly dropBeams: THREE.MeshBasicMaterial[] = [];

  private readonly noteSlots: NoteBarSlot[] = [];
  private readonly badgeTextures = new Map<string, THREE.CanvasTexture>();

  constructor(_maxAnisotropy = 4) {
    this.group.name = 'ViolinHighway3D';

    // 1. Translucent inclined runway deck
    const deckLen = HIGHWAY_LENGTH;
    const deckWidth = 0.78;
    const deckGeo = this.trackGeo(new THREE.PlaneGeometry(deckWidth, deckLen));
    deckGeo.rotateX(-Math.PI / 2);
    this.trackBackdropMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x0b1220,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const deckMesh = new THREE.Mesh(deckGeo, this.trackBackdropMat);
    deckMesh.position.set(0, (STRIKE_Y + FAR_Y) * 0.5 - 0.015, STRIKE_Z - deckLen * 0.5);
    deckMesh.rotation.x = HIGHWAY_PITCH_ANGLE;
    deckMesh.renderOrder = 1;
    this.group.add(deckMesh);

    // 2. Subtle lane divider rails (5 rails framing the 4 string lanes)
    this.railMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );
    const railGeo = this.trackGeo(new THREE.BoxGeometry(0.008, 0.008, deckLen));
    for (let i = 0; i <= 4; i++) {
      const rx = -0.36 + i * 0.18;
      const rail = new THREE.Mesh(railGeo, this.railMat);
      rail.position.set(rx, (STRIKE_Y + FAR_Y) * 0.5 - 0.01, STRIKE_Z - deckLen * 0.5);
      rail.rotation.x = HIGHWAY_PITCH_ANGLE;
      this.group.add(rail);
    }

    // 3. Glowing strike line bar & 4 per-string strike pads + vertical drop beams to strings
    const strikeBarGeo = this.trackGeo(new THREE.BoxGeometry(deckWidth + 0.04, 0.014, 0.026));
    this.strikeBarMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0.72,
      }),
    );
    const strikeBar = new THREE.Mesh(strikeBarGeo, this.strikeBarMat);
    strikeBar.position.set(0, STRIKE_Y - 0.008, STRIKE_Z);
    this.group.add(strikeBar);

    const padGeo = this.trackGeo(new THREE.BoxGeometry(LANE_WIDTH, 0.022, 0.052));
    for (let i = 0; i < 4; i++) {
      const si = i as ViolinStringIndex;
      const padMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: VIOLIN_STRING_COLORS[i],
          transparent: true,
          opacity: 0.42,
        }),
      );
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(LANE_X[i], STRIKE_Y, STRIKE_Z);
      this.group.add(pad);
      this.strikePads.push(padMat);

      // Subtle vertical laser/light tether connecting lane pad down to exact string contact point
      const strPt = getStringPointAtZ(si, STRIKE_Z);
      const padPt = new THREE.Vector3(LANE_X[i], STRIKE_Y - 0.01, STRIKE_Z);
      const beamCurve = new THREE.LineCurve3(padPt, strPt);
      const beamGeo = this.trackGeo(new THREE.TubeGeometry(beamCurve, 2, 0.006, 5, false));
      const beamMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: VIOLIN_STRING_COLORS[i],
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        }),
      );
      const beam = new THREE.Mesh(beamGeo, beamMat);
      this.group.add(beam);
      this.dropBeams.push(beamMat);
    }

    // 4. Pool of translucent glowing note bars with finger/bow badge sprites
    const barGeo = this.trackGeo(new THREE.BoxGeometry(LANE_WIDTH * 0.88, 0.052, 1.0));
    for (let i = 0; i < NOTE_POOL_SIZE; i++) {
      const mat = this.trackMat(
        new THREE.MeshPhysicalMaterial({
          color: 0x38bdf8,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.48,
          roughness: 0.18,
          metalness: 0.08,
          transparent: true,
          opacity: 0.84,
          clearcoat: 0.65,
        }),
      );
      const mesh = new THREE.Mesh(barGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);

      const badgeMat = this.trackMat(
        new THREE.SpriteMaterial({
          transparent: true,
          opacity: 0.94,
          depthTest: false,
        }),
      );
      const badgeSprite = new THREE.Sprite(badgeMat);
      badgeSprite.scale.set(0.145, 0.088, 1);
      badgeSprite.visible = false;
      badgeSprite.renderOrder = 11;
      this.group.add(badgeSprite);

      this.noteSlots.push({
        mesh,
        mat,
        badgeSprite,
        badgeMat,
        lastBadgeKey: '',
      });
    }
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

  private getBadgeTexture(
    finger: number,
    bowDir: BowDirection,
    stringIndex: ViolinStringIndex,
  ): THREE.CanvasTexture {
    const key = `${finger}:${bowDir}:${stringIndex}`;
    let tex = this.badgeTextures.get(key);
    if (!tex) {
      tex = this.trackTex(createNoteBadgeTexture(finger, bowDir, stringIndex));
      this.badgeTextures.set(key, tex);
    }
    return tex;
  }

  public setTheme(theme: 'dark' | 'light'): void {
    if (theme === 'light') {
      this.trackBackdropMat.color.setHex(0xe2e8f0);
      this.trackBackdropMat.opacity = 0.48;
      this.railMat.color.setHex(0x64748b);
      this.railMat.opacity = 0.34;
      this.strikeBarMat.color.setHex(0x334155);
      this.strikeBarMat.opacity = 0.62;
    } else {
      this.trackBackdropMat.color.setHex(0x0b1220);
      this.trackBackdropMat.opacity = 0.34;
      this.railMat.color.setHex(0x94a3b8);
      this.railMat.opacity = 0.24;
      this.strikeBarMat.color.setHex(0xe2e8f0);
      this.strikeBarMat.opacity = 0.72;
    }
  }

  public update(
    _dt: number,
    currentBeat: number,
    _effectiveBpm: number,
    plans: ViolinNotePlan[],
    settings: ViolinVisualizerSettings,
  ): boolean {
    this.group.visible = settings.showNoteHighway;
    if (!settings.showNoteHighway) return false;

    const unitsPerBeat = 0.82 * clamp(settings.highwaySpeed || 1.0, 0.35, 2.5);
    const lookaheadBeats = HIGHWAY_LENGTH / unitsPerBeat;
    const laneActive = [false, false, false, false];

    let slotIdx = 0;

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      const endBeat = plan.startBeat + plan.durationBeats;
      if (endBeat < currentBeat - 0.04) continue;
      if (plan.startBeat > currentBeat + lookaheadBeats) break;
      if (slotIdx >= NOTE_POOL_SIZE) break;

      const leadBeats = plan.startBeat - currentBeat;
      const tailBeats = endBeat - currentBeat;
      const isStriking = leadBeats <= 0.02 && tailBeats >= -0.02;
      if (isStriking) {
        laneActive[plan.stringIndex] = true;
      }

      // Clip bar cleanly to [STRIKE_Z - HIGHWAY_LENGTH, STRIKE_Z]
      const zFront = Math.min(STRIKE_Z, STRIKE_Z - leadBeats * unitsPerBeat);
      const zBack = Math.max(STRIKE_Z - HIGHWAY_LENGTH, STRIKE_Z - tailBeats * unitsPerBeat);
      const barLen = Math.max(0.06, zFront - zBack - 0.025);
      const zCenter = (zFront + zBack) * 0.5;

      const slot = this.noteSlots[slotIdx++];
      slot.mesh.visible = true;
      slot.mesh.scale.set(1, 1, barLen);
      slot.mesh.position.set(LANE_X[plan.stringIndex], highwayYAtZ(zCenter) + 0.028, zCenter);
      slot.mesh.rotation.x = HIGHWAY_PITCH_ANGLE;

      const colorHex = VIOLIN_STRING_COLORS[plan.stringIndex];
      slot.mat.color.setHex(colorHex);
      slot.mat.emissive.setHex(colorHex);
      slot.mat.emissiveIntensity = isStriking ? 1.25 : 0.45;
      slot.mat.opacity = isStriking ? 0.96 : 0.78;

      // Show clean finger + bow badge on upcoming/striking notes close enough to be legible
      const showBadge =
        (settings.showFingerMarkers || settings.showBowingMarks) &&
        zFront > STRIKE_Z - HIGHWAY_LENGTH * 0.72 &&
        barLen > 0.08;
      if (showBadge) {
        const badgeKey = `${plan.finger}:${plan.bowDirection}:${plan.stringIndex}`;
        if (slot.lastBadgeKey !== badgeKey) {
          slot.badgeMat.map = this.getBadgeTexture(
            plan.finger,
            plan.bowDirection,
            plan.stringIndex,
          );
          slot.badgeMat.needsUpdate = true;
          slot.lastBadgeKey = badgeKey;
        }
        slot.badgeSprite.visible = true;
        slot.badgeSprite.position.set(
          LANE_X[plan.stringIndex],
          highwayYAtZ(zFront) + 0.095,
          zFront - Math.min(0.06, barLen * 0.3),
        );
        const fadeNearFar = clamp((zFront - (STRIKE_Z - HIGHWAY_LENGTH * 0.72)) / 0.8, 0, 1);
        slot.badgeMat.opacity = fadeNearFar * 0.94;
      } else {
        slot.badgeSprite.visible = false;
      }
    }

    for (let i = slotIdx; i < NOTE_POOL_SIZE; i++) {
      this.noteSlots[i].mesh.visible = false;
      this.noteSlots[i].badgeSprite.visible = false;
    }

    for (let i = 0; i < 4; i++) {
      this.strikePads[i].opacity = laneActive[i] ? 0.95 : 0.36;
      this.dropBeams[i].opacity = laneActive[i] ? 0.76 : 0.16;
    }

    return slotIdx > 0;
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
