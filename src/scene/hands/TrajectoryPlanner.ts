import type {
  DynamicEvent,
  DynamicMarking,
  FingerNumber,
  Hand,
  NoteEvent,
} from '../../types/piano';
import {
  BLACK_KEY_DEPTH,
  BLACK_KEY_HEIGHT,
  KEY_BACK_Z,
  KEY_FRONT_Z,
  WHITE_KEY_PITCH,
  WHITE_KEY_TOP_Y,
} from '../../utils/musicTheory';
import {
  ACTIVE_MAX_SPLAY_RAD,
  ACTIVE_TIP_Y_PAD,
  BLACK_KEY_FRONT_Z,
  BLACK_LIFT_SHIFT_MIN,
  BLACK_LIFT_SHIFT_SPAN,
  BLACK_LIFT_Y_FACTOR,
  BLACK_SHIFT_INNER_PAIR_Z,
  BLACK_SHIFT_THUMB_Z,
  BLACK_SHIFT_WIDE_Z,
  BLACK_SHIFT_Z,
  BOTH_IDLE_PALM_SEPARATION_X,
  CROSSING_LIFT_Y,
  CROSSING_LOWER_SHIFT_Z,
  CROSSING_UPPER_SHIFT_Z,
  DEFAULT_HAND_FINGER_SPECS,
  FINGER_SPREAD_X,
  HAND_SCALE,
  IDLE_YIELD_PALM_SEPARATION_X,
  KEY_MAX_X,
  KEY_MIN_X,
  MAX_COLLISION_YAW_RAD,
  MAX_PALM_SPREAD_X,
  MAX_PUSH_REACH_OFFSET_X,
  MIN_PALM_SEPARATION_X,
  PALM_BASE_PITCH,
  PALM_BASE_ROLL,
  PALM_BASE_Y_OFFSET,
  PALM_BASE_Z_OFFSET,
  PALM_CLEARANCE_MARGIN,
  PALM_FINGER_OFFSET_WEIGHT,
  PALM_MIN_Y_OFFSET,
  REACH_MAX,
  REACH_MIN,
  REST_CURVE_LOCAL,
  SIDE_CLIP_RZ,
  WHITE_STRIKE_Z_OFFSET,
  WIDE_ARCH_DROP_Y,
  WIDE_BLACK_SPAN_KEYS,
  WIDE_MID_PINKY_BIAS,
  WIDE_MID_TRIGGER_KEYS,
  WIDE_MID_W_MID,
  WIDE_MID_W_OLD,
  WIDE_SHIFT_Z,
  WIDE_SPAN_RANGE,
  WIDE_SPAN_START,
  WIDE_SPREAD_GAIN,
  getCachedKeySpecPure,
} from './handConstants';
import {
  clampNumber,
  computePalmUndersideDeficit,
  eulerYXZToQuat,
  evaluateTwoHand3DClearance,
  lerpNumber,
  localAlignedToWorld,
  smoothstepNumber,
  solveFingerIK3Joint,
} from './handIK';
import type {
  AxisBounds,
  FeasibleCorridorKnot,
  FingerIKSolveResult,
  FingerWorldChain,
  HandCorridorBox,
  HandPose,
  HandRig,
  PlannedNote,
  PoseSegment,
  SingleHandTrajectory,
  SplineChannel8,
  TrajectoryRegime,
  TrajectorySegment,
  TrajectoryState,
  TwoHandTrajectoryPlan,
} from './handTypes';

const BEAT_EPS = 1e-6;
const PAUSE_TAU_SEC = 0.012;
const PAUSE_SNAP_EPS = 1e-4;
const SUSTAIN_LOCK_MIN_SEC = 0.25;
const REATTACK_MAX_STEP_SEC = 0.45;
const IDLE_MIN_GAP_SEC = 0.52;
const IDLE_SETTLE_SEC = 0.25;
const IDLE_PREP_MAX_SEC = 0.20;
const END_TAIL_SEC = 1.5;

const MARKING_INTENSITY: Record<string, number> = {
  pppp: 0.04,
  ppp: 0.06,
  pp: 0.1,
  p: 0.25,
  mp: 0.45,
  mf: 0.62,
  f: 0.82,
  ff: 0.98,
  fff: 1.0,
  ffff: 1.0,
  fp: 0.72,
  sf: 0.9,
  sfp: 0.75,
  sfz: 0.92,
  fz: 0.9,
  rfz: 0.88,
};

function normalizeVel(v: number): number {
  if (!Number.isFinite(v)) return 0.65;
  return v > 1 ? clampNumber(v / 127, 0.05, 1) : clampNumber(v, 0.05, 1);
}

function mapDynIntensity(velocity: number): number {
  const v = normalizeVel(velocity);
  const x = clampNumber((v - 0.15) / 0.85, 0, 1);
  const s = x * x * (3 - 2 * x);
  return 0.35 * x + 0.65 * s;
}

export function getThumbMinReachForNotes(notes: readonly NoteEvent[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let thumbX: number | null = null;
  let indexX: number | null = null;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const x = getCachedKeySpecPure(n.midi).x;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (n.finger === 1) thumbX = x;
    else if (n.finger === 2) indexX = x;
  }
  const spanKeys = notes.length >= 2 ? (maxX - minX) / WHITE_KEY_PITCH : 0;
  let thumbMin = lerpNumber(-2.65, REACH_MIN[1], smoothstepNumber(spanKeys, 3.5, 5.5));
  if (thumbX !== null && indexX !== null) {
    const d12Keys = Math.abs(indexX - thumbX) / WHITE_KEY_PITCH;
    if (d12Keys > 2.25) {
      thumbMin = Math.max(REACH_MIN[1], Math.min(thumbMin, -0.45 - d12Keys));
    }
  }
  return thumbMin;
}

export function getMaxOutwardPushForNotes(
  rig: Pick<HandRig, 'sign' | 'targetPalmSpreadX'>,
  notes: readonly NoteEvent[],
  rawX: number,
  spanNotes?: readonly NoteEvent[],
): number {
  if (notes.length === 0) return MAX_PUSH_REACH_OFFSET_X;
  const unit = rig.targetPalmSpreadX * WHITE_KEY_PITCH;
  const thumbMin = getThumbMinReachForNotes(spanNotes ?? notes);
  let maxPush = MAX_PUSH_REACH_OFFSET_X;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const f = n.finger;
    const spec = getCachedKeySpecPure(n.midi);
    const minReach =
      f === 1 ? (spec.isBlack ? Math.max(-2.65, thumbMin) : thumbMin) : REACH_MIN[f];
    const hiSigned = rig.sign * spec.x - minReach * unit;
    const allow = Math.max(0, hiSigned - rig.sign * rawX);
    if (allow < maxPush) maxPush = allow;
  }
  return maxPush;
}

export function getActiveSpanNotes(
  rig: Pick<HandRig, 'activeNotes' | 'poses' | 'poseIndex'>,
  isPlaying: boolean,
  currentBeat: number,
  effectiveBpm: number,
): readonly NoteEvent[] {
  if (!isPlaying || rig.activeNotes.length === 0) return rig.activeNotes;
  const upcoming = rig.poses?.[rig.poseIndex + 1];
  if (
    !upcoming ||
    upcoming === rig.poses[rig.poseIndex] ||
    upcoming.notes.length <= rig.activeNotes.length
  ) {
    return rig.activeNotes;
  }
  const secToAttack = ((upcoming.beat - currentBeat) * 60) / Math.max(1, effectiveBpm);
  if (secToAttack < 0 || secToAttack > 0.16) return rig.activeNotes;
  if (rig.activeNotes.some((an) => upcoming.notes.some((un) => un.id === an.id))) {
    return upcoming.notes;
  }
  return rig.activeNotes;
}

export function getMaxOutwardPushForRig(
  rig: Pick<HandRig, 'hasActive' | 'activeNotes' | 'poses' | 'poseIndex' | 'sign' | 'targetPalmSpreadX'>,
  rawX: number,
  isPlaying = false,
  currentBeat = 0,
  effectiveBpm = 120,
): number {
  if (!rig.hasActive || rig.activeNotes.length === 0) return MAX_PUSH_REACH_OFFSET_X;
  const spanNotes = getActiveSpanNotes(rig, isPlaying, currentBeat, effectiveBpm);
  return getMaxOutwardPushForNotes(rig, rig.activeNotes, rawX, spanNotes);
}

interface ReattackWindow {
  startBeat: number;
  endBeat: number;
  midi: number;
  finger: FingerNumber;
  expressGain: number;
}

interface OnsetMarker {
  beat: number;
  endBeat: number;
  expressGain: number;
  hasActiveBlack: boolean;
  hasThumbWhite: boolean;
  hasInnerSemitonePair: boolean;
  isReattack: boolean;
}

interface PrepWindow {
  prepStartBeat: number;
  attackBeat: number;
  gapSec: number;
  expressGain: number;
  isReattack: boolean;
}

interface HandIntervalMeta {
  startBeat: number;
  endBeat: number;
  regime: TrajectoryRegime;
  pose: HandPose | undefined;
  nextPose: HandPose | undefined;
  activeNotes: readonly PlannedNote[];
  holdGroupId: number;
  reattackGroupId: number;
  idleHoldGroupId: number;
  prepFromX: number;
  expressGain: number;
  parkX: number;
  isEndTailHold: boolean;
  isSubRelease: boolean;
  subAnchorX: number;
}

function makeIntervalMeta(
  startBeat: number,
  endBeat: number,
  regime: TrajectoryRegime,
  pose: HandPose | undefined,
  nextPose: HandPose | undefined,
  activeNotes: readonly PlannedNote[],
  holdGroupId: number,
  reattackGroupId: number,
  idleHoldGroupId: number,
  prepFromX: number,
  expressGain: number,
  parkX: number,
  isEndTailHold: boolean,
  isSubRelease: boolean,
  subAnchorX: number,
): HandIntervalMeta {
  return {
    startBeat,
    endBeat,
    regime,
    pose,
    nextPose,
    activeNotes,
    holdGroupId,
    reattackGroupId,
    idleHoldGroupId,
    prepFromX,
    expressGain,
    parkX,
    isEndTailHold,
    isSubRelease,
    subAnchorX,
  };
}

interface HandPlanExtra {
  reattacks: ReattackWindow[];
  onsets: OnsetMarker[];
  preps: PrepWindow[];
  hasPoses: boolean;
  finalEndBeat: number;
}

interface PlanExtra {
  secPerBeat: number;
  left: HandPlanExtra;
  right: HandPlanExtra;
  twoHandCoupled: boolean;
}

const planExtraCache = new WeakMap<TwoHandTrajectoryPlan, PlanExtra>();

function lookupDynamicMarkingAtBeat(
  dynamics: readonly DynamicEvent[],
  beat: number,
): DynamicMarking | undefined {
  let found: DynamicMarking | undefined;
  for (let i = 0; i < dynamics.length; i++) {
    if (dynamics[i].beat <= beat + BEAT_EPS) found = dynamics[i].marking;
    else break;
  }
  return found;
}

function computeNotesExpressGain(
  notes: readonly PlannedNote[],
  dynamics: readonly DynamicEvent[],
  beat: number,
): number {
  if (notes.length === 0) return 0;
  let maxVel = 0;
  for (let i = 0; i < notes.length; i++) {
    const nv = normalizeVel(notes[i].velocity);
    if (nv > maxVel) maxVel = nv;
  }
  const noteInt = mapDynIntensity(maxVel);
  if (!dynamics.length) return noteInt;
  const mark = lookupDynamicMarkingAtBeat(dynamics, beat);
  if (!mark) return noteInt;
  const markVal = MARKING_INTENSITY[mark];
  if (typeof markVal !== 'number' || !Number.isFinite(markVal)) return noteInt;
  return 0.72 * noteInt + 0.28 * markVal;
}

const CONST_EMPTY_NOTES: readonly PlannedNote[] = [];

interface ReattackCheckResult {
  isReattack: boolean;
  repeatedMidi: number;
  nextFinger: FingerNumber;
  nextVelocity: number;
}

const scratchReattackOut: ReattackCheckResult = {
  isReattack: false,
  repeatedMidi: 0,
  nextFinger: 2,
  nextVelocity: 0.65,
};

function isSameKeyReattackTransition(
  hand: Hand,
  pose: HandPose,
  activeEnd: number,
  nextPose: HandPose,
  secPerBeat: number,
  out: ReattackCheckResult = scratchReattackOut,
): ReattackCheckResult {
  out.isReattack = false;
  out.repeatedMidi = 0;
  out.nextFinger = 2;
  out.nextVelocity = 0.65;
  const stepSec = (nextPose.beat - pose.beat) * secPerBeat;
  const gapSec = (nextPose.beat - activeEnd) * secPerBeat;
  if (stepSec > Math.max(REATTACK_MAX_STEP_SEC, 0.52) || gapSec > 0.35) {
    return out;
  }
  if (pose.notes.length === 0 || nextPose.notes.length === 0) {
    return out;
  }
  let poseHasBlack = false;
  for (let k = 0; k < pose.notes.length; k++) {
    if (getCachedKeySpecPure(pose.notes[k].midi).isBlack) {
      poseHasBlack = true;
      break;
    }
  }
  let nextHasBlack = false;
  for (let k = 0; k < nextPose.notes.length; k++) {
    if (getCachedKeySpecPure(nextPose.notes[k].midi).isBlack) {
      nextHasBlack = true;
      break;
    }
  }
  let sameSet = pose.notes.length === nextPose.notes.length;
  if (sameSet) {
    for (let x = 0; x < nextPose.notes.length; x++) {
      const xm = nextPose.notes[x].midi;
      let found = false;
      for (let y = 0; y < pose.notes.length; y++) {
        if (pose.notes[y].midi === xm) {
          found = true;
          break;
        }
      }
      if (!found) {
        sameSet = false;
        break;
      }
    }
  }
  const sameSizeSmallShift =
    pose.notes.length === nextPose.notes.length &&
    Math.abs(nextPose.x - pose.x) <= WHITE_KEY_PITCH * 0.45 &&
    poseHasBlack === nextHasBlack;
  if (!sameSet && !sameSizeSmallShift) {
    return out;
  }
  for (let i = 0; i < pose.notes.length; i++) {
    const pn = pose.notes[i];
    if (pn.release >= nextPose.beat - BEAT_EPS) continue;
    for (let j = 0; j < nextPose.notes.length; j++) {
      const mn = nextPose.notes[j];
      if (mn.midi === pn.midi && mn.id !== pn.id) {
        if (mn.finger !== pn.finger) {
          if (Math.abs(mn.finger - pn.finger) > 2) continue;
          const zProbe = poseHasBlack || nextHasBlack ? KEY_BACK_Z + BLACK_KEY_DEPTH * 0.52 + 0.92 : KEY_FRONT_Z + 0.46;
          const yProbe = WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET;
          const cA = computePureSplayConeInterval(hand, pose.notes, MAX_PALM_SPREAD_X, 0, zProbe, yProbe);
          const cB = computePureSplayConeInterval(hand, nextPose.notes, MAX_PALM_SPREAD_X, 0, zProbe, yProbe);
          if (Math.max(cA.loX, cB.loX) > Math.min(cA.hiX, cB.hiX)) {
            continue;
          }
        }
        out.isReattack = true;
        out.repeatedMidi = mn.midi;
        out.nextFinger = mn.finger;
        out.nextVelocity = mn.velocity;
        return out;
      }
    }
  }
  return out;
}

function sanitizePoses(rawPoses: readonly PoseSegment[]): readonly HandPose[] {
  if (rawPoses.length === 0) return rawPoses;
  let sorted = true;
  let allValid = true;
  for (let i = 0; i < rawPoses.length; i++) {
    const p = rawPoses[i];
    if (i > 0 && p.beat < rawPoses[i - 1].beat - BEAT_EPS) sorted = false;
    if (p.notes.length === 0) {
      allValid = false;
      continue;
    }
    for (let j = 0; j < p.notes.length; j++) {
      const n = p.notes[j];
      if (
        !(n.durationBeats > 0) ||
        !(Number.isFinite(n.release) && n.release > n.startBeat) ||
        n.finger < 1 ||
        n.finger > 5
      ) {
        allValid = false;
        break;
      }
    }
    if (!allValid && !sorted) break;
  }
  if (sorted && allValid) return rawPoses as readonly HandPose[];
  const list = sorted ? rawPoses : rawPoses.slice().sort((a, b) => a.beat - b.beat);
  const out: HandPose[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const notes: PlannedNote[] = [];
    for (let j = 0; j < p.notes.length; j++) {
      const n = p.notes[j];
      const dur = n.durationBeats > 0 ? n.durationBeats : 0.05;
      const rel = Number.isFinite(n.release) && n.release > n.startBeat ? n.release : n.startBeat + dur;
      const f = (n.finger >= 1 && n.finger <= 5 ? n.finger : 3) as FingerNumber;
      notes.push(
        n.finger === f && n.release === rel && n.durationBeats === dur
          ? n
          : { ...n, finger: f, durationBeats: dur, release: rel },
      );
    }
    if (notes.length === 0) continue;
    out.push({ ...p, notes });
  }
  return out;
}

function computePoseWeightedX(hand: Hand, pose: HandPose): number {
  const sign: 1 | -1 = hand === 'right' ? 1 : -1;
  const notes = pose.notes;
  if (notes.length === 0) return pose.x;
  let minKeyX = Infinity;
  let maxKeyX = -Infinity;
  let weightedPalmX = 0;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const kx = getCachedKeySpecPure(n.midi).x;
    if (kx < minKeyX) minKeyX = kx;
    if (kx > maxKeyX) maxKeyX = kx;
    weightedPalmX += kx - FINGER_SPREAD_X[n.finger] * sign * PALM_FINGER_OFFSET_WEIGHT;
  }
  const spanKeys = (maxKeyX - minKeyX) / WHITE_KEY_PITCH;
  if (spanKeys > WIDE_MID_TRIGGER_KEYS && notes.length > 1) {
    const midpointX = 0.5 * (minKeyX + maxKeyX) + WIDE_MID_PINKY_BIAS * WHITE_KEY_PITCH * sign;
    weightedPalmX =
      weightedPalmX * WIDE_MID_W_OLD + midpointX * notes.length * WIDE_MID_W_MID;
  }
  return weightedPalmX / notes.length;
}

function poseHasFreshOnsetVsPrev(
  prevPose: HandPose | undefined,
  pose: HandPose,
): boolean {
  if (!prevPose) return true;
  for (let i = 0; i < pose.notes.length; i++) {
    const id = pose.notes[i].id;
    let found = false;
    for (let j = 0; j < prevPose.notes.length; j++) {
      if (prevPose.notes[j].id === id) {
        found = true;
        break;
      }
    }
    if (!found) return true;
  }
  return false;
}

function poseNeedsPreReleaseSplit(
  hand: Hand,
  pose: HandPose,
  nextPose: HandPose,
  hasActiveBlack: boolean,
): boolean {
  if (!poseHasFreshOnsetVsPrev(pose, nextPose)) return false;
  if (Math.abs(nextPose.x - pose.x) > 0.04) return true;
  if (
    Math.abs(computePoseWeightedX(hand, nextPose) - computePoseWeightedX(hand, pose)) >
    WHITE_KEY_PITCH * 0.8
  ) {
    return true;
  }
  let nextBlack = false;
  let nextThumbBlack = false;
  let curThumbBlack = false;
  for (let q = 0; q < pose.notes.length; q++) {
    const pn = pose.notes[q];
    if (pn.finger === 1 && getCachedKeySpecPure(pn.midi).isBlack) {
      curThumbBlack = true;
      break;
    }
  }
  for (let q = 0; q < nextPose.notes.length; q++) {
    const nn = nextPose.notes[q];
    if (getCachedKeySpecPure(nn.midi).isBlack) {
      nextBlack = true;
      if (nn.finger === 1) nextThumbBlack = true;
    }
  }
  return nextBlack !== hasActiveBlack || nextThumbBlack !== curThumbBlack;
}

function buildHandIntervals(
  hand: Hand,
  rawPoses: readonly HandPose[],
  secPerBeat: number,
  songEndBeat: number,
  lastReleaseBeat: number,
  tailEndBeat: number,
  dynamics: readonly DynamicEvent[],
): { intervals: HandIntervalMeta[]; extra: HandPlanExtra } {
  // Collapse <45ms trailing release slivers (no fresh attacks) before a fresh attack so
  // large jumps reserve physical transition time instead of jumping in 1-2ms.
  const poses: HandPose[] = [];
  for (let i = 0; i < rawPoses.length; i++) {
    const p = rawPoses[i];
    if (i > 0 && i + 1 < rawPoses.length && poses.length > 0) {
      const prev = poses[poses.length - 1];
      const next = rawPoses[i + 1];
      const sliverSec = (next.beat - p.beat) * secPerBeat;
      if (sliverSec < 0.012) {
        let fresh = false;
        const prevNotes = prev.notes;
        for (let j = 0; j < p.notes.length; j++) {
          const nid = p.notes[j].id;
          let found = false;
          for (let q = 0; q < prevNotes.length; q++) {
            if (prevNotes[q].id === nid) {
              found = true;
              break;
            }
          }
          if (!found) {
            fresh = true;
            break;
          }
        }
        if (!fresh) continue;
      }
    }
    poses.push(p);
  }
  const intervals: HandIntervalMeta[] = [];
  const reattacks: ReattackWindow[] = [];
  const onsets: OnsetMarker[] = [];
  const preps: PrepWindow[] = [];

  if (poses.length === 0) {
    intervals.push(
      makeIntervalMeta(0, tailEndBeat, 'END_TAIL', undefined, undefined, CONST_EMPTY_NOTES, -1, -1, -1, NaN, 0, NaN, true, false, NaN),
    );
    return { intervals, extra: { reattacks, onsets, preps, hasPoses: false, finalEndBeat: 0 } };
  }

  let finalEndBeat = 0;

  let nextHoldGroup = 1;
  let nextReattackGroup = 1;
  let nextIdleHoldGroup = 1;
  let activeReattackGroup = -1;

  // Initial entry interval before poses[0].beat
  if (poses[0].beat > BEAT_EPS) {
    const firstGapSec = poses[0].beat * secPerBeat;
    const firstGain = computeNotesExpressGain(poses[0].notes, dynamics, poses[0].beat);
    if (firstGapSec > IDLE_MIN_GAP_SEC) {
      const prepBeats = Math.min(IDLE_PREP_MAX_SEC, firstGapSec * 0.55) / secPerBeat;
      const prepStart = Math.max(0, poses[0].beat - prepBeats);
      if (prepStart > BEAT_EPS) {
        intervals.push(
          makeIntervalMeta(
            0,
            prepStart,
            'IDLE_PARK',
            undefined,
            poses[0],
            CONST_EMPTY_NOTES,
            -1,
            -1,
            nextIdleHoldGroup++,
            NaN,
            0,
            poses[0].x || (hand === 'left' ? -1.4 : 0.55),
            false,
            false,
            NaN,
          ),
        );
      }
      intervals.push(
        makeIntervalMeta(
          prepStart,
          poses[0].beat,
          'ACTIVE_TRANSITION',
          undefined,
          poses[0],
          CONST_EMPTY_NOTES,
          -1,
          -1,
          -1,
          NaN,
          firstGain,
          NaN,
          false,
          false,
          NaN,
        ),
      );
      preps.push({
        prepStartBeat: prepStart,
        attackBeat: poses[0].beat,
        gapSec: firstGapSec,
        expressGain: firstGain,
        isReattack: false,
      });
    } else {
      intervals.push(
        makeIntervalMeta(
          0,
          poses[0].beat,
          'ACTIVE_TRANSITION',
          undefined,
          poses[0],
          CONST_EMPTY_NOTES,
          -1,
          -1,
          -1,
          NaN,
          firstGain,
          NaN,
          false,
          false,
          NaN,
        ),
      );
      preps.push({
        prepStartBeat: 0,
        attackBeat: poses[0].beat,
        gapSec: firstGapSec,
        expressGain: firstGain,
        isReattack: false,
      });
    }
  }

  for (let i = 0; i < poses.length; i++) {
    const pose = poses[i];
    const nextPose = i + 1 < poses.length ? poses[i + 1] : undefined;
    const nextBeat = nextPose ? nextPose.beat : Infinity;

    let activeEnd = pose.beat;
    for (let j = 0; j < pose.notes.length; j++) {
      if (pose.notes[j].release > activeEnd) activeEnd = pose.notes[j].release;
    }
    activeEnd = Math.min(activeEnd, nextBeat);
    if (activeEnd <= pose.beat + BEAT_EPS) {
      activeEnd = Math.min(nextBeat, pose.beat + 0.05);
    }

    const stepSec = nextPose ? (nextPose.beat - pose.beat) * secPerBeat : Infinity;
    const rawGapSec = nextPose ? Math.max(0, (nextPose.beat - activeEnd) * secPerBeat) : Infinity;
    const nextReattack = nextPose
      ? isSameKeyReattackTransition(hand, pose, activeEnd, nextPose, secPerBeat, scratchReattackOut)
      : (() => {
          scratchReattackOut.isReattack = false;
          scratchReattackOut.repeatedMidi = 0;
          scratchReattackOut.nextFinger = 2;
          scratchReattackOut.nextVelocity = 0.65;
          return scratchReattackOut;
        })();

    if (nextPose && !nextReattack.isReattack) {
      const jumpX = Math.abs(nextPose.x - pose.x);
      let sharesNote = false;
      for (let j = 0; j < pose.notes.length && !sharesNote; j++) {
        const pid = pose.notes[j].id;
        for (let q = 0; q < nextPose.notes.length; q++) {
          if (nextPose.notes[q].id === pid) {
            sharesNote = true;
            break;
          }
        }
      }
      const rawActiveSec = (activeEnd - pose.beat) * secPerBeat;
      if (!sharesNote) {
        if (rawActiveSec < SUSTAIN_LOCK_MIN_SEC && jumpX > WHITE_KEY_PITCH * 1.15) {
          const isBigPreLeap = jumpX > WHITE_KEY_PITCH * 2.5 && stepSec < 0.36;
          const jumpKeys = jumpX / WHITE_KEY_PITCH;
          const minSmoothSec = isBigPreLeap ? clampNumber((1.875 * jumpKeys) / 60, 0.085, 0.24) : 0.056;
          const wantMoveSec = clampNumber(
            Math.max(jumpX / (WHITE_KEY_PITCH * 24), minSmoothSec),
            isBigPreLeap ? 0.085 : 0.056,
            isBigPreLeap ? 0.24 : 0.16,
          );
          if (rawGapSec < wantMoveSec) {
            const moveSec = Math.min(wantMoveSec, stepSec * (isBigPreLeap ? 0.80 : 0.62));
            const minHoldSec = isBigPreLeap
              ? Math.min(0.022, stepSec * 0.18)
              : Math.min(0.036, stepSec * 0.30);
            const earliestEnd = pose.beat + minHoldSec / secPerBeat;
            const targetEnd = nextPose.beat - moveSec / secPerBeat;
            activeEnd = Math.max(earliestEnd, Math.min(activeEnd, targetEnd));
          }
        } else if (jumpX > 0.025 && rawGapSec < 0.052) {
          const wantMoveSec = clampNumber(jumpX / (WHITE_KEY_PITCH * 28), 0.052, 0.11);
          const moveSec = Math.min(wantMoveSec, stepSec * 0.32);
          const minHoldSec = Math.min(0.05, stepSec * 0.35);
          const earliestEnd = pose.beat + minHoldSec / secPerBeat;
          const targetEnd = nextPose.beat - moveSec / secPerBeat;
          activeEnd = Math.max(earliestEnd, Math.min(activeEnd, targetEnd));
        } else if (jumpX <= 0.025 && rawGapSec > 0 && rawGapSec < 0.048) {
          activeEnd = nextPose.beat;
        }
      } else {
        let curHasBlk = false;
        for (let j = 0; j < pose.notes.length; j++) {
          if (getCachedKeySpecPure(pose.notes[j].midi).isBlack) {
            curHasBlk = true;
            break;
          }
        }
        let nextHasBlk = false;
        if (!curHasBlk) {
          for (let j = 0; j < nextPose.notes.length; j++) {
            if (getCachedKeySpecPure(nextPose.notes[j].midi).isBlack) {
              nextHasBlk = true;
              break;
            }
          }
        }
        if (!curHasBlk && nextHasBlk && rawGapSec < 0.052) {
          const moveSec = Math.min(0.052, stepSec * 0.24);
          const minHoldSec = Math.min(0.05, stepSec * 0.35);
          const earliestEnd = pose.beat + minHoldSec / secPerBeat;
          const targetEnd = nextPose.beat - moveSec / secPerBeat;
          activeEnd = Math.max(earliestEnd, Math.min(activeEnd, targetEnd));
        } else if (rawGapSec > 0 && rawGapSec < 0.048 && jumpX <= 0.025) {
          activeEnd = nextPose.beat;
        }
      }
    }

    const activeDurSec = (activeEnd - pose.beat) * secPerBeat;
    const expressGain = computeNotesExpressGain(pose.notes, dynamics, pose.beat);

    let hasActiveBlack = false;
    let hasThumbWhite = false;
    let hasInnerSemitonePair = false;
    for (let j = 0; j < pose.notes.length; j++) {
      const n = pose.notes[j];
      const spec = getCachedKeySpecPure(n.midi);
      if (spec.isBlack) hasActiveBlack = true;
      else if (n.finger === 1) hasThumbWhite = true;
    }
    if (hasActiveBlack && pose.notes.length >= 2) {
      for (let a = 0; a < pose.notes.length && !hasInnerSemitonePair; a++) {
        const sA = getCachedKeySpecPure(pose.notes[a].midi);
        for (let b = a + 1; b < pose.notes.length; b++) {
          const sB = getCachedKeySpecPure(pose.notes[b].midi);
          if (
            Math.abs(sB.x - sA.x) < 0.17 &&
            sA.isBlack !== sB.isBlack &&
            Math.abs(pose.notes[b].finger - pose.notes[a].finger) === 1
          ) {
            hasInnerSemitonePair = true;
            break;
          }
        }
      }
    }

    // Reattack check already computed above; enter/continue SAME_KEY_REATTACK burst
    const startsReattackGroup = nextReattack.isReattack && activeReattackGroup < 0;
    if (startsReattackGroup) {
      activeReattackGroup = nextReattackGroup++;
    }
    const curReattackGroup = activeReattackGroup;

    // Check if this is a fresh attack vs continuation of held notes
    const prevPose = i > 0 ? poses[i - 1] : undefined;
    let hasFreshAttack = false;
    let anyHeld = false;
    let freshVel = 0;
    const prevNotes = prevPose?.notes;
    for (let j = 0; j < pose.notes.length; j++) {
      const n = pose.notes[j];
      let held = false;
      if (prevNotes) {
        for (let q = 0; q < prevNotes.length; q++) {
          if (prevNotes[q].id === n.id) {
            held = true;
            break;
          }
        }
      }
      if (held) {
        anyHeld = true;
      } else {
        hasFreshAttack = true;
        const nv = normalizeVel(n.velocity);
        if (nv > freshVel) freshVel = nv;
      }
    }
    if (hasFreshAttack) {
      const onsetGain =
        freshVel > 0 && prevNotes && anyHeld
          ? computeNotesExpressGain(
              pose.notes.filter((n) => {
                for (let q = 0; q < prevNotes.length; q++) if (prevNotes[q].id === n.id) return false;
                return true;
              }),
              dynamics,
              pose.beat,
            )
          : expressGain;
      onsets.push({
        beat: pose.beat,
        endBeat: activeEnd,
        expressGain: onsetGain,
        hasActiveBlack,
        hasThumbWhite,
        hasInnerSemitonePair,
        isReattack: curReattackGroup >= 0,
      });
    }

    let splitBeats: number[] | null = null;
    if (pose.notes.length > 1 && curReattackGroup < 0) {
      const minSubBeats = 0.04 / secPerBeat;
      for (let j = 0; j < pose.notes.length; j++) {
        const r = pose.notes[j].release;
        if (r > pose.beat + minSubBeats && r < activeEnd - minSubBeats) {
          if (!splitBeats) splitBeats = [r];
          else if (!splitBeats.some((b) => Math.abs(b - r) <= BEAT_EPS)) splitBeats.push(r);
        }
      }
      if (splitBeats && splitBeats.length > 1) splitBeats.sort((a, b) => a - b);
    }

    if (!splitBeats) {
      const isSustain = activeDurSec >= SUSTAIN_LOCK_MIN_SEC && curReattackGroup < 0;
      const nextStartsDirectly = !!nextPose && nextPose.beat <= activeEnd + BEAT_EPS;
      const doPreSplit =
        isSustain &&
        nextStartsDirectly &&
        activeDurSec >= 0.36 &&
        !nextReattack.isReattack &&
        nextPose !== undefined &&
        poseNeedsPreReleaseSplit(hand, pose, nextPose, hasActiveBlack);
      if (doPreSplit && nextPose) {
        const curWX = computePoseWeightedX(hand, pose);
        const nxtWX = computePoseWeightedX(hand, nextPose);
        const jumpX = Math.max(Math.abs(nextPose.x - pose.x), Math.abs(nxtWX - curWX));
        const desiredPreSec = Math.max(0.055, Math.min(0.092, jumpX / (WHITE_KEY_PITCH * 30)));
        const maxAllowedPre = Math.max(0, activeDurSec - SUSTAIN_LOCK_MIN_SEC);
        const preTransSec = Math.min(
          0.092,
          maxAllowedPre,
          Math.max(desiredPreSec, Math.min(0.088, activeDurSec * 0.2)),
        );
        const holdEndBeat = activeEnd - preTransSec / secPerBeat;
        if (holdEndBeat > pose.beat + BEAT_EPS && holdEndBeat < activeEnd - BEAT_EPS) {
          const holdGroupId = nextHoldGroup++;
          intervals.push(
            makeIntervalMeta(
              pose.beat,
              holdEndBeat,
              'SUSTAIN_LOCK',
              pose,
              nextPose,
              pose.notes,
              holdGroupId,
              -1,
              -1,
              NaN,
              expressGain,
              NaN,
              false,
              false,
              NaN,
            ),
          );
          intervals.push(
            makeIntervalMeta(
              holdEndBeat,
              activeEnd,
              'ACTIVE_TRANSITION',
              pose,
              nextPose,
              pose.notes,
              -1,
              -1,
              -1,
              NaN,
              expressGain,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        } else {
          intervals.push(
            makeIntervalMeta(
              pose.beat,
              activeEnd,
              'SUSTAIN_LOCK',
              pose,
              nextPose,
              pose.notes,
              nextHoldGroup++,
              -1,
              -1,
              NaN,
              expressGain,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        }
      } else {
        const holdGroupId = isSustain ? nextHoldGroup++ : -1;
        const activeRegime: TrajectoryRegime =
          curReattackGroup >= 0
            ? 'SAME_KEY_REATTACK'
            : isSustain
              ? 'SUSTAIN_LOCK'
              : 'ACTIVE_TRANSITION';

        intervals.push(
          makeIntervalMeta(
            pose.beat,
            activeEnd,
            activeRegime,
            pose,
            nextPose,
            pose.notes,
            holdGroupId,
            curReattackGroup,
            -1,
            NaN,
            expressGain,
            NaN,
            false,
            false,
            NaN,
          ),
        );
      }
    } else {
      let curStart = pose.beat;
      for (let s = 0; s <= splitBeats.length; s++) {
        const curEnd = s < splitBeats.length ? splitBeats[s] : activeEnd;
        if (curEnd <= curStart + BEAT_EPS) continue;
        const subNotes =
          s === 0 ? pose.notes : pose.notes.filter((n) => n.release > curStart + BEAT_EPS);
        if (subNotes.length === 0) break;
        const subDurSec = (curEnd - curStart) * secPerBeat;
        const subSustain = subDurSec >= SUSTAIN_LOCK_MIN_SEC;
        const fullChord = subNotes.length === pose.notes.length;
        const subGain = fullChord ? expressGain : computeNotesExpressGain(subNotes, dynamics, curStart);
        let subAnchorX = !fullChord && subNotes.length >= 2 ? pose.x : NaN;
        if (!fullChord && !subSustain && subDurSec < 0.14 && nextPose && nextPose.beat - curEnd <= 0.08 / secPerBeat) {
          let sharesWithNext = false;
          for (let q = 0; q < subNotes.length && !sharesWithNext; q++) {
            const sid = subNotes[q].id;
            for (let p2 = 0; p2 < nextPose.notes.length; p2++) {
              if (nextPose.notes[p2].id === sid) { sharesWithNext = true; break; }
            }
          }
          if (sharesWithNext) {
            subAnchorX = lerpNumber(pose.x, nextPose.x, 0.55);
          }
        }
        const nextSubNeedsSplit =
          s + 1 <= splitBeats.length && curEnd < activeEnd - BEAT_EPS
            ? true
            : !!nextPose &&
              !nextReattack.isReattack &&
              nextPose.beat <= activeEnd + BEAT_EPS &&
              poseNeedsPreReleaseSplit(hand, pose, nextPose, hasActiveBlack);
        const subRemainingSec = subDurSec;
        const subRemainingSustain = subSustain;
        if (subRemainingSustain && subRemainingSec >= 0.35 && nextSubNeedsSplit) {
          const preTransSec = Math.min(0.088, Math.max(0.055, subRemainingSec * 0.2), Math.max(0, subRemainingSec - SUSTAIN_LOCK_MIN_SEC));
          const holdEndBeat = curEnd - preTransSec / secPerBeat;
          if (holdEndBeat > curStart + BEAT_EPS && holdEndBeat < curEnd - BEAT_EPS) {
            intervals.push(
              makeIntervalMeta(
                curStart,
                holdEndBeat,
                'SUSTAIN_LOCK',
                fullChord ? pose : undefined,
                nextPose,
                subNotes,
                nextHoldGroup++,
                -1,
                -1,
                NaN,
                subGain,
                NaN,
                false,
                !fullChord,
                subAnchorX,
              ),
            );
            intervals.push(
              makeIntervalMeta(
                holdEndBeat,
                curEnd,
                'ACTIVE_TRANSITION',
                fullChord ? pose : undefined,
                nextPose,
                subNotes,
                -1,
                -1,
                -1,
                NaN,
                subGain,
                NaN,
                false,
                !fullChord,
                subAnchorX,
              ),
            );
            curStart = curEnd;
            continue;
          }
        }
        intervals.push(
          makeIntervalMeta(
            curStart,
            curEnd,
            subRemainingSustain ? 'SUSTAIN_LOCK' : 'ACTIVE_TRANSITION',
            fullChord ? pose : undefined,
            nextPose,
            subNotes,
            subRemainingSustain ? nextHoldGroup++ : -1,
            -1,
            -1,
            NaN,
            subGain,
            NaN,
            false,
            !fullChord,
            subAnchorX,
          ),
        );
        curStart = curEnd;
      }
    }

    if (nextPose) {
      if (nextPose.beat > activeEnd + BEAT_EPS) {
        const gapBeats = nextPose.beat - activeEnd;
        const gapSec = gapBeats * secPerBeat;
        const nextGain = computeNotesExpressGain(nextPose.notes, dynamics, nextPose.beat);

        if (nextReattack.isReattack) {
          reattacks.push({
            startBeat: activeEnd,
            endBeat: nextPose.beat,
            midi: nextReattack.repeatedMidi,
            finger: nextReattack.nextFinger,
            expressGain: mapDynIntensity(nextReattack.nextVelocity),
          });
          intervals.push(
            makeIntervalMeta(
              activeEnd,
              nextPose.beat,
              'SAME_KEY_REATTACK',
              pose,
              nextPose,
              CONST_EMPTY_NOTES,
              -1,
              curReattackGroup,
              -1,
              NaN,
              mapDynIntensity(nextReattack.nextVelocity),
              NaN,
              false,
              false,
              NaN,
            ),
          );
          preps.push({
            prepStartBeat: activeEnd,
            attackBeat: nextPose.beat,
            gapSec,
            expressGain: nextGain,
            isReattack: true,
          });
        } else {
          activeReattackGroup = -1;
          if (gapSec > IDLE_MIN_GAP_SEC) {
            const leapKeys = Math.abs(nextPose.x - pose.x) / WHITE_KEY_PITCH;
            const prepCapSec = leapKeys > 4.5
              ? clampNumber(leapKeys * 0.032, IDLE_PREP_MAX_SEC, 0.34)
              : IDLE_PREP_MAX_SEC;
            const prepSec = Math.min(prepCapSec, 0.55 * gapSec);
            const prepBeats = prepSec / secPerBeat;
            const settleSec = Math.min(IDLE_SETTLE_SEC, gapSec * 0.4);
            const settleBeats = Math.min(settleSec / secPerBeat, Math.max(1e-4, gapBeats - prepBeats - 1e-4));
            const settleEnd = activeEnd + settleBeats;
            const prepStart = Math.max(settleEnd, nextPose.beat - prepBeats);

            intervals.push(
              makeIntervalMeta(
                activeEnd,
                settleEnd,
                'IDLE_PARK',
                pose,
                nextPose,
                CONST_EMPTY_NOTES,
                -1,
                -1,
                -1,
                NaN,
                0,
                NaN,
                false,
                false,
                NaN,
              ),
            );
            if (prepStart > settleEnd + BEAT_EPS) {
              intervals.push(
                makeIntervalMeta(
                  settleEnd,
                  prepStart,
                  'IDLE_PARK',
                  pose,
                  nextPose,
                  CONST_EMPTY_NOTES,
                  -1,
                  -1,
                  nextIdleHoldGroup++,
                  NaN,
                  0,
                  NaN,
                  false,
                  false,
                  NaN,
                ),
              );
            }
            intervals.push(
              makeIntervalMeta(
                prepStart,
                nextPose.beat,
                'ACTIVE_TRANSITION',
                pose,
                nextPose,
                CONST_EMPTY_NOTES,
                -1,
                -1,
                -1,
                NaN,
                nextGain,
                NaN,
                false,
                false,
                NaN,
              ),
            );
            preps.push({
              prepStartBeat: prepStart,
              attackBeat: nextPose.beat,
              gapSec,
              expressGain: nextGain,
              isReattack: false,
            });
          } else {
            intervals.push(
              makeIntervalMeta(
                activeEnd,
                nextPose.beat,
                'ACTIVE_TRANSITION',
                pose,
                nextPose,
                CONST_EMPTY_NOTES,
                -1,
                -1,
                -1,
                NaN,
                nextGain,
                NaN,
                false,
                false,
                NaN,
              ),
            );
            preps.push({
              prepStartBeat: activeEnd,
              attackBeat: nextPose.beat,
              gapSec,
              expressGain: nextGain,
              isReattack: false,
            });
          }
        }
      } else {
        if (!nextReattack.isReattack) {
          activeReattackGroup = -1;
        }
      }
    } else {
      activeReattackGroup = -1;
      // Last pose -> settle cleanly as IDLE_PARK only if the opposite hand keeps playing well beyond lastReleaseBeat, else END_TAIL
      const tailStart = activeEnd;
      finalEndBeat = tailStart;
      const earlyGapSec = (Math.max(tailStart, lastReleaseBeat) - tailStart) * secPerBeat;
      if (earlyGapSec > 1.2) {
        const settleEnd = Math.min(songEndBeat, tailStart + IDLE_SETTLE_SEC / secPerBeat);
        if (settleEnd > tailStart + BEAT_EPS) {
          intervals.push(
            makeIntervalMeta(
              tailStart,
              settleEnd,
              'IDLE_PARK',
              pose,
              undefined,
              CONST_EMPTY_NOTES,
              -1,
              -1,
              -1,
              NaN,
              0,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        }
        if (songEndBeat > settleEnd + BEAT_EPS) {
          intervals.push(
            makeIntervalMeta(
              settleEnd,
              songEndBeat,
              'IDLE_PARK',
              pose,
              undefined,
              CONST_EMPTY_NOTES,
              -1,
              -1,
              nextIdleHoldGroup++,
              NaN,
              0,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        }
        if (tailEndBeat > songEndBeat + BEAT_EPS) {
          intervals.push(
            makeIntervalMeta(
              songEndBeat,
              tailEndBeat,
              'END_TAIL',
              pose,
              undefined,
              CONST_EMPTY_NOTES,
              -1,
              -1,
              -1,
              NaN,
              0,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        }
      } else {
        const tailSpanBeats = Math.max(END_TAIL_SEC / secPerBeat, tailEndBeat - tailStart);
        const easeBeats = Math.min(tailSpanBeats, Math.max(0.65 / secPerBeat, END_TAIL_SEC / secPerBeat));
        const settleEnd = Math.min(tailEndBeat, tailStart + easeBeats);
        if (settleEnd > tailStart + BEAT_EPS) {
          intervals.push(
            makeIntervalMeta(
              tailStart,
              settleEnd,
              'END_TAIL',
              pose,
              undefined,
              CONST_EMPTY_NOTES,
              -1,
              -1,
              -1,
              NaN,
              0,
              NaN,
              false,
              false,
              NaN,
            ),
          );
        }
        if (tailEndBeat > settleEnd + BEAT_EPS) {
          intervals.push(
            makeIntervalMeta(
              settleEnd,
              tailEndBeat,
              'END_TAIL',
              pose,
              undefined,
              CONST_EMPTY_NOTES,
              -1,
              -1,
              -1,
              NaN,
              0,
              NaN,
              true,
              false,
              NaN,
            ),
          );
        }
      }
    }
  }

  return { intervals, extra: { reattacks, onsets, preps, hasPoses: true, finalEndBeat } };
}

const CONST_EMPTY_X_BOUNDS: [number, number] = [KEY_MIN_X - 0.6, KEY_MAX_X + 0.6];
const CONST_IDLE_TRANS_X_BOUNDS: [number, number] = [KEY_MIN_X - 0.35, KEY_MAX_X + 0.35];
const CONST_EMPTY_Y_BOUNDS: [number, number] = [WHITE_KEY_TOP_Y + PALM_MIN_Y_OFFSET, WHITE_KEY_TOP_Y + 1.25];
const CONST_EMPTY_Z_BOUNDS: [number, number] = [KEY_BACK_Z + 0.85, KEY_FRONT_Z + 1.45];
const CONST_SPREAD_BOUNDS: [number, number] = [1.0, MAX_PALM_SPREAD_X];
const CONST_YAW_BOUNDS: [number, number] = [-MAX_COLLISION_YAW_RAD, MAX_COLLISION_YAW_RAD];
const CONST_PITCH_BOUNDS: [number, number] = [-0.08, 0.08];
const CONST_ROLL_BOUNDS: [number, number] = [-0.1, 0.1];
const ZERO_CHANNEL_CONST: SplineChannel8 = (() => {
  const a: SplineChannel8 = [0.5, 0, 0, 0, 0, 0, 0, 0];
  a[0] = 0;
  return a;
})();

let thomasCap = 0;
let thomasSub = new Float64Array(0);
let thomasDiag = new Float64Array(0);
let thomasSup = new Float64Array(0);
let thomasRhs = new Float64Array(0);
let thomasSol = new Float64Array(0);

function ensureThomasScratch(n: number): void {
  if (n <= thomasCap) return;
  thomasCap = Math.max(n, 256);
  thomasSub = new Float64Array(thomasCap);
  thomasDiag = new Float64Array(thomasCap);
  thomasSup = new Float64Array(thomasCap);
  thomasRhs = new Float64Array(thomasCap);
  thomasSol = new Float64Array(thomasCap);
}

const SPLAY_TAN_LO: Record<Hand, Float64Array> = {
  left: new Float64Array(12),
  right: new Float64Array(12),
};
const SPLAY_TAN_HI: Record<Hand, Float64Array> = {
  left: new Float64Array(12),
  right: new Float64Array(12),
};
for (const h of ['left', 'right'] as const) {
  const specs = DEFAULT_HAND_FINGER_SPECS[h];
  for (let f = 1 as FingerNumber; f <= 5; f = (f + 1) as FingerNumber) {
    for (let blk = 0; blk <= 1; blk++) {
      const cap = ACTIVE_MAX_SPLAY_RAD[f] - (blk ? 0.025 : 0.042);
      const yLo = Math.max(-1.26, specs[f].restYaw - cap);
      const yHi = Math.min(1.26, specs[f].restYaw + cap);
      SPLAY_TAN_LO[h][f * 2 + blk] = Math.tan(yLo);
      SPLAY_TAN_HI[h][f * 2 + blk] = Math.tan(yHi);
    }
  }
}

const scratchConeOut = { loX: 0, hiX: 0 };
const scratchBoundsOut = { loX: 0, hiX: 0 };

function computeActiveXBounds(
  sign: 1 | -1,
  activeNotes: readonly PlannedNote[],
  curSpread: number,
  out: { loX: number; hiX: number },
): void {
  const unit = curSpread * WHITE_KEY_PITCH;
  const thumbMin = getThumbMinReachForNotes(activeNotes);
  let loSigned = -Infinity;
  let hiSigned = Infinity;
  for (let i = 0; i < activeNotes.length; i++) {
    const n = activeNotes[i];
    const f = n.finger;
    const spec = getCachedKeySpecPure(n.midi);
    const minReach =
      f === 1 ? (spec.isBlack ? Math.max(-2.65, thumbMin) : thumbMin) : REACH_MIN[f];
    const kx = sign * spec.x;
    const loN = kx - REACH_MAX[f] * unit;
    const hiN = kx - minReach * unit;
    if (loN > loSigned) loSigned = loN;
    if (hiN < hiSigned) hiSigned = hiN;
  }
  if (sign === 1) {
    out.loX = loSigned;
    out.hiX = hiSigned;
  } else {
    out.loX = -hiSigned;
    out.hiX = -loSigned;
  }
}

function computePureSplayConeInterval(
  hand: Hand,
  activeNotes: readonly PlannedNote[],
  spreadX: number,
  yaw: number,
  palmZ: number,
  palmY: number,
  out: { loX: number; hiX: number } = { loX: 0, hiX: 0 },
): { loX: number; hiX: number } {
  const specs = DEFAULT_HAND_FINGER_SPECS[hand];
  let loX = -Infinity;
  let hiX = Infinity;
  const cosY = yaw === 0 ? 1 : Math.cos(yaw);
  const sinY = yaw === 0 ? 0 : Math.sin(yaw);
  for (let i = 0; i < activeNotes.length; i++) {
    const n = activeNotes[i];
    const f = n.finger;
    const fSpec = specs[f];
    const kSpec = getCachedKeySpecPure(n.midi);
    const pc = ((n.midi % 12) + 12) % 12;
    const thumbCanGoDeep = pc === 0 || pc === 4 || pc === 5 || pc === 11;
    const strikeY =
      (kSpec.isBlack ? WHITE_KEY_TOP_Y + BLACK_KEY_HEIGHT : WHITE_KEY_TOP_Y) - 0.06 + ACTIVE_TIP_Y_PAD[f];
    const keyFrontLim = kSpec.isBlack ? KEY_BACK_Z + BLACK_KEY_DEPTH - 0.055 : KEY_FRONT_Z - 0.05;
    const keyBackLim = kSpec.isBlack
      ? KEY_BACK_Z + 0.08
      : f === 1 && !thumbCanGoDeep
        ? BLACK_KEY_FRONT_Z + SIDE_CLIP_RZ[1] + 0.015
        : KEY_BACK_Z + 0.24;
    const strikeZ = kSpec.isBlack
      ? f === 1
        ? KEY_BACK_Z + BLACK_KEY_DEPTH - 0.06
        : KEY_BACK_Z + BLACK_KEY_DEPTH * 0.52
      : KEY_FRONT_Z + WHITE_STRIKE_Z_OFFSET[f];
    const j0xW = fSpec.j0Aligned.x * HAND_SCALE * spreadX;
    const j0yW = fSpec.j0Aligned.y * HAND_SCALE;
    const j0zW = fSpec.j0Aligned.z * HAND_SCALE;
    const totalScene = (fSpec.lengths[0] + fSpec.lengths[1] + fSpec.lengths[2]) * HAND_SCALE;
    const dy = strikeY - (palmY + j0yW);
    const maxHoriz = Math.sqrt(Math.max(0.06, totalScene * 0.94 * (totalScene * 0.94) - dy * dy));
    const j0zWorld = palmZ + j0zW * cosY - j0xW * sinY;
    const dzFront = Math.max(0.20, j0zWorld - keyFrontLim);
    const dzBack = Math.max(0.26, j0zWorld - keyBackLim);
    const dzNominal = clampNumber(j0zWorld - strikeZ, dzFront, Math.min(dzBack, maxHoriz * 0.94));
    const dzForLen = Math.min(dzNominal, maxHoriz * 0.90);
    const maxLatLen = Math.sqrt(Math.max(0.04, maxHoriz * maxHoriz - dzForLen * dzForLen));
    const blkIdx = kSpec.isBlack ? 1 : 0;
    const tanLo = SPLAY_TAN_LO[hand][f * 2 + blkIdx];
    const tanHi = SPLAY_TAN_HI[hand][f * 2 + blkIdx];
    const minDx = Math.max(-maxLatLen, dzNominal * tanLo) * spreadX;
    const maxDx = Math.min(maxLatLen, dzNominal * tanHi) * spreadX;
    const localZ = j0zW - dzNominal;
    const relMinX = (j0xW + minDx) * cosY + localZ * sinY;
    const relMaxX = (j0xW + maxDx) * cosY + localZ * sinY;
    const loN = kSpec.x - Math.max(relMinX, relMaxX);
    const hiN = kSpec.x - Math.min(relMinX, relMaxX);
    if (loN > loX) loX = loN;
    if (hiN < hiX) hiX = hiN;
  }
  out.loX = loX;
  out.hiX = hiX;
  return out;
}

function makeCorridorBox(
  x: AxisBounds,
  y: AxisBounds,
  z: AxisBounds,
  spreadX: AxisBounds,
  yaw: AxisBounds,
  pitch: AxisBounds,
  roll: AxisBounds,
  plannedX: number,
  preferredX: number,
  preferredY: number,
  preferredZ: number,
  preferredSpreadX: number,
  preferredYaw: number,
  preferredPitch: number,
  preferredRoll: number,
  activeNotes: readonly PlannedNote[],
  regime: TrajectoryRegime,
  holdLock: boolean,
): HandCorridorBox {
  return {
    x,
    y,
    z,
    spreadX,
    yaw,
    pitch,
    roll,
    plannedX,
    preferredX,
    preferredY,
    preferredZ,
    preferredSpreadX,
    preferredYaw,
    preferredPitch,
    preferredRoll,
    activeNotes,
    regime,
    holdLock,
  };
}

function cloneCorridorBox(b: HandCorridorBox): HandCorridorBox {
  return makeCorridorBox(
    b.x,
    b.y,
    b.z,
    b.spreadX,
    b.yaw,
    b.pitch,
    b.roll,
    b.plannedX,
    b.preferredX,
    b.preferredY,
    b.preferredZ,
    b.preferredSpreadX,
    b.preferredYaw,
    b.preferredPitch,
    b.preferredRoll,
    b.activeNotes,
    b.regime,
    b.holdLock,
  );
}

const scratchSplaySearchOut = new Float64Array(4); // [coneLo, coneHi, spreadX, prefYaw]

function searchActiveYawConeTop(
  hand: Hand,
  activeNotes: readonly PlannedNote[],
  initSpreadX: number,
  preferredZ: number,
  preferredY: number,
): void {
  let spreadX = initSpreadX;
  let prefYaw = 0;
  computePureSplayConeInterval(hand, activeNotes, spreadX, prefYaw, preferredZ, preferredY, scratchConeOut);
  let coneLo = scratchConeOut.loX;
  let coneHi = scratchConeOut.hiX;
  if (coneLo > coneHi && spreadX < MAX_PALM_SPREAD_X) {
    computePureSplayConeInterval(
      hand,
      activeNotes,
      MAX_PALM_SPREAD_X,
      prefYaw,
      preferredZ,
      preferredY,
      scratchConeOut,
    );
    if (scratchConeOut.loX - scratchConeOut.hiX < coneLo - coneHi) {
      spreadX = MAX_PALM_SPREAD_X;
      coneLo = scratchConeOut.loX;
      coneHi = scratchConeOut.hiX;
    }
  }
  if (coneLo > coneHi && activeNotes.length >= 2) {
    let bestGap = coneLo - coneHi;
    let bestYaw = prefYaw;
    let bestLo = coneLo;
    let bestHi = coneHi;
    for (let k = -12; k <= 12; k++) {
      const candYaw = k * 0.02;
      computePureSplayConeInterval(hand, activeNotes, spreadX, candYaw, preferredZ, preferredY, scratchConeOut);
      const gap = Math.max(0, scratchConeOut.loX - scratchConeOut.hiX);
      if (
        gap < bestGap - 1e-4 ||
        (gap <= 1e-4 && bestGap <= 1e-4 && Math.abs(candYaw) < Math.abs(bestYaw))
      ) {
        bestGap = gap;
        bestYaw = candYaw;
        bestLo = scratchConeOut.loX;
        bestHi = scratchConeOut.hiX;
      }
    }
    if (bestGap <= 1e-4 && Math.abs(bestYaw) > 1e-4) {
      let loY = 0;
      let hiY = bestYaw;
      for (let b = 0; b < 6; b++) {
        const midY = 0.5 * (loY + hiY);
        computePureSplayConeInterval(hand, activeNotes, spreadX, midY, preferredZ, preferredY, scratchConeOut);
        if (scratchConeOut.loX <= scratchConeOut.hiX) {
          hiY = midY;
          bestYaw = midY;
          bestLo = scratchConeOut.loX;
          bestHi = scratchConeOut.hiX;
        } else {
          loY = midY;
        }
      }
    }
    prefYaw = bestYaw;
    coneLo = bestLo;
    coneHi = bestHi;
  }
  scratchSplaySearchOut[0] = coneLo;
  scratchSplaySearchOut[1] = coneHi;
  scratchSplaySearchOut[2] = spreadX;
  scratchSplaySearchOut[3] = prefYaw;
}

function computeEmptyCorridorBox(
  hand: Hand,
  beat: number,
  iv: HandIntervalMeta,
  secPerBeat: number,
): HandCorridorBox {
  const sign: 1 | -1 = hand === 'right' ? 1 : -1;
  const isEndTail = iv.regime === 'END_TAIL';
  const isIdleHold = iv.idleHoldGroupId > 0;
  const span = Math.max(1e-5, iv.endBeat - iv.startBeat);
  const u = clampNumber((beat - iv.startBeat) / span, 0, 1);
  const s = smoothstepNumber(u, 0, 1);
  const defaultRestX = hand === 'left' ? -1.4 : 0.55;
  const baseNeutral =
    hand === 'left' ? -BOTH_IDLE_PALM_SEPARATION_X * 0.5 : BOTH_IDLE_PALM_SEPARATION_X * 0.5;
  const neutralTailX = iv.pose
    ? clampNumber(baseNeutral, iv.pose.x - WHITE_KEY_PITCH * 7.5, iv.pose.x + WHITE_KEY_PITCH * 7.5)
    : baseNeutral;
  let restX: number;
  let xBounds: [number, number] = CONST_EMPTY_X_BOUNDS;
  if (isEndTail) {
    restX = !iv.isEndTailHold && iv.pose ? lerpNumber(iv.pose.x, neutralTailX, s) : neutralTailX;
  } else if (iv.regime === 'IDLE_PARK') {
    const parkTargetX = Number.isFinite(iv.parkX) ? iv.parkX : iv.pose?.x ?? iv.nextPose?.x ?? defaultRestX;
    restX = !isIdleHold && iv.pose ? lerpNumber(iv.pose.x, parkTargetX, s) : parkTargetX;
  } else if (iv.startBeat === 0 && !iv.pose) {
    restX = iv.nextPose?.x ?? defaultRestX;
    xBounds = CONST_EMPTY_X_BOUNDS;
  } else {
    const startX = Number.isFinite(iv.prepFromX) ? iv.prepFromX : iv.pose?.x ?? iv.nextPose?.x ?? defaultRestX;
    const targetX = iv.nextPose?.x ?? startX;
    restX = lerpNumber(startX, targetX, s);
    const tWin = Math.min(Math.max(0, beat - iv.startBeat), Math.max(0, iv.endBeat - beat)) * secPerBeat;
    const maxDev = 40 * WHITE_KEY_PITCH * tWin + 0.02;
    const envLo = Math.max(Math.min(startX, targetX) - 0.10, restX - maxDev);
    const envHi = Math.min(Math.max(startX, targetX) + 0.10, restX + maxDev);
    const clampedLo = clampNumber(Math.min(envLo, restX), KEY_MIN_X - 0.35, KEY_MAX_X + 0.35);
    const clampedHi = clampNumber(Math.max(envHi, restX), KEY_MIN_X - 0.35, KEY_MAX_X + 0.35);
    if (clampedLo === KEY_MIN_X - 0.35 && clampedHi === KEY_MAX_X + 0.35) {
      xBounds = CONST_IDLE_TRANS_X_BOUNDS;
    } else {
      xBounds = [clampedLo, clampedHi];
    }
  }
  const clampedX = clampNumber(restX, KEY_MIN_X - 0.35, KEY_MAX_X + 0.35);
  const basePrefZ = KEY_FRONT_Z + PALM_BASE_Z_OFFSET;
  const estimatePosePrefZ = (pose?: HandPose): number => {
    if (!pose || pose.notes.length === 0) return basePrefZ;
    let hasBlack = false;
    let hasThumbBlack = false;
    for (let i = 0; i < pose.notes.length; i++) {
      const n = pose.notes[i];
      if (getCachedKeySpecPure(n.midi).isBlack) {
        hasBlack = true;
        if (n.finger === 1) hasThumbBlack = true;
      }
    }
    if (hasThumbBlack) return basePrefZ + BLACK_SHIFT_THUMB_Z - 0.10;
    if (hasBlack) return basePrefZ - Math.abs(BLACK_SHIFT_Z);
    return basePrefZ;
  };
  let prefZ = basePrefZ;
  if (iv.regime === 'ACTIVE_TRANSITION' && !isEndTail && !isIdleHold) {
    const startZ = estimatePosePrefZ(iv.pose);
    const targetZ = estimatePosePrefZ(iv.nextPose);
    prefZ = lerpNumber(startZ, targetZ, s);
  } else if (isEndTail && !iv.isEndTailHold && iv.pose) {
    prefZ = lerpNumber(estimatePosePrefZ(iv.pose), basePrefZ, s);
  } else if (iv.regime === 'IDLE_PARK' && !isIdleHold && iv.pose) {
    prefZ = lerpNumber(estimatePosePrefZ(iv.pose), basePrefZ, s);
  }
  const prefY = WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET + 0.1;
  return makeCorridorBox(
    xBounds,
    CONST_EMPTY_Y_BOUNDS,
    CONST_EMPTY_Z_BOUNDS,
    CONST_SPREAD_BOUNDS,
    CONST_YAW_BOUNDS,
    CONST_PITCH_BOUNDS,
    CONST_ROLL_BOUNDS,
    clampedX,
    clampedX,
    prefY,
    prefZ,
    1.0,
    0,
    isEndTail ? 0 : PALM_BASE_PITCH + 0.02,
    isEndTail ? 0 : -sign * PALM_BASE_ROLL,
    CONST_EMPTY_NOTES,
    iv.regime,
    isIdleHold || (isEndTail && !!iv.isEndTailHold),
  );
}

function computeActiveCorridorBox(hand: Hand, iv: HandIntervalMeta): HandCorridorBox {
  const sign: 1 | -1 = hand === 'right' ? 1 : -1;
  const activeNotes = iv.activeNotes;

  // Active chord/note corridor from activeNotes
  let minKeyX = Infinity;
  let maxKeyX = -Infinity;
  let anyBlack = false;
  let thumbBlack = false;
  let pinkyBlack = false;
  let thumbWhite = false;

  for (let i = 0; i < activeNotes.length; i++) {
    const n = activeNotes[i];
    const spec = getCachedKeySpecPure(n.midi);
    if (spec.x < minKeyX) minKeyX = spec.x;
    if (spec.x > maxKeyX) maxKeyX = spec.x;
    if (spec.isBlack) {
      anyBlack = true;
      if (n.finger === 1) thumbBlack = true;
      if (n.finger === 5) pinkyBlack = true;
    } else if (n.finger === 1) {
      thumbWhite = true;
    }
  }

  const spanKeys = (maxKeyX - minKeyX) / WHITE_KEY_PITCH;
  const wideT = clampNumber((spanKeys - WIDE_SPAN_START) / WIDE_SPAN_RANGE, 0, 1);
  let spreadX = clampNumber(
    iv.pose?.spread ?? 1.0 + wideT * WIDE_SPREAD_GAIN,
    1.0,
    MAX_PALM_SPREAD_X,
  );

  let hasInnerSemitonePair = false;
  if (anyBlack && !thumbBlack && !pinkyBlack && activeNotes.length >= 2) {
    for (let a = 0; a < activeNotes.length && !hasInnerSemitonePair; a++) {
      const sA = getCachedKeySpecPure(activeNotes[a].midi);
      for (let b = a + 1; b < activeNotes.length; b++) {
        const sB = getCachedKeySpecPure(activeNotes[b].midi);
        if (
          Math.abs(sB.x - sA.x) < 0.17 &&
          sA.isBlack !== sB.isBlack &&
          Math.abs(activeNotes[b].finger - activeNotes[a].finger) === 1
        ) {
          hasInnerSemitonePair = true;
          break;
        }
      }
    }
  }

  computeActiveXBounds(sign, activeNotes, spreadX, scratchBoundsOut);
  let bLoX = scratchBoundsOut.loX;
  let bHiX = scratchBoundsOut.hiX;
  if (bLoX > bHiX && spreadX < MAX_PALM_SPREAD_X) {
    computeActiveXBounds(sign, activeNotes, MAX_PALM_SPREAD_X, scratchBoundsOut);
    if (scratchBoundsOut.loX - scratchBoundsOut.hiX < bLoX - bHiX) {
      spreadX = MAX_PALM_SPREAD_X;
      bLoX = scratchBoundsOut.loX;
      bHiX = scratchBoundsOut.hiX;
    }
  }
  if (bLoX > bHiX) {
    const mid = 0.5 * (bLoX + bHiX);
    bLoX = mid;
    bHiX = mid;
  }

  let weightedPalmX = 0;
  for (let i = 0; i < activeNotes.length; i++) {
    const n = activeNotes[i];
    const kx = getCachedKeySpecPure(n.midi).x;
    weightedPalmX += kx - FINGER_SPREAD_X[n.finger] * sign * PALM_FINGER_OFFSET_WEIGHT;
  }
  if (spanKeys > WIDE_MID_TRIGGER_KEYS && activeNotes.length > 1) {
    const midpointX = 0.5 * (minKeyX + maxKeyX) + WIDE_MID_PINKY_BIAS * WHITE_KEY_PITCH * sign;
    weightedPalmX =
      weightedPalmX * WIDE_MID_W_OLD + midpointX * activeNotes.length * WIDE_MID_W_MID;
  }
  const weightedAvgX = weightedPalmX / activeNotes.length;
  const nominalX =
    iv.subAnchorX !== undefined &&
    Number.isFinite(iv.subAnchorX) &&
    Math.abs(iv.subAnchorX - weightedAvgX) <= WHITE_KEY_PITCH * 1.1
      ? iv.subAnchorX
      : iv.pose && Number.isFinite(iv.pose.x) && iv.pose.x !== 0
        ? iv.pose.x
        : weightedAvgX;
  const preferredX = clampNumber(nominalX, bLoX, bHiX);

  const blackShiftZ = thumbBlack
    ? BLACK_SHIFT_THUMB_Z
    : anyBlack
      ? maxKeyX - minKeyX >= WHITE_KEY_PITCH * WIDE_BLACK_SPAN_KEYS
        ? BLACK_SHIFT_WIDE_Z
        : hasInnerSemitonePair
          ? BLACK_SHIFT_INNER_PAIR_Z
          : BLACK_SHIFT_Z
      : 0;
  let preferredZ = KEY_FRONT_Z + PALM_BASE_Z_OFFSET - wideT * WIDE_SHIFT_Z + blackShiftZ;
  if (thumbBlack) {
    preferredZ = Math.min(preferredZ, KEY_FRONT_Z + PALM_BASE_Z_OFFSET + BLACK_SHIFT_THUMB_Z);
  } else if (anyBlack) {
    const shiftZ =
      maxKeyX - minKeyX >= WHITE_KEY_PITCH * WIDE_BLACK_SPAN_KEYS
        ? BLACK_SHIFT_WIDE_Z
        : hasInnerSemitonePair
          ? BLACK_SHIFT_INNER_PAIR_Z
          : BLACK_SHIFT_Z;
    preferredZ = Math.min(preferredZ, KEY_FRONT_Z + PALM_BASE_Z_OFFSET - Math.abs(shiftZ));
  } else if (thumbWhite) {
    preferredZ = Math.min(preferredZ, KEY_FRONT_Z + PALM_BASE_Z_OFFSET);
  }

  // Z & Y physical reach bounds from GLB bone lengths
  const specs = DEFAULT_HAND_FINGER_SPECS[hand];
  let zMin = KEY_BACK_Z + 0.85;
  let zMax = KEY_FRONT_Z + 1.38;
  let yMax = WHITE_KEY_TOP_Y + 1.15;
  const floorY = WHITE_KEY_TOP_Y + PALM_MIN_Y_OFFSET;

  for (let i = 0; i < activeNotes.length; i++) {
    const n = activeNotes[i];
    const f = n.finger;
    const fSpec = specs[f];
    const kSpec = getCachedKeySpecPure(n.midi);
    const totalScene = (fSpec.lengths[0] + fSpec.lengths[1] + fSpec.lengths[2]) * HAND_SCALE;
    const strikeY = (kSpec.isBlack ? WHITE_KEY_TOP_Y + BLACK_KEY_HEIGHT : WHITE_KEY_TOP_Y) - 0.085 + ACTIVE_TIP_Y_PAD[f];
    const j0xW = preferredX + fSpec.j0Aligned.x * HAND_SCALE * spreadX;
    const j0yOff = fSpec.j0Aligned.y * HAND_SCALE;
    const j0zOff = fSpec.j0Aligned.z * HAND_SCALE;

    const dx = (kSpec.x - j0xW) / spreadX;
    const estEstY = WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET;
    const dyEst = strikeY - (estEstY + j0yOff);
    const maxR = totalScene * 0.975;
    const minR = Math.max(
      fSpec.minReachable * HAND_SCALE,
      totalScene * (fSpec.isThumb ? 0.80 : 0.72),
    );
    const keyFrontLim = kSpec.isBlack ? KEY_BACK_Z + BLACK_KEY_DEPTH - 0.065 : KEY_FRONT_Z - 0.055;
    const pc = ((n.midi % 12) + 12) % 12;
    const thumbCanGoDeep = pc === 0 || pc === 4 || pc === 5 || pc === 11;
    const mustClearNarrowAlley = !anyBlack && !kSpec.isBlack && (pc === 2 || pc === 7 || pc === 9) && f >= 2 && f <= 4;
    const keyBackLim = kSpec.isBlack
      ? KEY_BACK_Z + 0.13
      : f === 1 && !thumbCanGoDeep
        ? BLACK_KEY_FRONT_Z + SIDE_CLIP_RZ[1] + 0.015
        : mustClearNarrowAlley
          ? BLACK_KEY_FRONT_Z + SIDE_CLIP_RZ[f] + 0.022
          : KEY_BACK_Z + 0.24;

    const maxDz = Math.sqrt(Math.max(0.04, maxR * maxR - dx * dx - dyEst * dyEst));
    const zUpper = keyFrontLim - j0zOff + maxDz;
    if (zUpper < zMax) zMax = zUpper;

    const minDz = Math.max(
      kSpec.isBlack ? 0.36 : 0.28,
      Math.sqrt(Math.max(0.04, minR * minR - (mustClearNarrowAlley ? dx * dx : 0) - dyEst * dyEst)),
    );
    const zLower = keyBackLim - j0zOff + minDz;
    if (zLower > zMin) zMin = zLower;

    const nominalZ = kSpec.isBlack
      ? f === 1
        ? KEY_BACK_Z + BLACK_KEY_DEPTH - 0.07
        : KEY_BACK_Z + BLACK_KEY_DEPTH * 0.52
      : KEY_FRONT_Z + WHITE_STRIKE_Z_OFFSET[f];
    const estTipZ = clampNumber(nominalZ, keyBackLim, keyFrontLim);
    const clampedPrefZ = clampNumber(preferredZ, zMin, zMax);
    const dzEst = estTipZ - (clampedPrefZ + j0zOff);
    const horizSq = dx * dx + dzEst * dzEst;
    const minCapFloor = floorY + (kSpec.isBlack ? 0.062 : 0);
    if (horizSq >= maxR * maxR - 0.01) {
      yMax = Math.min(yMax, minCapFloor);
    } else {
      const allowDy = Math.sqrt(maxR * maxR - horizSq);
      const capY = Math.max(minCapFloor, strikeY + allowDy - j0yOff);
      if (capY < yMax) yMax = capY;
    }
  }

  if (zMin > zMax) {
    const midZ = thumbWhite && !thumbBlack ? lerpNumber(zMin, zMax, 0.35) : 0.5 * (zMin + zMax);
    zMin = midZ;
    zMax = midZ;
  }
  preferredZ = clampNumber(preferredZ, zMin, zMax);

  const blackLiftY =
    clampNumber((-blackShiftZ - BLACK_LIFT_SHIFT_MIN) / BLACK_LIFT_SHIFT_SPAN, 0, 1) *
    BLACK_KEY_HEIGHT *
    BLACK_LIFT_Y_FACTOR;
  const wideArchDropY = wideT * WIDE_ARCH_DROP_Y;
  // Neutral base Y (expressive arch bias is added in sample() so showDynamics=false is strictly neutral)
  let preferredY = WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET - wideArchDropY + blackLiftY;

  const prefPitch = PALM_BASE_PITCH;
  const prefRoll = -sign * PALM_BASE_ROLL;
  const basePrefY = Math.min(preferredY, yMax);
  let undersideDef = 0;
  if (anyBlack || basePrefY < WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET - 0.015) {
    const palmQuat = eulerYXZToQuat(prefPitch, 0, prefRoll, scratchQuat);
    scratchTargetLocal.x = preferredX;
    scratchTargetLocal.y = basePrefY;
    scratchTargetLocal.z = preferredZ;
    undersideDef = computePalmUndersideDeficit(
      sign,
      palmQuat,
      scratchTargetLocal,
      spreadX,
      PALM_CLEARANCE_MARGIN * (anyBlack ? 0.82 : 0.65),
    );
  }
  const yMin = Math.max(floorY, basePrefY + undersideDef);
  yMax = Math.max(yMin, yMax);
  preferredY = clampNumber(basePrefY + undersideDef, yMin, yMax);

  // Enforce exact GLB splay-cone bounds in the planner so HandRenderer3D doesn't snap on release
  searchActiveYawConeTop(hand, activeNotes, spreadX, preferredZ, preferredY);
  const coneLo = scratchSplaySearchOut[0];
  const coneHi = scratchSplaySearchOut[1];
  spreadX = scratchSplaySearchOut[2];
  const prefYaw = scratchSplaySearchOut[3];
  let finLoX = bLoX;
  let finHiX = bHiX;
  if (coneLo <= coneHi) {
    const interLo = Math.max(finLoX, coneLo);
    const interHi = Math.min(finHiX, coneHi);
    if (interLo <= interHi) {
      finLoX = interLo;
      finHiX = interHi;
    } else {
      finLoX = coneLo;
      finHiX = coneHi;
    }
  } else {
    const midC = 0.5 * (coneLo + coneHi);
    finLoX = midC;
    finHiX = midC;
  }
  const finalPrefX = clampNumber(preferredX, finLoX, finHiX);

  const activeBox = makeCorridorBox(
    [finLoX, finHiX],
    [yMin, yMax],
    [zMin, zMax],
    CONST_SPREAD_BOUNDS,
    prefYaw < CONST_YAW_BOUNDS[0] || prefYaw > CONST_YAW_BOUNDS[1]
      ? [Math.min(CONST_YAW_BOUNDS[0], prefYaw), Math.max(CONST_YAW_BOUNDS[1], prefYaw)]
      : CONST_YAW_BOUNDS,
    CONST_PITCH_BOUNDS,
    CONST_ROLL_BOUNDS,
    finalPrefX,
    finalPrefX,
    preferredY,
    preferredZ,
    spreadX,
    prefYaw,
    prefPitch,
    prefRoll,
    activeNotes,
    iv.regime,
    iv.holdGroupId > 0 || iv.reattackGroupId > 0,
  );
  return activeBox;
}

function computeSingleHandCorridorBox(
  hand: Hand,
  beat: number,
  iv: HandIntervalMeta,
  secPerBeat = 0.5,
): HandCorridorBox {
  if (iv.activeNotes.length === 0) {
    return computeEmptyCorridorBox(hand, beat, iv, secPerBeat);
  }
  return computeActiveCorridorBox(hand, iv);
}

// Reusable scratch structures for zero-alloc IK clearance checks inside buildPlan()
const scratchChainL: FingerWorldChain[] = ([1, 2, 3, 4, 5] as FingerNumber[]).map((f) => ({
  finger: f,
  isActive: false,
  isThumb: f === 1,
  j0World: { x: 0, y: 0, z: 0 },
  j1World: { x: 0, y: 0, z: 0 },
  j2World: { x: 0, y: 0, z: 0 },
  tipWorld: { x: 0, y: 0, z: 0 },
  lastActiveMidi: null,
  lastStrikeY: WHITE_KEY_TOP_Y,
  lastKeyX: 0,
  lastKeyZ: 0,
  lastIsBlack: false,
}));

const scratchChainR: FingerWorldChain[] = ([1, 2, 3, 4, 5] as FingerNumber[]).map((f) => ({
  finger: f,
  isActive: false,
  isThumb: f === 1,
  j0World: { x: 0, y: 0, z: 0 },
  j1World: { x: 0, y: 0, z: 0 },
  j2World: { x: 0, y: 0, z: 0 },
  tipWorld: { x: 0, y: 0, z: 0 },
  lastActiveMidi: null,
  lastStrikeY: WHITE_KEY_TOP_Y,
  lastKeyX: 0,
  lastKeyZ: 0,
  lastIsBlack: false,
}));

const scratchIKRes: FingerIKSolveResult = {
  j1Aligned: { x: 0, y: 0, z: 0 },
  j2Aligned: { x: 0, y: 0, z: 0 },
  tipAligned: { x: 0, y: 0, z: 0 },
  theta0Deg: 0,
  theta1Deg: 0,
  theta2Deg: 0,
  pipBendDeg: 0,
  dipBendDeg: 0,
  splayUsedDeg: 0,
  deltaYawDeg: 0,
};

const scratchQuat = { x: 0, y: 0, z: 0, w: 1 };
const scratchInvQuat = { x: 0, y: 0, z: 0, w: 1 };
const scratchTargetLocal = { x: 0, y: 0, z: 0 };
const scratchChainPalmCenter = { x: 0, y: 0, z: 0 };
const scratchChainByFinger: (PlannedNote | null)[] = [null, null, null, null, null];
const scratchCheckLPalm = { x: 0, y: 0, z: 0 };
const scratchCheckRPalm = { x: 0, y: 0, z: 0 };
const scratchCheckLEuler = { pitch: 0, yaw: 0, roll: 0 };
const scratchCheckREuler = { pitch: 0, yaw: 0, roll: 0 };

function populateScratchWorldChains(
  hand: Hand,
  box: HandCorridorBox,
  outChains: FingerWorldChain[],
): void {
  const sign: 1 | -1 = hand === 'right' ? 1 : -1;
  const specs = DEFAULT_HAND_FINGER_SPECS[hand];
  scratchChainPalmCenter.x = box.preferredX;
  scratchChainPalmCenter.y = box.preferredY;
  scratchChainPalmCenter.z = box.preferredZ;
  const palmCenter = scratchChainPalmCenter;
  const spreadX = box.preferredSpreadX;
  const invScaleX = 1 / (HAND_SCALE * spreadX);
  const invScale = 1 / HAND_SCALE;
  eulerYXZToQuat(box.preferredPitch, box.preferredYaw, box.preferredRoll, scratchQuat);
  scratchInvQuat.x = -scratchQuat.x;
  scratchInvQuat.y = -scratchQuat.y;
  scratchInvQuat.z = -scratchQuat.z;
  scratchInvQuat.w = scratchQuat.w;

  const byFinger = scratchChainByFinger;
  byFinger[0] = null;
  byFinger[1] = null;
  byFinger[2] = null;
  byFinger[3] = null;
  byFinger[4] = null;
  for (let i = 0; i < box.activeNotes.length; i++) {
    const n = box.activeNotes[i];
    byFinger[n.finger - 1] = n;
  }

  for (let i = 0; i < 5; i++) {
    const f = (i + 1) as FingerNumber;
    const ch = outChains[i];
    const spec = specs[f];
    const note = byFinger[i];
    if (note) {
      const kSpec = getCachedKeySpecPure(note.midi);
      const strikeY =
        (kSpec.isBlack ? WHITE_KEY_TOP_Y + BLACK_KEY_HEIGHT : WHITE_KEY_TOP_Y) -
        0.085 +
        ACTIVE_TIP_Y_PAD[f];
      const strikeZ = kSpec.isBlack
        ? f === 1
          ? KEY_BACK_Z + BLACK_KEY_DEPTH - 0.07
          : KEY_BACK_Z + BLACK_KEY_DEPTH * 0.52
        : KEY_FRONT_Z + WHITE_STRIKE_Z_OFFSET[f];
      const rx = kSpec.x - palmCenter.x;
      const ry = strikeY - palmCenter.y;
      const rz = strikeZ - palmCenter.z;
      const qx = scratchInvQuat.x,
        qy = scratchInvQuat.y,
        qz = scratchInvQuat.z,
        qw = scratchInvQuat.w;
      const ix = qw * rx + qy * rz - qz * ry;
      const iy = qw * ry + qz * rx - qx * rz;
      const iz = qw * rz + qx * ry - qy * rx;
      const iw = -qx * rx - qy * ry - qz * rz;
      scratchTargetLocal.x = (ix * qw + iw * -qx + iy * -qz - iz * -qy) * invScaleX;
      scratchTargetLocal.y = (iy * qw + iw * -qy + iz * -qx - ix * -qz) * invScale;
      scratchTargetLocal.z = (iz * qw + iw * -qz + ix * -qy - iy * -qx) * invScale;
      ch.isActive = true;
      ch.lastActiveMidi = note.midi;
      ch.lastKeyX = kSpec.x;
      ch.lastKeyZ = strikeZ;
      ch.lastStrikeY = strikeY - ACTIVE_TIP_Y_PAD[f];
      ch.lastIsBlack = kSpec.isBlack;
    } else {
      const rc = REST_CURVE_LOCAL[f];
      scratchTargetLocal.x = spec.j0Aligned.x + rc.dx * -sign;
      scratchTargetLocal.y = spec.j0Aligned.y + rc.dy;
      scratchTargetLocal.z = spec.j0Aligned.z + rc.dz;
      ch.isActive = false;
      ch.lastActiveMidi = null;
    }

    solveFingerIK3Joint(spec, scratchTargetLocal, ch.isActive, sign, undefined, scratchIKRes);
    localAlignedToWorld(spec.j0Aligned, palmCenter, scratchQuat, spreadX, ch.j0World);
    localAlignedToWorld(scratchIKRes.j1Aligned, palmCenter, scratchQuat, spreadX, ch.j1World);
    localAlignedToWorld(scratchIKRes.j2Aligned, palmCenter, scratchQuat, spreadX, ch.j2World);
    localAlignedToWorld(scratchIKRes.tipAligned, palmCenter, scratchQuat, spreadX, ch.tipWorld);
  }
}

function projectTwoHandCorridorKnot(L: HandCorridorBox, R: HandCorridorBox): void {
  const lAct = L.activeNotes.length > 0;
  const rAct = R.activeNotes.length > 0;

  let lMeanX = L.preferredX;
  let lInnerX = L.preferredX + (lAct ? 0.8 : 0.74) * L.preferredSpreadX;
  let lExtKeyX = L.preferredX;
  let lCross = false;
  if (lAct) {
    let sum = 0;
    let maxKx = -Infinity;
    const lNotes = L.activeNotes;
    for (let i = 0; i < lNotes.length; i++) {
      const n = lNotes[i];
      if (n.isCrossover) lCross = true;
      const kx = getCachedKeySpecPure(n.midi).x;
      sum += kx;
      if (kx > maxKx) maxKx = kx;
      if (kx + 0.14 > lInnerX) lInnerX = kx + 0.14;
    }
    lMeanX = sum / lNotes.length;
    lExtKeyX = maxKx;
  }

  let rMeanX = R.preferredX;
  let rInnerX = R.preferredX - (rAct ? 0.8 : 0.74) * R.preferredSpreadX;
  let rExtKeyX = R.preferredX;
  let rCross = false;
  if (rAct) {
    let sum = 0;
    let minKx = Infinity;
    const rNotes = R.activeNotes;
    for (let i = 0; i < rNotes.length; i++) {
      const n = rNotes[i];
      if (n.isCrossover) rCross = true;
      const kx = getCachedKeySpecPure(n.midi).x;
      sum += kx;
      if (kx < minKx) minKx = kx;
      if (kx - 0.14 < rInnerX) rInnerX = kx - 0.14;
    }
    rMeanX = sum / rNotes.length;
    rExtKeyX = minKx;
  }

  const isTrueCrossing =
    lAct &&
    rAct &&
    (lMeanX > rMeanX + 0.08 || ((lCross || rCross) && lMeanX > rMeanX - 0.05));
  if (isTrueCrossing) {
    const upper = rCross && !lCross ? R : L;
    const lower = upper === L ? R : L;
    upper.preferredY = clampNumber(upper.preferredY + CROSSING_LIFT_Y + 0.08, upper.y[0], upper.y[1] + 0.22);
    upper.preferredZ = clampNumber(upper.preferredZ + CROSSING_UPPER_SHIFT_Z, upper.z[0], upper.z[1]);
    lower.preferredZ = clampNumber(lower.preferredZ + CROSSING_LOWER_SHIFT_Z, lower.z[0], lower.z[1]);
    upper.preferredYaw = 0;
    lower.preferredYaw = 0;
    return;
  }

  const singleIdle =
    (lAct && !rAct && R.regime === 'IDLE_PARK') ||
    (!lAct && rAct && L.regime === 'IDLE_PARK');
  const bothIdle = !lAct && !rAct && L.regime === 'IDLE_PARK' && R.regime === 'IDLE_PARK';
  const minSepX = singleIdle
    ? IDLE_YIELD_PALM_SEPARATION_X
    : bothIdle
      ? BOTH_IDLE_PALM_SEPARATION_X
      : MIN_PALM_SEPARATION_X;
  const gap = R.preferredX - L.preferredX;
  const innerPad = singleIdle ? 0.36 : bothIdle ? 0.32 : gap < WHITE_KEY_PITCH * 6.0 ? 0.36 : 0.28;
  const deficit = Math.max(minSepX - gap, lInnerX - rInnerX + innerPad);

  if (deficit > 0) {
    const roomL = Math.max(0, L.preferredX - L.x[0]);
    const roomR = Math.max(0, R.x[1] - R.preferredX);
    let pushL = 0;
    let pushR = 0;

    if (singleIdle) {
      if (!lAct) {
        pushL = Math.min(deficit, roomL);
        pushR = Math.min(Math.max(0, deficit - pushL), roomR);
      } else {
        pushR = Math.min(deficit, roomR);
        pushL = Math.min(Math.max(0, deficit - pushR), roomL);
      }
    } else if (L.holdLock && !R.holdLock) {
      pushR = Math.min(deficit, roomR);
      pushL = Math.min(Math.max(0, deficit - pushR), roomL);
    } else if (R.holdLock && !L.holdLock) {
      pushL = Math.min(deficit, roomL);
      pushR = Math.min(Math.max(0, deficit - pushL), roomR);
    } else {
      const totalRoom = roomL + roomR;
      if (totalRoom > 1e-6) {
        pushL = Math.min(roomL, deficit * (roomL / totalRoom));
        pushR = Math.min(roomR, deficit - pushL);
        if (pushL + pushR < deficit) {
          const rem = deficit - pushL - pushR;
          if (roomL - pushL > 1e-6) pushL += Math.min(roomL - pushL, rem);
          else if (roomR - pushR > 1e-6) pushR += Math.min(roomR - pushR, rem);
        }
      }
    }

    L.preferredX = clampNumber(L.preferredX - pushL, L.x[0], L.x[1]);
    R.preferredX = clampNumber(R.preferredX + pushR, R.x[0], R.x[1]);
    if (lAct) {
      lInnerX -= pushL;
      lExtKeyX = Math.max(lExtKeyX, L.preferredX);
    }
    if (rAct) {
      rInnerX += pushR;
      rExtKeyX = Math.min(rExtKeyX, R.preferredX);
    }

    if (lAct && pushL > 1e-4) {
      L.preferredYaw = clampNumber(
        -(pushL / (WHITE_KEY_PITCH * 2.2)) * 0.24,
        -MAX_COLLISION_YAW_RAD,
        MAX_COLLISION_YAW_RAD,
      );
    }
    if (rAct && pushR > 1e-4) {
      R.preferredYaw = clampNumber(
        (pushR / (WHITE_KEY_PITCH * 2.2)) * 0.24,
        -MAX_COLLISION_YAW_RAD,
        MAX_COLLISION_YAW_RAD,
      );
    }
  }

  // Verify 3D palm + finger capsule clearance via handIK.ts when palms or keys are near
  if (R.preferredX - L.preferredX < 1.50 || rExtKeyX - lExtKeyX < 0.30) {
    const lAct = L.activeNotes.length > 0;
    const rAct = R.activeNotes.length > 0;
    const bothLocked = L.holdLock && R.holdLock;
    const fixedUpper: HandCorridorBox | null =
      !lAct && rAct
        ? L
        : !rAct && lAct
          ? R
          : !lAct && !rAct
            ? null
            : L.holdLock && !R.holdLock
              ? R
              : R.holdLock && !L.holdLock
                ? L
                : (() => {
                    const lRoomY = L.y[1] - L.preferredY;
                    const rRoomY = R.y[1] - R.preferredY;
                    if (Math.abs(lRoomY - rRoomY) > 0.06) return rRoomY > lRoomY ? R : L;
                    if (L.activeNotes.length !== R.activeNotes.length) {
                      return R.activeNotes.length < L.activeNotes.length ? R : L;
                    }
                    return L.preferredZ < R.preferredZ ? L : R;
                  })();
    const maxIter = 3;
    for (let iter = 0; iter < maxIter; iter++) {
      populateScratchWorldChains('left', L, scratchChainL);
      populateScratchWorldChains('right', R, scratchChainR);
      scratchCheckLPalm.x = L.preferredX;
      scratchCheckLPalm.y = L.preferredY;
      scratchCheckLPalm.z = L.preferredZ;
      scratchCheckRPalm.x = R.preferredX;
      scratchCheckRPalm.y = R.preferredY;
      scratchCheckRPalm.z = R.preferredZ;
      scratchCheckLEuler.pitch = L.preferredPitch;
      scratchCheckLEuler.yaw = L.preferredYaw;
      scratchCheckLEuler.roll = L.preferredRoll;
      scratchCheckREuler.pitch = R.preferredPitch;
      scratchCheckREuler.yaw = R.preferredYaw;
      scratchCheckREuler.roll = R.preferredRoll;
      const hit = evaluateTwoHand3DClearance(
        scratchChainL,
        scratchChainR,
        scratchCheckLPalm,
        scratchCheckRPalm,
        scratchCheckLEuler,
        scratchCheckREuler,
        L.preferredSpreadX,
        R.preferredSpreadX,
      );
      if (hit.worstPen <= 0.008) break;

      const step = Math.min(0.24, hit.worstPen + 0.04);
      if (!lAct && rAct) {
        L.preferredX = clampNumber(L.preferredX - step * 1.4, L.x[0], L.x[1]);
        L.preferredY = clampNumber(L.preferredY + step * 1.35, L.y[0], L.y[1] + 0.22);
        if (L.preferredX > R.preferredX - 0.85) {
          L.preferredZ = clampNumber(L.preferredZ - step * 0.65, L.z[0], L.z[1]);
        }
      } else if (!rAct && lAct) {
        R.preferredX = clampNumber(R.preferredX + step * 1.4, R.x[0], R.x[1]);
        R.preferredY = clampNumber(R.preferredY + step * 1.35, R.y[0], R.y[1] + 0.22);
        if (R.preferredX < L.preferredX + 0.85) {
          R.preferredZ = clampNumber(R.preferredZ - step * 0.65, R.z[0], R.z[1]);
        }
      } else if (!lAct && !rAct) {
        L.preferredX = clampNumber(L.preferredX - step, L.x[0], L.x[1]);
        R.preferredX = clampNumber(R.preferredX + step, R.x[0], R.x[1]);
      } else {
        const upper = fixedUpper ?? L;
        const lower = upper === L ? R : L;
        upper.preferredY = clampNumber(upper.preferredY + step * 0.95, upper.y[0], upper.y[1] + 0.14);
        upper.preferredZ = clampNumber(upper.preferredZ - step * 0.65, upper.z[0], upper.z[1]);
        if (!lower.holdLock || bothLocked) {
          lower.preferredZ = clampNumber(lower.preferredZ + step * 0.55, lower.z[0], lower.z[1]);
        }
        if (!L.holdLock || bothLocked) L.preferredX = clampNumber(L.preferredX - step * 0.5, L.x[0], L.x[1]);
        if (!R.holdLock || bothLocked) R.preferredX = clampNumber(R.preferredX + step * 0.5, R.x[0], R.x[1]);
      }
    }
  }
}

let splineVFlat = new Float64Array(4096 * 8);
let splineAFlat = new Float64Array(4096 * 8);
let splineOrigX = new Float64Array(4096);
let splineOrigY = new Float64Array(4096);

let splinePFlat = new Float64Array(0);
let splineAnchored = new Uint8Array(0);
let splineGains = new Float64Array(0);

function ensureSplineScratch(nKnots: number): void {
  const need8 = nKnots * 8;
  if (splinePFlat.length < need8 || splineVFlat.length < need8 || splineAFlat.length < need8) {
    splinePFlat = new Float64Array(need8 * 2);
    splineVFlat = new Float64Array(need8 * 2);
    splineAFlat = new Float64Array(need8 * 2);
  }
  splineVFlat.fill(0, 0, need8);
  splineAFlat.fill(0, 0, need8);
  if (splineOrigX.length < nKnots || splineAnchored.length < nKnots || splineGains.length < nKnots) {
    splineOrigX = new Float64Array(nKnots * 2);
    splineOrigY = new Float64Array(nKnots * 2);
    splineAnchored = new Uint8Array(nKnots * 2);
    splineGains = new Float64Array(nKnots * 2);
  }
  splineAnchored.fill(0, 0, nKnots);
}

function flatChannelOrZero(flat: Float64Array, off: number): SplineChannel8 {
  if (
    flat[off] === 0 &&
    flat[off + 1] === 0 &&
    flat[off + 2] === 0 &&
    flat[off + 3] === 0 &&
    flat[off + 4] === 0 &&
    flat[off + 5] === 0 &&
    flat[off + 6] === 0
  ) {
    return ZERO_CHANNEL_CONST;
  }
  return [
    flat[off],
    flat[off + 1],
    flat[off + 2],
    flat[off + 3],
    flat[off + 4],
    flat[off + 5],
    flat[off + 6],
    0,
  ];
}

function evalQuinticHermiteChannel(
  p0: number,
  p1: number,
  v0: number,
  v1: number,
  a0: number,
  a1: number,
  T: number,
  s: number,
): number {
  const s2 = s * s;
  const s3 = s2 * s;
  const s4 = s3 * s;
  const s5 = s4 * s;
  const h00 = 1 - 10 * s3 + 15 * s4 - 6 * s5;
  const h10 = s - 6 * s3 + 8 * s4 - 3 * s5;
  const h20 = 0.5 * s2 - 1.5 * s3 + 1.5 * s4 - 0.5 * s5;
  const h01 = 10 * s3 - 15 * s4 + 6 * s5;
  const h11 = -4 * s3 + 7 * s4 - 3 * s5;
  const h21 = 0.5 * s3 - s4 + 0.5 * s5;
  return h00 * p0 + h10 * T * v0 + h20 * T * T * a0 + h01 * p1 + h11 * T * v1 + h21 * T * T * a1;
}

function solveSplineRunForChannel(
  knots: readonly FeasibleCorridorKnot[],
  runStart: number,
  runEnd: number,
  ch: number,
): void {
  const m = runEnd - runStart + 1;
  if (m < 3) return;
  const pFlat = splinePFlat;
  const vFlat = splineVFlat;
  const aFlat = splineAFlat;
  const pFirst = pFlat[runStart * 8 + ch];
  let isConst = true;
  for (let k = runStart + 1; k <= runEnd; k++) {
    if (pFlat[k * 8 + ch] !== pFirst) {
      isConst = false;
      break;
    }
  }
  if (isConst) return;
  const interior = m - 2;
  ensureThomasScratch(interior);
  const sub = thomasSub;
  const diag = thomasDiag;
  const sup = thomasSup;
  const rhs = thomasRhs;

  for (let j = 0; j < interior; j++) {
    const k = runStart + 1 + j;
    const T0 = Math.max(1e-4, knots[k].timeSec - knots[k - 1].timeSec);
    const T1 = Math.max(1e-4, knots[k + 1].timeSec - knots[k].timeSec);
    const pk = pFlat[k * 8 + ch];
    const s0 = (pk - pFlat[(k - 1) * 8 + ch]) / T0;
    const s1 = (pFlat[(k + 1) * 8 + ch] - pk) / T1;
    sub[j] = T1;
    diag[j] = 2 * (T0 + T1);
    sup[j] = T0;
    rhs[j] = 3 * (T1 * s0 + T0 * s1);
  }

  for (let j = 1; j < interior; j++) {
    const w = sub[j] / diag[j - 1];
    diag[j] -= w * sup[j - 1];
    rhs[j] -= w * rhs[j - 1];
  }
  const sol = thomasSol;
  sol[interior - 1] = rhs[interior - 1] / diag[interior - 1];
  for (let j = interior - 2; j >= 0; j--) {
    sol[j] = (rhs[j] - sup[j] * sol[j + 1]) / diag[j];
  }

  for (let j = 0; j < interior; j++) {
    const k = runStart + 1 + j;
    const T0 = Math.max(1e-4, knots[k].timeSec - knots[k - 1].timeSec);
    const T1 = Math.max(1e-4, knots[k + 1].timeSec - knots[k].timeSec);
    const pk = pFlat[k * 8 + ch];
    const s0 = (pk - pFlat[(k - 1) * 8 + ch]) / T0;
    const s1 = (pFlat[(k + 1) * 8 + ch] - pk) / T1;
    if (s0 * s1 <= 0) {
      vFlat[k * 8 + ch] = 0;
    } else {
      const cap = Math.min(Math.abs(s0), Math.abs(s1)) * 1.85;
      const sv = sol[j];
      vFlat[k * 8 + ch] = sv < -cap ? -cap : sv > cap ? cap : sv;
    }
  }

  for (let j = 0; j < interior; j++) {
    const k = runStart + 1 + j;
    const vk = vFlat[k * 8 + ch];
    if (vk === 0) {
      aFlat[k * 8 + ch] = 0;
      continue;
    }
    const T0 = Math.max(1e-4, knots[k].timeSec - knots[k - 1].timeSec);
    const T1 = Math.max(1e-4, knots[k + 1].timeSec - knots[k].timeSec);
    const aEst = (vFlat[(k + 1) * 8 + ch] - vFlat[(k - 1) * 8 + ch]) / (T0 + T1);
    const maxA = (2.0 * Math.abs(vk)) / Math.min(T0, T1);
    aFlat[k * 8 + ch] = aEst < -maxA ? -maxA : aEst > maxA ? maxA : aEst;
  }
}

function buildOptimizedHandSegments(
  hand: Hand,
  knots: readonly FeasibleCorridorKnot[],
  intervals: readonly HandIntervalMeta[],
  bothHandsPresent = true,
): TrajectorySegment[] {
  const nKnots = knots.length;
  if (nKnots < 2) return [];

  ensureSplineScratch(nKnots);
  const boxes: HandCorridorBox[] = new Array(nKnots);
  const segRegimes: TrajectoryRegime[] = new Array(nKnots - 1);
  const segGains = splineGains;
  const knotAnchored = splineAnchored;

  for (let k = 0; k < nKnots; k++) {
    boxes[k] = hand === 'left' ? knots[k].left : knots[k].right;
  }

  let ivPtr = 0;
  for (let i = 0; i + 1 < nKnots; i++) {
    const midBeat = 0.5 * (knots[i].beat + knots[i + 1].beat);
    while (ivPtr + 1 < intervals.length && midBeat >= intervals[ivPtr].endBeat - BEAT_EPS) {
      ivPtr++;
    }
    const iv = intervals[ivPtr];
    segRegimes[i] = iv.regime;
    segGains[i] = iv.expressGain;
    if (
      iv.regime === 'SUSTAIN_LOCK' ||
      iv.regime === 'SAME_KEY_REATTACK' ||
      ((iv.idleHoldGroupId ?? -1) > 0 && boxes[i].preferredX === boxes[i + 1].preferredX) ||
      (iv.regime === 'IDLE_PARK' && boxes[i].preferredX === boxes[i + 1].preferredX) ||
      (iv.regime === 'END_TAIL' && boxes[i].preferredX === boxes[i + 1].preferredX) ||
      iv.isEndTailHold
    ) {
      knotAnchored[i] = 1;
      knotAnchored[i + 1] = 1;
    }
    if (iv.regime === 'END_TAIL' && i > 0 && segRegimes[i - 1] !== 'END_TAIL') {
      knotAnchored[i] = 1;
    }
  }
  knotAnchored[0] = 1;
  knotAnchored[nKnots - 1] = 1;

  const pFlat = splinePFlat;
  const vFlat = splineVFlat;
  const aFlat = splineAFlat;
  for (let k = 0; k < nKnots; k++) {
    const bx = boxes[k];
    const off = k * 8;
    pFlat[off] = bx.preferredX;
    pFlat[off + 1] = bx.preferredY;
    pFlat[off + 2] = bx.preferredZ;
    pFlat[off + 3] = bx.preferredSpreadX;
    pFlat[off + 4] = bx.preferredYaw;
    pFlat[off + 5] = bx.preferredPitch;
    pFlat[off + 6] = bx.preferredRoll;
    pFlat[off + 7] = k + 1 < nKnots ? segGains[k] : segGains[k - 1] ?? 0;
  }

  // Keep SUSTAIN_LOCK end knots anchored to the hold start pose whenever the next segment is a transition/idle/tail
  // so sustained holds do not drift before release while preserving C0 continuity into the transition segment.
  for (let i = 0; i + 1 < nKnots; i++) {
    if (segRegimes[i] !== 'SUSTAIN_LOCK') continue;
    const nextRegime = i + 1 < nKnots - 1 ? segRegimes[i + 1] : 'END_TAIL';
    const isTransitionAfter =
      nextRegime === 'ACTIVE_TRANSITION' || nextRegime === 'IDLE_PARK' || nextRegime === 'END_TAIL';
    if (!isTransitionAfter) continue;
    const prevOff = i * 8;
    const endOff = (i + 1) * 8;
    for (let ch = 0; ch < 7; ch++) {
      pFlat[endOff + ch] = pFlat[prevOff + ch];
    }
    boxes[i + 1].preferredX = pFlat[endOff];
    boxes[i + 1].preferredY = pFlat[endOff + 1];
    boxes[i + 1].preferredZ = pFlat[endOff + 2];
    boxes[i + 1].preferredSpreadX = pFlat[endOff + 3];
    boxes[i + 1].preferredYaw = pFlat[endOff + 4];
    boxes[i + 1].preferredPitch = pFlat[endOff + 5];
    boxes[i + 1].preferredRoll = pFlat[endOff + 6];
    boxes[i + 1].x = [Math.min(boxes[i + 1].x[0], pFlat[endOff]), Math.max(boxes[i + 1].x[1], pFlat[endOff])];
    boxes[i + 1].y = [Math.min(boxes[i + 1].y[0], pFlat[endOff + 1]), Math.max(boxes[i + 1].y[1], pFlat[endOff + 1])];
    boxes[i + 1].z = [Math.min(boxes[i + 1].z[0], pFlat[endOff + 2]), Math.max(boxes[i + 1].z[1], pFlat[endOff + 2])];
  }

  // Solve tridiagonal C2 velocities per channel on unanchored interior runs [runStart .. runEnd]
  // (using module-level solveSplineRunForChannel to keep function size small for JIT)

  // Corridor minimum-jerk X & Y relaxation inside [box.x, box.y] & safe two-hand clearance
  const origX = splineOrigX;
  const origY = splineOrigY;
  for (let k = 0; k < nKnots; k++) {
    origX[k] = pFlat[k * 8];
    origY[k] = pFlat[k * 8 + 1];
  }
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let k = 1; k < nKnots - 1; k++) {
      if (knotAnchored[k]) continue;
      const prevBx = boxes[k - 1];
      const curBx = boxes[k];
      const nextBx = boxes[k + 1];
      const T0 = Math.max(1e-4, knots[k].timeSec - knots[k - 1].timeSec);
      const T1 = Math.max(1e-4, knots[k + 1].timeSec - knots[k].timeSec);
      if (curBx.activeNotes.length === 0) {
        const isFastIdleSettle = curBx.regime === 'IDLE_PARK' && (T0 < 0.08 || T1 < 0.08);
        const isMicroBridge =
          (curBx.regime === 'ACTIVE_TRANSITION' && (T0 < 0.11 || T1 < 0.11)) ||
          isFastIdleSettle;
        if (!isMicroBridge) continue;
      }
      const off = k * 8;
      const pxPrev = pFlat[(k - 1) * 8];
      const pxCur = pFlat[off];
      const pxNext = pFlat[(k + 1) * 8];
      const fast0 = Math.abs(pxCur - pxPrev) / (T0 * WHITE_KEY_PITCH);
      const fast1 = Math.abs(pxNext - pxCur) / (T1 * WHITE_KEY_PITCH);
      let sameActiveAsPrev =
        curBx.regime === 'ACTIVE_TRANSITION' &&
        curBx.activeNotes.length > 0 &&
        curBx.activeNotes.length === prevBx.activeNotes.length;
      if (sameActiveAsPrev) {
        for (let q = 0; q < curBx.activeNotes.length; q++) {
          if (curBx.activeNotes[q].id !== prevBx.activeNotes[q].id) {
            sameActiveAsPrev = false;
            break;
          }
        }
      }
      const isActiveMicro = sameActiveAsPrev && (T0 < 0.095 || T1 < 0.095);
      const isBriefFastNote =
        curBx.activeNotes.length > 0 &&
        (T0 < 0.045 || T1 < 0.045) &&
        (fast0 > 45 || fast1 > 45);
      if (curBx.x[1] - curBx.x[0] >= 0.04 || isActiveMicro) {
        const midX = (T1 * pxPrev + T0 * pxNext) / (T0 + T1);
        const relaxW = curBx.activeNotes.length === 0
          ? 0.94
          : isActiveMicro || isBriefFastNote
            ? 0.95
            : fast0 > 30 || fast1 > 30
              ? 0.90
              : 0.72;
        const blended = origX[k] + (midX - origX[k]) * relaxW;
        const otherBx = hand === 'left' ? knots[k].right : knots[k].left;
        let crossing = false;
        for (let q = 0; q < curBx.activeNotes.length; q++) {
          if (curBx.activeNotes[q].isCrossover) {
            crossing = true;
            break;
          }
        }
        if (!crossing) {
          for (let q = 0; q < otherBx.activeNotes.length; q++) {
            if (otherBx.activeNotes[q].isCrossover) {
              crossing = true;
              break;
            }
          }
        }
        if (!crossing && curBx.activeNotes.length === 0) {
          for (let q = 0; q < nextBx.activeNotes.length; q++) {
            if (nextBx.activeNotes[q].isCrossover) {
              crossing = true;
              break;
            }
          }
          if (!crossing) {
            const otherNext = hand === 'left' ? knots[k + 1].right : knots[k + 1].left;
            if (hand === 'left' ? pxNext > otherNext.preferredX - 0.5 : pxNext < otherNext.preferredX + 0.5) {
              crossing = true;
            }
          }
        }
        const spanLo = pxPrev < pxNext ? pxPrev : pxNext;
        const spanHi = pxPrev > pxNext ? pxPrev : pxNext;
        const widenFlight =
          isActiveMicro ||
          (curBx.activeNotes.length === 0 &&
            curBx.regime === 'ACTIVE_TRANSITION' &&
            (crossing || T0 < 0.09 || T1 < 0.09));
        let safeLo = widenFlight ? Math.min(curBx.x[0], spanLo) : curBx.x[0];
        let safeHi = widenFlight ? Math.max(curBx.x[1], spanHi) : curBx.x[1];
        if ((isActiveMicro || curBx.activeNotes.length === 0) && (T0 < 0.03 || T1 < 0.03)) {
          safeLo = spanLo;
          safeHi = spanHi;
        } else if (!crossing && bothHandsPresent) {
          const otherPrev = hand === 'left' ? knots[k - 1].right : knots[k - 1].left;
          const otherNext = hand === 'left' ? knots[k + 1].right : knots[k + 1].left;
          const gapPrev = hand === 'left' ? otherPrev.preferredX - pxPrev : pxPrev - otherPrev.preferredX;
          const gapNext = hand === 'left' ? otherNext.preferredX - pxNext : pxNext - otherNext.preferredX;
          const effSep = isActiveMicro
            ? Math.min(MIN_PALM_SEPARATION_X, Math.max(1.0, Math.min(gapPrev, gapNext)))
            : Math.min(MIN_PALM_SEPARATION_X, Math.max(0.85, Math.min(gapPrev, gapNext)));
          if (hand === 'left') {
            safeHi = Math.min(safeHi, Math.max(origX[k], otherBx.preferredX - effSep));
          } else {
            safeLo = Math.max(safeLo, Math.min(origX[k], otherBx.preferredX + effSep));
          }
        }
        if (
          safeLo <= safeHi &&
          (prevBx.preferredX !== curBx.preferredX ||
            nextBx.preferredX !== curBx.preferredX ||
            ((isActiveMicro || curBx.activeNotes.length === 0) && (pxPrev !== pxCur || pxNext !== pxCur)))
        ) {
          pFlat[off] = blended < safeLo ? safeLo : blended > safeHi ? safeHi : blended;
        }
      }
      if (curBx.y[1] - curBx.y[0] >= 0.02) {
        const midY = (T1 * pFlat[(k - 1) * 8 + 1] + T0 * pFlat[(k + 1) * 8 + 1]) / (T0 + T1);
        const blendedY = origY[k] + (midY - origY[k]) * 0.72;
        if (prevBx.preferredY !== curBx.preferredY || nextBx.preferredY !== curBx.preferredY) {
          const yLo = curBx.y[0];
          const yHi = curBx.y[1];
          pFlat[off + 1] = blendedY < yLo ? yLo : blendedY > yHi ? yHi : blendedY;
        }
      }
      if (curBx.activeNotes.length === 0 && (T0 < 0.06 || T1 < 0.06)) {
        const pzPrev = pFlat[(k - 1) * 8 + 2];
        const pzCur = pFlat[off + 2];
        const pzNext = pFlat[(k + 1) * 8 + 2];
        if (pzPrev !== pzCur || pzNext !== pzCur) {
          const midZ = (T1 * pzPrev + T0 * pzNext) / (T0 + T1);
          const blendedZ = pzCur + (midZ - pzCur) * 0.90;
          const zLo = Math.min(curBx.z[0], pzPrev, pzNext);
          const zHi = Math.max(curBx.z[1], pzPrev, pzNext);
          if (zLo <= zHi) {
            pFlat[off + 2] = blendedZ < zLo ? zLo : blendedZ > zHi ? zHi : blendedZ;
          }
        }
      }
    }
  }

  let idx = 0;
  while (idx < nKnots - 1) {
    if (knotAnchored[idx] && knotAnchored[idx + 1]) {
      idx++;
      continue;
    }
    const runStart = idx;
    let runEnd = idx + 1;
    while (runEnd < nKnots - 1 && !knotAnchored[runEnd]) {
      runEnd++;
    }
    if (runEnd - runStart >= 2) {
      for (let ch = 0; ch < 7; ch++) {
        solveSplineRunForChannel(knots, runStart, runEnd, ch);
      }
    }
    idx = runEnd;
  }

  return assembleHandSegmentsTop(knots, boxes, segRegimes, pFlat, vFlat, aFlat, nKnots);
}

const clampOut = new Float64Array(4);

function clampChannelTangentOvershoot(
  pc0: number,
  pc1: number,
  vc0Init: number,
  vc1Init: number,
  ac0Init: number,
  ac1Init: number,
  b0: AxisBounds,
  b1: AxisBounds,
  T: number,
  T2: number,
): boolean {
  let vc0 = vc0Init;
  let vc1 = vc1Init;
  let ac0 = ac0Init;
  let ac1 = ac1Init;
  const segMin = pc0 < pc1 ? pc0 : pc1;
  const segMax = pc0 > pc1 ? pc0 : pc1;
  const bMin = b0[0] < b1[0] ? b0[0] : b1[0];
  const bMax = b0[1] > b1[1] ? b0[1] : b1[1];
  const loEnv = bMin < segMin ? bMin : segMin;
  const hiEnv = bMax > segMax ? bMax : segMax;
  const loLim = loEnv - 1e-4 > segMin - 0.04 ? loEnv - 1e-4 : segMin - 0.04;
  const hiLim = hiEnv + 1e-4 < segMax + 0.04 ? hiEnv + 1e-4 : segMax + 0.04;
  let changed = false;
  for (let halve = 0; halve < 4; halve++) {
    const val25 =
      0.896484375 * pc0 +
      0.103515625 * pc1 +
      T * (0.1845703125 * vc0 - 0.0380859375 * vc1) +
      T2 * (0.01318359375 * ac0 + 0.00439453125 * ac1);
    const val50 = 0.5 * (pc0 + pc1) + 0.15625 * T * (vc0 - vc1) + 0.015625 * T2 * (ac0 + ac1);
    const val75 =
      0.103515625 * pc0 +
      0.896484375 * pc1 +
      T * (0.0380859375 * vc0 - 0.1845703125 * vc1) +
      T2 * (0.00439453125 * ac0 + 0.01318359375 * ac1);
    const minV = val25 < val50 ? (val25 < val75 ? val25 : val75) : val50 < val75 ? val50 : val75;
    const maxV = val25 > val50 ? (val25 > val75 ? val25 : val75) : val50 > val75 ? val50 : val75;
    if (minV >= loLim && maxV <= hiLim) {
      clampOut[0] = vc0;
      clampOut[1] = vc1;
      clampOut[2] = ac0;
      clampOut[3] = ac1;
      return changed;
    }
    changed = true;
    if (halve === 3) {
      clampOut[0] = 0;
      clampOut[1] = 0;
      clampOut[2] = 0;
      clampOut[3] = 0;
      return true;
    }
    vc0 *= 0.5;
    vc1 *= 0.5;
    ac0 *= 0.25;
    ac1 *= 0.25;
  }
  clampOut[0] = vc0;
  clampOut[1] = vc1;
  clampOut[2] = ac0;
  clampOut[3] = ac1;
  return changed;
}

function assembleHandSegmentsTop(
  knots: readonly FeasibleCorridorKnot[],
  boxes: readonly HandCorridorBox[],
  segRegimes: readonly TrajectoryRegime[],
  pFlat: Float64Array,
  vFlat: Float64Array,
  aFlat: Float64Array,
  nKnots: number,
): TrajectorySegment[] {
  const pArr: SplineChannel8[] = [];
  const vArr: SplineChannel8[] = [];
  const aArr: SplineChannel8[] = [];
  for (let k = 0; k < nKnots; k++) {
    const off = k * 8;
    const x = pFlat[off];
    const y = pFlat[off + 1];
    const z = pFlat[off + 2];
    const sx = pFlat[off + 3];
    const yaw = pFlat[off + 4];
    const pitch = pFlat[off + 5];
    const roll = pFlat[off + 6];
    const gain = pFlat[off + 7];
    if (
      k > 0 &&
      pArr[k - 1][0] === x &&
      pArr[k - 1][1] === y &&
      pArr[k - 1][2] === z &&
      pArr[k - 1][3] === sx &&
      pArr[k - 1][4] === yaw &&
      pArr[k - 1][5] === pitch &&
      pArr[k - 1][6] === roll &&
      pArr[k - 1][7] === gain
    ) {
      pArr.push(pArr[k - 1]);
    } else {
      pArr.push([x, y, z, sx, yaw, pitch, roll, gain]);
    }
    vArr.push(flatChannelOrZero(vFlat, off));
    aArr.push(flatChannelOrZero(aFlat, off));
  }

  const segments: TrajectorySegment[] = [];
  for (let i = 0; i + 1 < nKnots; i++) {
    const k0 = knots[i];
    const k1 = knots[i + 1];
    const p0 = pArr[i];
    const p1 = pArr[i + 1];
    const reg = segRegimes[i];
    let v0 = vArr[i];
    let v1 = vArr[i + 1];
    let a0 = aArr[i];
    let a1 = aArr[i + 1];

    if (
      p0 === p1 ||
      reg === 'SUSTAIN_LOCK' ||
      reg === 'SAME_KEY_REATTACK'
    ) {
      segments.push({
        startBeat: k0.beat,
        endBeat: k1.beat,
        startSec: k0.timeSec,
        endSec: k1.timeSec,
        regime: reg,
        p0,
        p1,
        v0: ZERO_CHANNEL_CONST,
        v1: ZERO_CHANNEL_CONST,
        a0: ZERO_CHANNEL_CONST,
        a1: ZERO_CHANNEL_CONST,
      });
      continue;
    }

    const T = Math.max(1e-4, k1.timeSec - k0.timeSec);
    const T2 = T * T;
    let clonedV0 = false;
    let clonedV1 = false;
    let clonedA0 = false;
    let clonedA1 = false;
    const bx0 = boxes[i];
    const bx1 = boxes[i + 1];
    for (let ch = 0; ch < 7; ch++) {
      const vc0Init = v0[ch];
      const vc1Init = v1[ch];
      const ac0Init = a0[ch];
      const ac1Init = a1[ch];
      if (vc0Init === 0 && vc1Init === 0 && ac0Init === 0 && ac1Init === 0) continue;
      const b0 =
        ch === 0
          ? bx0.x
          : ch === 1
            ? bx0.y
            : ch === 2
              ? bx0.z
              : ch === 3
                ? bx0.spreadX
                : ch === 4
                  ? bx0.yaw
                  : ch === 5
                    ? bx0.pitch
                    : bx0.roll;
      const b1 =
        ch === 0
          ? bx1.x
          : ch === 1
            ? bx1.y
            : ch === 2
              ? bx1.z
              : ch === 3
                ? bx1.spreadX
                : ch === 4
                  ? bx1.yaw
                  : ch === 5
                    ? bx1.pitch
                    : bx1.roll;
      if (
        clampChannelTangentOvershoot(
          p0[ch],
          p1[ch],
          vc0Init,
          vc1Init,
          ac0Init,
          ac1Init,
          b0,
          b1,
          T,
          T2,
        )
      ) {
        const vc0 = clampOut[0];
        const vc1 = clampOut[1];
        const ac0 = clampOut[2];
        const ac1 = clampOut[3];
        if (vc0 !== vc0Init) {
          if (!clonedV0) { v0 = [...v0]; clonedV0 = true; }
          v0[ch] = vc0;
        }
        if (vc1 !== vc1Init) {
          if (!clonedV1) { v1 = [...v1]; clonedV1 = true; }
          v1[ch] = vc1;
        }
        if (ac0 !== ac0Init) {
          if (!clonedA0) { a0 = [...a0]; clonedA0 = true; }
          a0[ch] = ac0;
        }
        if (ac1 !== ac1Init) {
          if (!clonedA1) { a1 = [...a1]; clonedA1 = true; }
          a1[ch] = ac1;
        }
      }
    }

    segments.push({
      startBeat: k0.beat,
      endBeat: k1.beat,
      startSec: k0.timeSec,
      endSec: k1.timeSec,
      regime: reg,
      p0,
      p1,
      v0,
      v1,
      a0,
      a1,
    });
  }

  return segments;
}

function findSegmentAtBeat(segments: readonly TrajectorySegment[], beat: number): TrajectorySegment {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (beat <= segments[mid].endBeat) hi = mid;
    else lo = mid + 1;
  }
  return segments[lo];
}

function findNextPrepWindow(preps: readonly PrepWindow[], beat: number): PrepWindow | undefined {
  if (preps.length === 0) return undefined;
  let lo = 0;
  let hi = preps.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (preps[mid].attackBeat <= beat + BEAT_EPS) lo = mid + 1;
    else hi = mid;
  }
  return lo < preps.length ? preps[lo] : undefined;
}

function findCurrentOnset(onsets: readonly OnsetMarker[], beat: number): OnsetMarker | undefined {
  if (onsets.length === 0) return undefined;
  let lo = 0;
  let hi = onsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (onsets[mid].beat <= beat + BEAT_EPS) lo = mid + 1;
    else hi = mid;
  }
  const idx = lo - 1;
  return idx >= 0 && beat < onsets[idx].endBeat + BEAT_EPS ? onsets[idx] : undefined;
}

function findReattackAtBeat(
  reattacks: readonly ReattackWindow[],
  beat: number,
): ReattackWindow | undefined {
  if (reattacks.length === 0) return undefined;
  let lo = 0;
  let hi = reattacks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (reattacks[mid].endBeat < beat - BEAT_EPS) lo = mid + 1;
    else hi = mid;
  }
  if (lo < reattacks.length) {
    const r = reattacks[lo];
    if (beat >= r.startBeat - BEAT_EPS && beat <= r.endBeat + BEAT_EPS) {
      return r;
    }
  }
  return undefined;
}

let knotScratchCap = 0;
let knotLeftHold = new Int32Array(0);
let knotRightHold = new Int32Array(0);
let knotLeftReattack = new Int32Array(0);
let knotRightReattack = new Int32Array(0);
let knotLeftIdleHold = new Int32Array(0);
let knotRightIdleHold = new Int32Array(0);
let knotLeftSubRelease = new Uint8Array(0);
let knotRightSubRelease = new Uint8Array(0);

function ensureKnotScratch(n: number): void {
  if (n <= knotScratchCap) return;
  const next = Math.max(n, knotScratchCap * 2, 256);
  knotScratchCap = next;
  knotLeftHold = new Int32Array(next);
  knotRightHold = new Int32Array(next);
  knotLeftReattack = new Int32Array(next);
  knotRightReattack = new Int32Array(next);
  knotLeftIdleHold = new Int32Array(next);
  knotRightIdleHold = new Int32Array(next);
  knotLeftSubRelease = new Uint8Array(next);
  knotRightSubRelease = new Uint8Array(next);
}

function computeIdleParkAnchorsTop(
  hand: Hand,
  ownIntervals: readonly HandIntervalMeta[],
  otherIntervals: readonly HandIntervalMeta[],
  otherHasPoses: boolean,
): void {
  if (!otherIntervals.length || !otherHasPoses) {
    for (let i = 0; i < ownIntervals.length; i++) {
      const iv = ownIntervals[i];
      if (iv.regime === 'IDLE_PARK') {
        iv.parkX = iv.pose?.x ?? iv.nextPose?.x ?? (hand === 'left' ? -1.4 : 0.55);
      }
    }
    return;
  }

  let i = 0;
  let oiStart = 0;
  while (i < ownIntervals.length) {
    if (ownIntervals[i].regime !== 'IDLE_PARK') {
      i++;
      continue;
    }
    const winStart = i;
    let winEnd = i;
    while (winEnd + 1 < ownIntervals.length && ownIntervals[winEnd + 1].regime === 'IDLE_PARK') {
      winEnd++;
    }
    const startBeat = ownIntervals[winStart].startBeat;
    const endBeat = ownIntervals[winEnd].endBeat;
    const releaseX = ownIntervals[winStart].pose?.x ?? ownIntervals[winStart].nextPose?.x ?? (hand === 'left' ? -1.4 : 0.55);
    const nextX = ownIntervals[winEnd].nextPose?.x ?? releaseX;

    while (oiStart < otherIntervals.length && otherIntervals[oiStart].endBeat < startBeat - BEAT_EPS) {
      oiStart++;
    }
    let safeBound = hand === 'left' ? Infinity : -Infinity;
    for (let oi = oiStart; oi < otherIntervals.length; oi++) {
      const oiv = otherIntervals[oi];
      if (oiv.startBeat > endBeat + BEAT_EPS) break;
      if (oiv.activeNotes.length > 0) {
        const oBox = computeSingleHandCorridorBox(hand === 'left' ? 'right' : 'left', oiv.startBeat, oiv);
        if (hand === 'left') {
          let minOtherKeyX = Infinity;
          for (let k = 0; k < oiv.activeNotes.length; k++) {
            const kx = getCachedKeySpecPure(oiv.activeNotes[k].midi).x;
            if (kx < minOtherKeyX) minOtherKeyX = kx;
          }
          const sPalm = oBox.preferredX - IDLE_YIELD_PALM_SEPARATION_X;
          const sKey = minOtherKeyX - 0.44 - 0.74 - 0.36;
          const s = Math.min(sPalm, sKey);
          if (s < safeBound) safeBound = s;
        } else {
          let maxOtherKeyX = -Infinity;
          for (let k = 0; k < oiv.activeNotes.length; k++) {
            const kx = getCachedKeySpecPure(oiv.activeNotes[k].midi).x;
            if (kx > maxOtherKeyX) maxOtherKeyX = kx;
          }
          const sPalm = oBox.preferredX + IDLE_YIELD_PALM_SEPARATION_X;
          const sKey = maxOtherKeyX + 0.44 + 0.74 + 0.36;
          const s = Math.max(sPalm, sKey);
          if (s > safeBound) safeBound = s;
        }
      }
    }

    let parkX = nextX;
    if (hand === 'left') {
      if (Number.isFinite(safeBound)) {
        if (releaseX <= safeBound && nextX <= safeBound) {
          parkX = nextX;
        } else {
          parkX = Math.min(safeBound, Math.max(Math.min(releaseX, nextX), safeBound));
        }
      }
    } else {
      if (Number.isFinite(safeBound)) {
        if (releaseX >= safeBound && nextX >= safeBound) {
          parkX = nextX;
        } else {
          parkX = Math.max(safeBound, Math.min(Math.max(releaseX, nextX), safeBound));
        }
      }
    }
    parkX = clampNumber(parkX, KEY_MIN_X - 0.35, KEY_MAX_X + 0.35);
    for (let k = winStart; k <= winEnd; k++) {
      ownIntervals[k].parkX = parkX;
    }
    if (
      winEnd + 1 < ownIntervals.length &&
      ownIntervals[winEnd + 1].regime === 'ACTIVE_TRANSITION' &&
      ownIntervals[winEnd + 1].activeNotes.length === 0
    ) {
      ownIntervals[winEnd + 1].prepFromX = parkX;
    }
    i = winEnd + 1;
  }
}

function advancePtrForKnotTop(
  intervals: readonly HandIntervalMeta[],
  ptr: number,
  beat: number,
  probeBeat: number,
  secPerBeat: number,
): number {
  let curPtr = ptr;
  while (curPtr + 1 < intervals.length && intervals[curPtr].endBeat <= probeBeat + BEAT_EPS) {
    const cur = intervals[curPtr];
    const nxt = intervals[curPtr + 1];
    const curDurSec = (cur.endBeat - cur.startBeat) * secPerBeat;
    const pinRelease =
      cur.activeNotes.length > 0 &&
      Math.abs(cur.endBeat - beat) <= 1.5e-3 &&
      nxt.activeNotes.length === 0 &&
      (cur.holdGroupId > 0 ||
        cur.reattackGroupId > 0 ||
        nxt.regime === 'IDLE_PARK' ||
        nxt.regime === 'END_TAIL' ||
        curDurSec >= 0.14);
    if (pinRelease) break;
    curPtr++;
  }
  return curPtr;
}

function unifyLockedSpansTop(
  side: 'left' | 'right',
  knots: readonly FeasibleCorridorKnot[],
  bothHandsPresent: boolean,
  holdGroupIds: Int32Array,
  reattackGroupIds: Int32Array,
  idleHoldGroupIds: Int32Array,
  subReleaseAfterHoldAtKnot: Uint8Array,
  otherHoldIds: Int32Array,
  otherReattackIds: Int32Array,
): void {
  const isLeft = side === 'left';
  const sign: 1 | -1 = isLeft ? -1 : 1;

  // 1. SUSTAIN_LOCK spans (including trailing release/pre-split boundary knot end+1)
  let k = 0;
  while (k < knots.length) {
    const g = holdGroupIds[k];
    if (g <= 0) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < knots.length && holdGroupIds[end + 1] === g) end++;
    const bFirst = isLeft ? knots[k].left : knots[k].right;
    let lockX = bFirst.preferredX;
    let lockY = bFirst.preferredY;
    let lockZ = bFirst.preferredZ;
    let lockSpread = bFirst.preferredSpreadX;
    let lockYaw = bFirst.preferredYaw;
    for (let j = k + 1; j <= end; j++) {
      const b = isLeft ? knots[j].left : knots[j].right;
      if (isLeft ? b.preferredX < lockX : b.preferredX > lockX) lockX = b.preferredX;
      if (b.preferredY > lockY) lockY = b.preferredY;
      if (b.preferredZ < lockZ) lockZ = b.preferredZ;
      if (b.preferredSpreadX > lockSpread) lockSpread = b.preferredSpreadX;
      if (Math.abs(b.preferredYaw) > Math.abs(lockYaw)) lockYaw = b.preferredYaw;
    }
    let lockEnd = end;
    if (end + 1 < knots.length) {
      const bEnd = isLeft ? knots[end].left : knots[end].right;
      const bNext = isLeft ? knots[end + 1].left : knots[end + 1].right;
      let sameNotes = bNext.activeNotes.length === bEnd.activeNotes.length;
      if (sameNotes && bNext.activeNotes.length > 0) {
        for (let q = 0; q < bNext.activeNotes.length; q++) {
          if (bNext.activeNotes[q].id !== bEnd.activeNotes[q].id) {
            sameNotes = false;
            break;
          }
        }
      }
      if (sameNotes && holdGroupIds[end + 1] <= 0 && bNext.regime === 'ACTIVE_TRANSITION') {
        bNext.x = [Math.min(bNext.x[0], lockX), Math.max(bNext.x[1], lockX)];
        bNext.y = [Math.min(bNext.y[0], lockY), Math.max(bNext.y[1], lockY)];
        bNext.z = [Math.min(bNext.z[0], lockZ), Math.max(bNext.z[1], lockZ)];
        lockEnd = end + 1;
      }
    }
    for (let j = k; j <= lockEnd; j++) {
      const b = isLeft ? knots[j].left : knots[j].right;
      b.preferredX = clampNumber(lockX, b.x[0], b.x[1]);
      b.preferredY = clampNumber(lockY, b.y[0], b.y[1]);
      b.preferredZ = clampNumber(lockZ, b.z[0], b.z[1]);
      b.preferredSpreadX = lockSpread;
      b.preferredYaw = lockYaw;
    }
    if (end + 1 < knots.length && subReleaseAfterHoldAtKnot[end + 1] === 1 && holdGroupIds[end + 1] <= 0) {
      const bEnd = isLeft ? knots[end].left : knots[end].right;
      const bNext = isLeft ? knots[end + 1].left : knots[end + 1].right;
      if (bNext.regime !== 'IDLE_PARK' && bNext.regime !== 'END_TAIL') {
        let allowSubHold = true;
        if (bothHandsPresent) {
          const bOther = isLeft ? knots[end + 1].right : knots[end + 1].left;
          const curGap = Math.abs(bNext.preferredX - bOther.preferredX);
          const lockedGap = isLeft
            ? bOther.preferredX - bEnd.preferredX
            : bEnd.preferredX - bOther.preferredX;
          if (
            lockedGap < MIN_PALM_SEPARATION_X + 0.12 ||
            (lockedGap < curGap - 0.04 && lockedGap < MIN_PALM_SEPARATION_X + 0.35)
          ) {
            allowSubHold = false;
          }
        }
        if (allowSubHold) {
          bNext.x = [Math.min(bNext.x[0], bEnd.preferredX), Math.max(bNext.x[1], bEnd.preferredX)];
          bNext.y = [Math.min(bNext.y[0], bEnd.preferredY), Math.max(bNext.y[1], bEnd.preferredY)];
          bNext.z = [Math.min(bNext.z[0], bEnd.preferredZ), Math.max(bNext.z[1], bEnd.preferredZ)];
          bNext.preferredX = bEnd.preferredX;
          bNext.preferredY = bEnd.preferredY;
          bNext.preferredZ = bEnd.preferredZ;
          bNext.preferredSpreadX = clampNumber(bEnd.preferredSpreadX, 1.0, MAX_PALM_SPREAD_X);
          bNext.preferredYaw = clampNumber(bEnd.preferredYaw, bNext.yaw[0], bNext.yaw[1]);
        }
      }
    }
    k = end + 1;
  }

  // 2. SAME_KEY_REATTACK spans
  k = 0;
  while (k < knots.length) {
    const rg = reattackGroupIds[k];
    if (rg <= 0) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < knots.length && reattackGroupIds[end + 1] === rg) end++;
    if (end > k) {
      let loIntersect = -Infinity;
      let hiIntersect = Infinity;
      let anchorY = Infinity;
      let anchorZ = Infinity;
      let anchorYaw = 0;
      let anchorSpread = 1.0;
      let outerX = sign === -1 ? Infinity : -Infinity;
      let activeCount = 0;
      for (let j = k; j <= end; j++) {
        const b = isLeft ? knots[j].left : knots[j].right;
        if (b.activeNotes.length > 0) {
          if (b.x[0] > loIntersect) loIntersect = b.x[0];
          if (b.x[1] < hiIntersect) hiIntersect = b.x[1];
          if (isLeft ? b.preferredX < outerX : b.preferredX > outerX) outerX = b.preferredX;
          activeCount++;
          if (b.preferredY < anchorY) anchorY = b.preferredY;
          if (b.preferredZ < anchorZ) anchorZ = b.preferredZ;
          if (Math.abs(b.preferredYaw) > Math.abs(anchorYaw)) anchorYaw = b.preferredYaw;
          if (b.preferredSpreadX > anchorSpread) anchorSpread = b.preferredSpreadX;
        }
      }
      if (k > 0 && holdGroupIds[k - 1] > 0) {
        const bPrev = isLeft ? knots[k - 1].left : knots[k - 1].right;
        const bFirstR = isLeft ? knots[k].left : knots[k].right;
        if (
          bFirstR.activeNotes.length > 0 &&
          bFirstR.activeNotes.every((n) =>
            bPrev.activeNotes.some((pn) => pn.midi === n.midi && pn.finger === n.finger),
          )
        ) {
          if (Math.abs(bPrev.preferredX - clampNumber(bPrev.preferredX, loIntersect, hiIntersect)) <= 0.06) {
            outerX = bPrev.preferredX;
            loIntersect = Math.min(loIntersect, bPrev.preferredX);
            hiIntersect = Math.max(hiIntersect, bPrev.preferredX);
          }
          if (bPrev.preferredZ >= bFirstR.z[0] - 0.06 && bPrev.preferredZ <= bFirstR.z[1] + 0.06) {
            anchorZ = bPrev.preferredZ;
          }
          if (bPrev.preferredY >= bFirstR.y[0] - 0.06 && bPrev.preferredY <= bFirstR.y[1] + 0.06) {
            anchorY = bPrev.preferredY;
          }
        }
      }
      if (activeCount > 0) {
        let yawConeLo = -Infinity;
        let yawConeHi = Infinity;
        for (let j = k; j <= end; j++) {
          const b = isLeft ? knots[j].left : knots[j].right;
          if (b.activeNotes.length > 0) {
            const c = computePureSplayConeInterval(
              side,
              b.activeNotes,
              anchorSpread,
              anchorYaw,
              anchorZ,
              anchorY,
            );
            if (c.loX > yawConeLo) yawConeLo = c.loX;
            if (c.hiX < yawConeHi) yawConeHi = c.hiX;
          }
        }
        if (loIntersect <= hiIntersect && yawConeLo <= yawConeHi) {
          let anchorX = clampNumber(outerX, loIntersect, hiIntersect);
          anchorX = clampNumber(anchorX, yawConeLo, yawConeHi);
          for (let j = k; j <= end; j++) {
            const b = isLeft ? knots[j].left : knots[j].right;
            if (b.x[0] > anchorX || b.x[1] < anchorX) {
              b.x = [b.x[0] < anchorX ? b.x[0] : anchorX, b.x[1] > anchorX ? b.x[1] : anchorX];
            }
            b.preferredX = anchorX;
            b.preferredY = anchorY;
            b.preferredZ = anchorZ;
            b.preferredYaw = anchorYaw;
            b.preferredSpreadX = anchorSpread;
          }
        } else {
          let coneLo = -Infinity;
          let coneHi = Infinity;
          for (let j = k; j <= end; j++) {
            const b = isLeft ? knots[j].left : knots[j].right;
            if (b.activeNotes.length > 0) {
              const c = computePureSplayConeInterval(
                side,
                b.activeNotes,
                anchorSpread,
                0,
                anchorZ,
                anchorY,
              );
              if (c.loX > coneLo) coneLo = c.loX;
              if (c.hiX < coneHi) coneHi = c.hiX;
            }
          }
          if (coneLo <= coneHi) {
            const anchorX = clampNumber(outerX, coneLo, coneHi);
            for (let j = k; j <= end; j++) {
              const b = isLeft ? knots[j].left : knots[j].right;
              if (b.x[0] > anchorX || b.x[1] < anchorX) {
                b.x = [b.x[0] < anchorX ? b.x[0] : anchorX, b.x[1] > anchorX ? b.x[1] : anchorX];
              }
              b.preferredX = anchorX;
              b.preferredY = anchorY;
              b.preferredZ = anchorZ;
              b.preferredYaw = 0;
              b.preferredSpreadX = anchorSpread;
            }
          } else {
            for (let j = k; j <= end; j++) {
              const b = isLeft ? knots[j].left : knots[j].right;
              if (b.activeNotes.length > 0) {
                b.preferredX = clampNumber(outerX, b.x[0], b.x[1]);
              }
            }
            for (let j = k; j <= end; j++) {
              const b = isLeft ? knots[j].left : knots[j].right;
              if (b.activeNotes.length === 0) {
                let prevActX = NaN;
                let nextActX = NaN;
                for (let p = j - 1; p >= k; p--) {
                  const bp = isLeft ? knots[p].left : knots[p].right;
                  if (bp.activeNotes.length > 0) { prevActX = bp.preferredX; break; }
                }
                for (let p = j + 1; p <= end; p++) {
                  const bn = isLeft ? knots[p].left : knots[p].right;
                  if (bn.activeNotes.length > 0) { nextActX = bn.preferredX; break; }
                }
                const targetEmptyX =
                  Number.isFinite(prevActX) && Number.isFinite(nextActX)
                    ? 0.5 * (prevActX + nextActX)
                    : Number.isFinite(prevActX)
                      ? prevActX
                      : Number.isFinite(nextActX)
                        ? nextActX
                        : outerX;
                b.preferredX = clampNumber(targetEmptyX, b.x[0], b.x[1]);
                b.preferredY = clampNumber(anchorY, b.y[0], b.y[1]);
                b.preferredZ = clampNumber(anchorZ, b.z[0], b.z[1]);
                b.preferredYaw = 0;
              }
            }
          }
        }
      }
    }
    k = end + 1;
  }

  // 3. IDLE_PARK hold spans (unify X, Y, and Z)
  k = 0;
  while (k < knots.length) {
    const ig = idleHoldGroupIds[k];
    if (ig <= 0) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < knots.length && idleHoldGroupIds[end + 1] === ig) end++;
    if (end >= k) {
      const bFirst = isLeft ? knots[k].left : knots[k].right;
      let idleX = bFirst.preferredX;
      let idleY = bFirst.preferredY;
      let idleZ = bFirst.preferredZ;
      for (let j = k + 1; j <= end; j++) {
        const b = isLeft ? knots[j].left : knots[j].right;
        if (isLeft ? b.preferredX < idleX : b.preferredX > idleX) idleX = b.preferredX;
        if (b.preferredY > idleY) idleY = b.preferredY;
        if (b.preferredZ > idleZ) idleZ = b.preferredZ;
      }
      let idleEnd = end;
      if (end + 1 < knots.length) {
        const bNext = isLeft ? knots[end + 1].left : knots[end + 1].right;
        if (bNext.activeNotes.length === 0 && (bNext.regime === 'ACTIVE_TRANSITION' || bNext.regime === 'END_TAIL')) {
          idleEnd = end + 1;
        }
      }
      for (let j = k; j <= idleEnd; j++) {
        const b = isLeft ? knots[j].left : knots[j].right;
        b.preferredX = clampNumber(idleX, b.x[0], b.x[1]);
        b.preferredY = clampNumber(idleY, b.y[0], b.y[1]);
        b.preferredZ = clampNumber(idleZ, b.z[0], b.z[1]);
        b.preferredYaw = 0;
      }
    }
    k = end + 1;
  }

  if (bothHandsPresent) {
    for (let j = 0; j < knots.length; j++) {
      if (
        holdGroupIds[j] > 0 &&
        otherHoldIds[j] <= 0 &&
        otherReattackIds[j] <= 0 &&
        !(j > 0 && otherHoldIds[j - 1] > 0 && (isLeft ? knots[j].right : knots[j].left).regime === 'ACTIVE_TRANSITION')
      ) {
        const lB = knots[j].left;
        const rB = knots[j].right;
        const lockedBox = isLeft ? lB : rB;
        const snapX = lockedBox.preferredX;
        const snapY = lockedBox.preferredY;
        const snapZ = lockedBox.preferredZ;
        const snapSpread = lockedBox.preferredSpreadX;
        const snapYaw = lockedBox.preferredYaw;
        const savedHoldL = lB.holdLock;
        const savedHoldR = rB.holdLock;
        if (isLeft) lB.holdLock = true;
        else rB.holdLock = true;
        projectTwoHandCorridorKnot(lB, rB);
        lB.holdLock = savedHoldL;
        rB.holdLock = savedHoldR;
        lockedBox.preferredX = snapX;
        lockedBox.preferredY = snapY;
        lockedBox.preferredZ = snapZ;
        lockedBox.preferredSpreadX = snapSpread;
        lockedBox.preferredYaw = snapYaw;
      } else if (!isLeft && holdGroupIds[j] > 0 && otherHoldIds[j] > 0) {
        const lB = knots[j].left;
        const rB = knots[j].right;
        if (
          Math.abs(lB.preferredY - rB.preferredY) < 0.24 &&
          rB.preferredX - lB.preferredX < MIN_PALM_SEPARATION_X &&
          lB.preferredY > WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET + 0.22
        ) {
          const dropY = Math.max(rB.y[0], WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET);
          const dropZ = clampNumber(rB.z[1], rB.z[0], rB.z[1]);
          const gR = holdGroupIds[j];
          for (let q = j; q >= 0 && holdGroupIds[q] === gR; q--) {
            knots[q].right.preferredY = clampNumber(dropY, knots[q].right.y[0], knots[q].right.y[1]);
            knots[q].right.preferredZ = clampNumber(dropZ, knots[q].right.z[0], knots[q].right.z[1]);
          }
          for (let q = j + 1; q < knots.length && holdGroupIds[q] === gR; q++) {
            knots[q].right.preferredY = clampNumber(dropY, knots[q].right.y[0], knots[q].right.y[1]);
            knots[q].right.preferredZ = clampNumber(dropZ, knots[q].right.z[0], knots[q].right.z[1]);
          }
        }
      }
    }
  }
}

function smoothEndTailKnotsTop(
  side: 'left' | 'right',
  knots: readonly FeasibleCorridorKnot[],
  intervals: readonly HandIntervalMeta[],
  bothHandsPresent: boolean,
  songEndBeat: number,
  tailEndBeat: number,
  secPerBeat: number,
): void {
  const isLeft = side === 'left';
  let tailIntervalStart = NaN;
  let tailIntervalIsHold = false;
  for (let i = 0; i < intervals.length; i++) {
    if (intervals[i].regime === 'END_TAIL') {
      tailIntervalStart = intervals[i].startBeat;
      tailIntervalIsHold = !!intervals[i].isEndTailHold;
      break;
    }
  }
  if (!Number.isFinite(tailIntervalStart)) return;
  let anchorIdx = -1;
  for (let k = 0; k < knots.length; k++) {
    if (knots[k].beat >= tailIntervalStart - 1.5e-3) {
      anchorIdx = k;
      break;
    }
  }
  if (anchorIdx <= 0) return;
  const anchor = isLeft ? knots[anchorIdx].left : knots[anchorIdx].right;
  const prevBox = isLeft ? knots[anchorIdx - 1].left : knots[anchorIdx - 1].right;
  if (!tailIntervalIsHold && (prevBox.activeNotes.length > 0 || prevBox.regime === 'IDLE_PARK')) {
    anchor.preferredX = prevBox.preferredX;
    anchor.plannedX = prevBox.plannedX;
    anchor.x = [prevBox.preferredX, prevBox.preferredX];
    anchor.preferredY = prevBox.preferredY;
    anchor.preferredZ = prevBox.preferredZ;
    anchor.preferredSpreadX = prevBox.preferredSpreadX;
    anchor.preferredYaw = prevBox.preferredYaw;
    anchor.preferredPitch = prevBox.preferredPitch;
    anchor.preferredRoll = prevBox.preferredRoll;
  }
  const rawStartBeat = knots[anchorIdx].beat;
  const earlyFinishSec = (songEndBeat - rawStartBeat) * secPerBeat;
  const startBeat = earlyFinishSec >= 0.35 ? Math.max(rawStartBeat, songEndBeat - 0.02 / secPerBeat) : rawStartBeat;
  const settleEndBeat = Math.min(tailEndBeat, Math.max(startBeat + END_TAIL_SEC / secPerBeat, songEndBeat + END_TAIL_SEC / secPerBeat));
  const span = Math.max(1e-4, settleEndBeat - startBeat);
  const finalBx = isLeft ? knots[knots.length - 1].left : knots[knots.length - 1].right;
  const baseNeutral = isLeft ? -BOTH_IDLE_PALM_SEPARATION_X * 0.5 : BOTH_IDLE_PALM_SEPARATION_X * 0.5;
  let targetX = clampNumber(
    baseNeutral,
    anchor.preferredX - WHITE_KEY_PITCH * 7.5,
    anchor.preferredX + WHITE_KEY_PITCH * 7.5,
  );
  if (bothHandsPresent) {
    if (isLeft) {
      targetX = Math.min(targetX, knots[knots.length - 1].right.preferredX - BOTH_IDLE_PALM_SEPARATION_X);
    } else {
      targetX = Math.max(targetX, knots[knots.length - 1].left.preferredX + BOTH_IDLE_PALM_SEPARATION_X);
    }
    targetX = clampNumber(
      targetX,
      anchor.preferredX - WHITE_KEY_PITCH * 7.5,
      anchor.preferredX + WHITE_KEY_PITCH * 7.5,
    );
  }
  const targetY = finalBx.preferredY;
  const targetZ = finalBx.preferredZ;
  for (let k = anchorIdx + 1; k < knots.length; k++) {
    const b = isLeft ? knots[k].left : knots[k].right;
    if (knots[k].beat <= startBeat + BEAT_EPS) {
      b.preferredX = anchor.preferredX;
      b.plannedX = anchor.preferredX;
      b.x = [anchor.preferredX, anchor.preferredX];
      b.preferredY = anchor.preferredY;
      b.preferredZ = anchor.preferredZ;
      b.preferredSpreadX = anchor.preferredSpreadX;
      b.preferredYaw = anchor.preferredYaw;
      b.preferredPitch = anchor.preferredPitch;
      b.preferredRoll = anchor.preferredRoll;
      continue;
    }
    const u = clampNumber((knots[k].beat - startBeat) / span, 0, 1);
    const s = smoothstepNumber(u, 0, 1);
    const x = lerpNumber(anchor.preferredX, targetX, s);
    b.preferredX = x;
    b.plannedX = x;
    b.x = [x, x];
    b.preferredY = lerpNumber(anchor.preferredY, targetY, s);
    b.preferredZ = lerpNumber(anchor.preferredZ, targetZ, s);
    b.preferredSpreadX = lerpNumber(anchor.preferredSpreadX, 1.0, s);
    b.preferredYaw = lerpNumber(anchor.preferredYaw, 0, s);
    b.preferredPitch = lerpNumber(anchor.preferredPitch, 0, s);
    b.preferredRoll = lerpNumber(anchor.preferredRoll, 0, s);
  }
}

function mergeKnotBeatsTop(
  lIvs: readonly HandIntervalMeta[],
  rIvs: readonly HandIntervalMeta[],
  tailEndBeat: number,
): number[] {
  const beats: number[] = [];
  beats.push(0);
  let li = 0;
  let lPhase = 0;
  let ri = 0;
  let rPhase = 0;
  while (li < lIvs.length || ri < rIvs.length) {
    const lb = li < lIvs.length ? (lPhase === 0 ? lIvs[li].startBeat : lIvs[li].endBeat) : Infinity;
    const rb = ri < rIvs.length ? (rPhase === 0 ? rIvs[ri].startBeat : rIvs[ri].endBeat) : Infinity;
    if (lb <= rb) {
      if (lb - beats[beats.length - 1] > 1e-5) beats.push(lb);
      if (lPhase === 0) lPhase = 1;
      else {
        lPhase = 0;
        li++;
      }
    } else {
      if (rb - beats[beats.length - 1] > 1e-5) beats.push(rb);
      if (rPhase === 0) rPhase = 1;
      else {
        rPhase = 0;
        ri++;
      }
    }
  }
  if (tailEndBeat - beats[beats.length - 1] > 1e-5) beats.push(tailEndBeat);
  return beats;
}

function buildCorridorKnotsTop(
  beats: readonly number[],
  leftBuilt: ReturnType<typeof buildHandIntervals>,
  rightBuilt: ReturnType<typeof buildHandIntervals>,
  bothHandsPresent: boolean,
  secPerBeat: number,
): FeasibleCorridorKnot[] {
  const knots: FeasibleCorridorKnot[] = [];
  ensureKnotScratch(beats.length);
  const leftHoldGroupAtKnot = knotLeftHold;
  const rightHoldGroupAtKnot = knotRightHold;
  const leftReattackGroupAtKnot = knotLeftReattack;
  const rightReattackGroupAtKnot = knotRightReattack;
  const leftIdleHoldGroupAtKnot = knotLeftIdleHold;
  const rightIdleHoldGroupAtKnot = knotRightIdleHold;
  const leftSubReleaseAfterHoldAtKnot = knotLeftSubRelease;
  const rightSubReleaseAfterHoldAtKnot = knotRightSubRelease;
  leftSubReleaseAfterHoldAtKnot.fill(0, 0, beats.length);
  rightSubReleaseAfterHoldAtKnot.fill(0, 0, beats.length);

  let lPtr = 0;
  let rPtr = 0;
  let prevLPtr = -1;
  let prevRPtr = -1;
  let prevLeftBox: HandCorridorBox | null = null;
  let prevRightBox: HandCorridorBox | null = null;
  for (let k = 0; k < beats.length; k++) {
    const beat = beats[k];
    const probeBeat = k + 1 < beats.length ? Math.min(beat + 1e-4, 0.5 * (beat + beats[k + 1])) : beat;
    lPtr = advancePtrForKnotTop(leftBuilt.intervals, lPtr, beat, probeBeat, secPerBeat);
    rPtr = advancePtrForKnotTop(rightBuilt.intervals, rPtr, beat, probeBeat, secPerBeat);
    const lIv = leftBuilt.intervals[lPtr];
    const rIv = rightBuilt.intervals[rPtr];
    leftHoldGroupAtKnot[k] = lIv.holdGroupId;
    rightHoldGroupAtKnot[k] = rIv.holdGroupId;
    leftReattackGroupAtKnot[k] = lIv.reattackGroupId;
    rightReattackGroupAtKnot[k] = rIv.reattackGroupId;
    leftIdleHoldGroupAtKnot[k] = lIv.idleHoldGroupId ?? -1;
    rightIdleHoldGroupAtKnot[k] = rIv.idleHoldGroupId ?? -1;
    if (
      lIv.isSubRelease &&
      lPtr > 0 &&
      leftBuilt.intervals[lPtr - 1].holdGroupId > 0 &&
      Math.abs(leftBuilt.intervals[lPtr - 1].endBeat - beat) <= 1.5e-3
    ) {
      leftSubReleaseAfterHoldAtKnot[k] = 1;
    }
    if (
      rIv.isSubRelease &&
      rPtr > 0 &&
      rightBuilt.intervals[rPtr - 1].holdGroupId > 0 &&
      Math.abs(rightBuilt.intervals[rPtr - 1].endBeat - beat) <= 1.5e-3
    ) {
      rightSubReleaseAfterHoldAtKnot[k] = 1;
    }

    let leftBox: HandCorridorBox;
    if (lPtr === prevLPtr && prevLeftBox !== null) {
      leftBox = cloneCorridorBox(prevLeftBox);
    } else {
      const rawL = computeSingleHandCorridorBox('left', beat, lIv, secPerBeat);
      const lStatic =
        lIv.activeNotes.length > 0 ||
        (lIv.idleHoldGroupId ?? -1) > 0 ||
        (lIv.regime === 'END_TAIL' && !!lIv.isEndTailHold);
      if (lStatic && k + 1 < beats.length && beats[k + 1] < lIv.endBeat - 1e-4) {
        prevLeftBox = rawL;
        prevLPtr = lPtr;
        leftBox = cloneCorridorBox(rawL);
      } else {
        prevLeftBox = null;
        prevLPtr = -1;
        leftBox = rawL;
      }
    }

    let rightBox: HandCorridorBox;
    if (rPtr === prevRPtr && prevRightBox !== null) {
      rightBox = cloneCorridorBox(prevRightBox);
    } else {
      const rawR = computeSingleHandCorridorBox('right', beat, rIv, secPerBeat);
      const rStatic =
        rIv.activeNotes.length > 0 ||
        (rIv.idleHoldGroupId ?? -1) > 0 ||
        (rIv.regime === 'END_TAIL' && !!rIv.isEndTailHold);
      if (rStatic && k + 1 < beats.length && beats[k + 1] < rIv.endBeat - 1e-4) {
        prevRightBox = rawR;
        prevRPtr = rPtr;
        rightBox = cloneCorridorBox(rawR);
      } else {
        prevRightBox = null;
        prevRPtr = -1;
        rightBox = rawR;
      }
    }

    if (bothHandsPresent) {
      projectTwoHandCorridorKnot(leftBox, rightBox);
    }

    knots.push({
      beat,
      timeSec: beat * secPerBeat,
      left: leftBox,
      right: rightBox,
    });
  }

  // Keep zero-pose unplayed hand stably parked without ever chasing the active hand frame-by-frame
  if (!leftBuilt.extra.hasPoses && rightBuilt.extra.hasPoses) {
    let minRightX = Infinity;
    for (let k = 0; k < knots.length; k++) {
      if (knots[k].right.regime !== 'END_TAIL' && knots[k].right.preferredX < minRightX) {
        minRightX = knots[k].right.preferredX;
      }
    }
    const baseParkL = -BOTH_IDLE_PALM_SEPARATION_X * 0.5;
    const safeParkL = Number.isFinite(minRightX)
      ? clampNumber(Math.min(baseParkL, minRightX - BOTH_IDLE_PALM_SEPARATION_X), KEY_MIN_X - 0.35, baseParkL)
      : baseParkL;
    for (let k = 0; k < knots.length; k++) {
      const lb = knots[k].left;
      lb.preferredX = safeParkL;
      lb.plannedX = safeParkL;
      lb.x = [safeParkL, safeParkL];
    }
  } else if (!rightBuilt.extra.hasPoses && leftBuilt.extra.hasPoses) {
    let maxLeftX = -Infinity;
    for (let k = 0; k < knots.length; k++) {
      if (knots[k].left.regime !== 'END_TAIL' && knots[k].left.preferredX > maxLeftX) {
        maxLeftX = knots[k].left.preferredX;
      }
    }
    const baseParkR = BOTH_IDLE_PALM_SEPARATION_X * 0.5;
    const safeParkR = Number.isFinite(maxLeftX)
      ? clampNumber(Math.max(baseParkR, maxLeftX + BOTH_IDLE_PALM_SEPARATION_X), baseParkR, KEY_MAX_X + 0.35)
      : baseParkR;
    for (let k = 0; k < knots.length; k++) {
      const rb = knots[k].right;
      rb.preferredX = safeParkR;
      rb.plannedX = safeParkR;
      rb.x = [safeParkR, safeParkR];
    }
  }

  return knots;
}

export class TrajectoryPlanner {
  public buildPlan(
    leftPoses: readonly PoseSegment[],
    rightPoses: readonly PoseSegment[],
    bpm: number,
    totalBeats: number,
    dynamics: readonly DynamicEvent[],
  ): TwoHandTrajectoryPlan {
    const safeBpm = Math.max(20, Number.isFinite(bpm) ? bpm : 120);
    const secPerBeat = 60 / safeBpm;

    const cleanLeft = sanitizePoses(leftPoses);
    const cleanRight = sanitizePoses(rightPoses);

    let lastReleaseBeat = 0;
    for (let i = 0; i < cleanLeft.length; i++) {
      for (let j = 0; j < cleanLeft[i].notes.length; j++) {
        if (cleanLeft[i].notes[j].release > lastReleaseBeat) {
          lastReleaseBeat = cleanLeft[i].notes[j].release;
        }
      }
    }
    for (let i = 0; i < cleanRight.length; i++) {
      for (let j = 0; j < cleanRight[i].notes.length; j++) {
        if (cleanRight[i].notes[j].release > lastReleaseBeat) {
          lastReleaseBeat = cleanRight[i].notes[j].release;
        }
      }
    }

    const songEndBeat = Math.max(1, Number.isFinite(totalBeats) ? totalBeats : 1, lastReleaseBeat);
    const tailEndBeat = songEndBeat + END_TAIL_SEC / secPerBeat;

    const leftBuilt = buildHandIntervals('left', cleanLeft, secPerBeat, songEndBeat, lastReleaseBeat, tailEndBeat, dynamics);
    const rightBuilt = buildHandIntervals('right', cleanRight, secPerBeat, songEndBeat, lastReleaseBeat, tailEndBeat, dynamics);

    computeIdleParkAnchorsTop('left', leftBuilt.intervals, rightBuilt.intervals, rightBuilt.extra.hasPoses);
    computeIdleParkAnchorsTop('right', rightBuilt.intervals, leftBuilt.intervals, leftBuilt.extra.hasPoses);

    const beats = mergeKnotBeatsTop(leftBuilt.intervals, rightBuilt.intervals, tailEndBeat);
    const bothHandsPresent = leftBuilt.extra.hasPoses && rightBuilt.extra.hasPoses;
    const knots = buildCorridorKnotsTop(beats, leftBuilt, rightBuilt, bothHandsPresent, secPerBeat);

    unifyLockedSpansTop(
      'left',
      knots,
      bothHandsPresent,
      knotLeftHold,
      knotLeftReattack,
      knotLeftIdleHold,
      knotLeftSubRelease,
      knotRightHold,
      knotRightReattack,
    );
    unifyLockedSpansTop(
      'right',
      knots,
      bothHandsPresent,
      knotRightHold,
      knotRightReattack,
      knotRightIdleHold,
      knotRightSubRelease,
      knotLeftHold,
      knotLeftReattack,
    );
    smoothEndTailKnotsTop('left', knots, leftBuilt.intervals, bothHandsPresent, songEndBeat, tailEndBeat, secPerBeat);
    smoothEndTailKnotsTop('right', knots, rightBuilt.intervals, bothHandsPresent, songEndBeat, tailEndBeat, secPerBeat);

    const leftSegments = buildOptimizedHandSegments('left', knots, leftBuilt.intervals, bothHandsPresent);
    const rightSegments = buildOptimizedHandSegments('right', knots, rightBuilt.intervals, bothHandsPresent);

    const leftTraj: SingleHandTrajectory = { hand: 'left', segments: leftSegments, knots };
    const rightTraj: SingleHandTrajectory = { hand: 'right', segments: rightSegments, knots };

    const plan: TwoHandTrajectoryPlan = {
      bpm: safeBpm,
      totalBeats: songEndBeat,
      leftPoses: cleanLeft as HandPose[],
      rightPoses: cleanRight as HandPose[],
      left: leftTraj,
      right: rightTraj,
      dynamics,
    };

    planExtraCache.set(plan, {
      secPerBeat,
      left: leftBuilt.extra,
      right: rightBuilt.extra,
      twoHandCoupled: bothHandsPresent,
    });

    return plan;
  }

  public sample(
    plan: TwoHandTrajectoryPlan,
    hand: Hand,
    beat: number,
    isPlaying: boolean,
    dt: number,
    prevState?: TrajectoryState,
    showDynamics = true,
  ): TrajectoryState {
    const sign: 1 | -1 = hand === 'right' ? 1 : -1;
    const traj = hand === 'left' ? plan.left : plan.right;
    const poses = hand === 'left' ? plan.leftPoses : plan.rightPoses;
    const segs = traj.segments;
    const extra = planExtraCache.get(plan);
    const secPerBeat = extra?.secPerBeat ?? 60 / Math.max(20, plan.bpm);
    const handExtra = extra ? (hand === 'left' ? extra.left : extra.right) : undefined;

    let x = hand === 'left' ? -BOTH_IDLE_PALM_SEPARATION_X * 0.5 : BOTH_IDLE_PALM_SEPARATION_X * 0.5;
    let y = WHITE_KEY_TOP_Y + PALM_BASE_Y_OFFSET + 0.1;
    let z = KEY_FRONT_Z + PALM_BASE_Z_OFFSET;
    let spreadX = 1.0;
    let yaw = 0;
    let pitch = PALM_BASE_PITCH;
    let roll = -sign * PALM_BASE_ROLL;
    let expressGain = 0;
    let segRegime: TrajectoryRegime = 'END_TAIL';

    if (segs.length > 0) {
      const clampedBeat = clampNumber(beat, segs[0].startBeat, segs[segs.length - 1].endBeat);
      const seg = findSegmentAtBeat(segs, clampedBeat);
      segRegime = seg.regime;
      const spanBeats = Math.max(1e-6, seg.endBeat - seg.startBeat);
      let s = clampNumber((clampedBeat - seg.startBeat) / spanBeats, 0, 1);
      const T = Math.max(1e-4, seg.endSec - seg.startSec);
      if (seg.regime === 'SUSTAIN_LOCK' && T >= 0.22) {
        const dp =
          Math.abs(seg.p1[0] - seg.p0[0]) +
          Math.abs(seg.p1[1] - seg.p0[1]) +
          Math.abs(seg.p1[2] - seg.p0[2]);
        if (dp > 1e-6 && dp < 0.08) {
          const tailSec = Math.min(0.085, T * 0.24);
          const tailStartU = Math.max(0, 1 - tailSec / T);
          s = s <= tailStartU ? 0 : smoothstepNumber(s, tailStartU, 1);
        }
      }

      x = evalQuinticHermiteChannel(seg.p0[0], seg.p1[0], seg.v0[0], seg.v1[0], seg.a0[0], seg.a1[0], T, s);
      y = evalQuinticHermiteChannel(seg.p0[1], seg.p1[1], seg.v0[1], seg.v1[1], seg.a0[1], seg.a1[1], T, s);
      z = evalQuinticHermiteChannel(seg.p0[2], seg.p1[2], seg.v0[2], seg.v1[2], seg.a0[2], seg.a1[2], T, s);
      spreadX = clampNumber(
        evalQuinticHermiteChannel(seg.p0[3], seg.p1[3], seg.v0[3], seg.v1[3], seg.a0[3], seg.a1[3], T, s),
        1.0,
        MAX_PALM_SPREAD_X,
      );
      yaw = evalQuinticHermiteChannel(seg.p0[4], seg.p1[4], seg.v0[4], seg.v1[4], seg.a0[4], seg.a1[4], T, s);
      pitch = evalQuinticHermiteChannel(seg.p0[5], seg.p1[5], seg.v0[5], seg.v1[5], seg.a0[5], seg.a1[5], T, s);
      roll = evalQuinticHermiteChannel(seg.p0[6], seg.p1[6], seg.v0[6], seg.v1[6], seg.a0[6], seg.a1[6], T, s);
      expressGain = clampNumber(lerpNumber(seg.p0[7], seg.p1[7], s), 0, 1);
    }

    // Active & upcoming notes at exact beat (binary search)
    let activeNotes: readonly PlannedNote[] = [];
    let upcomingNotes: readonly PlannedNote[] = [];
    let activePoseIdx = -1;
    if (poses.length > 0) {
      let lo = 0;
      let hi = poses.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (poses[mid].beat <= beat + BEAT_EPS) lo = mid + 1;
        else hi = mid;
      }
      activePoseIdx = lo - 1;
      if (activePoseIdx >= 0) {
        const pNotes = poses[activePoseIdx].notes;
        const filtered: PlannedNote[] = [];
        for (let i = 0; i < pNotes.length; i++) {
          if (pNotes[i].release > beat + BEAT_EPS) filtered.push(pNotes[i]);
        }
        activeNotes = filtered;
        if (activePoseIdx + 1 < poses.length) {
          upcomingNotes = poses[activePoseIdx + 1].notes;
        }
      } else {
        upcomingNotes = poses[0].notes;
      }
    }

    const hasActive = activeNotes.length > 0;
    const isEndTail =
      poses.length === 0 ||
      (beat >= plan.totalBeats - BEAT_EPS && !hasActive) ||
      segRegime === 'END_TAIL';

    // Reattack finger-tip lift (smooth sin^2(pi * tau) without bouncing the wrist)
    let reattackLiftY = 0;
    const reattackWin = handExtra ? findReattackAtBeat(handExtra.reattacks, beat) : undefined;
    if (reattackWin) {
      const span = Math.max(1e-5, reattackWin.endBeat - reattackWin.startBeat);
      const tau = clampNumber((beat - reattackWin.startBeat) / span, 0, 1);
      const hReattack = showDynamics ? lerpNumber(0.08, 0.22, reattackWin.expressGain) : 0.15;
      const sinPi = Math.sin(Math.PI * tau);
      reattackLiftY = hReattack * sinPi * sinPi;
    }

    // Expressive dynamics modulation (zeroed/neutralized when showDynamics=false)
    let weightImpulse = hasActive ? 0.45 : 0;
    if (showDynamics && !isEndTail) {
      const curOnset = handExtra ? findCurrentOnset(handExtra.onsets, beat) : undefined;
      const nextPrep = handExtra ? findNextPrepWindow(handExtra.preps, beat) : undefined;

      // 1. Pre-attack wrist lift anticipation on non-reattack attacks
      if (isPlaying && !hasActive && nextPrep && !nextPrep.isReattack) {
        const secToAttack = Math.max(0, (nextPrep.attackBeat - beat) * secPerBeat);
        const prepSpanSec = Math.min(0.28, nextPrep.gapSec);
        if (secToAttack > 0 && secToAttack <= prepSpanSec && nextPrep.gapSec >= 0.22) {
          const gapRamp = smoothstepNumber(nextPrep.gapSec, 0.22, 0.30);
          const env = Math.sin(Math.PI * Math.pow(secToAttack / prepSpanSec, 0.42));
          const preAmpY =
            nextPrep.expressGain > 0.65
              ? 0.08 + 0.14 * nextPrep.expressGain
              : 0.02 + 0.03 * nextPrep.expressGain;
          y += preAmpY * env * gapRamp;
          pitch -= lerpNumber(0.0, 0.034, nextPrep.expressGain) * env * gapRamp;
        }
      }

      // 2. Strike arch & weight drop impulse (analytic in beat, 100% 60Hz/165Hz invariant)
      if (hasActive && curOnset) {
        const gain = curOnset.expressGain;
        const tailArchFade =
          handExtra && handExtra.finalEndBeat > 0
            ? smoothstepNumber(((handExtra.finalEndBeat - beat) * secPerBeat) / 0.08, 0, 1)
            : 1;
        const archBiasY = lerpNumber(-0.014, 0.036, gain) * tailArchFade;
        y += archBiasY;

        if (!curOnset.hasActiveBlack) {
          const rawArchZ = lerpNumber(0.04, -0.045, gain) * tailArchFade;
          const safeArchZ = curOnset.hasThumbWhite || curOnset.hasInnerSemitonePair ? Math.max(0, rawArchZ) : rawArchZ;
          z = clampNumber(z + safeArchZ, KEY_BACK_Z + 0.9, KEY_FRONT_Z + 1.38);
        }

        if (isPlaying) {
          const ageSec = Math.max(0, (beat - curOnset.beat) * secPerBeat);
          const onsetTau = lerpNumber(0.024, 0.015, gain);
          const u = ageSec / onsetTau;
          const env = u >= 0 && u <= 10 ? u * Math.exp(1 - u) : 0;
          const onsetDipY = lerpNumber(0.004, 0.052, gain) * env;
          const onsetDipPitch = lerpNumber(0.005, 0.048, gain) * env;
          y -= onsetDipY;
          pitch += onsetDipPitch;
          weightImpulse = clampNumber(lerpNumber(0.12, 0.85, gain) * (0.28 + 0.72 * env), 0.12, 1.0);
        } else {
          weightImpulse = lerpNumber(0.12, 0.85, gain);
        }
      } else {
        const safeGain = Number.isFinite(expressGain) ? expressGain : 0;
        weightImpulse = lerpNumber(0.0, 0.25, safeGain);
      }
    }
    if (!Number.isFinite(weightImpulse)) weightImpulse = hasActive ? 0.45 : 0;

    y = Math.max(WHITE_KEY_TOP_Y + PALM_MIN_Y_OFFSET, y);

    let settled = !isPlaying;
    if (!isPlaying && prevState) {
      const rate = 1 - Math.exp(-Math.max(0, dt) / PAUSE_TAU_SEC);
      const nextX = lerpNumber(prevState.x, x, rate);
      const nextY = lerpNumber(prevState.y, y, rate);
      const nextZ = lerpNumber(prevState.z, z, rate);
      const nextSpread = lerpNumber(prevState.spreadX, spreadX, rate);
      const nextYaw = lerpNumber(prevState.yaw, yaw, rate);
      const nextPitch = lerpNumber(prevState.pitch, pitch, rate);
      const nextRoll = lerpNumber(prevState.roll, roll, rate);
      const nextWeight = lerpNumber(prevState.weightImpulse, weightImpulse, rate);

      const dx = Math.abs(x - nextX);
      const dy = Math.abs(y - nextY);
      const dz = Math.abs(z - nextZ);
      const dSpread = Math.abs(spreadX - nextSpread);
      const dYaw = Math.abs(yaw - nextYaw);
      const dPitch = Math.abs(pitch - nextPitch);
      const dRoll = Math.abs(roll - nextRoll);

      const isClose =
        dx < PAUSE_SNAP_EPS &&
        dy < PAUSE_SNAP_EPS &&
        dz < PAUSE_SNAP_EPS &&
        dSpread < PAUSE_SNAP_EPS &&
        dYaw < PAUSE_SNAP_EPS &&
        dPitch < PAUSE_SNAP_EPS &&
        dRoll < PAUSE_SNAP_EPS;

      if (isClose) {
        settled = true;
      } else {
        x = nextX;
        y = nextY;
        z = nextZ;
        spreadX = nextSpread;
        yaw = nextYaw;
        pitch = nextPitch;
        roll = nextRoll;
        weightImpulse = nextWeight;
        settled = false;
      }
    }

    const regime: TrajectoryRegime = isEndTail
      ? 'END_TAIL'
      : reattackWin
        ? 'SAME_KEY_REATTACK'
        : hasActive
          ? segRegime
          : 'IDLE_PARK';

    return {
      hand,
      beat,
      regime,
      x,
      y,
      z,
      spreadX,
      yaw,
      pitch,
      roll,
      expressGain,
      reattackLiftY,
      weightImpulse,
      settled,
      activeNotes,
      upcomingNotes,
    };
  }
}
