import type { NoteEvent, PedalEvent, TimeSignature } from '../types/piano';
import { getBeatsPerMeasure } from './musicTheory';

const EPS = 1e-6;
const LIFT = 0.04; // quarter-note beats on either side of a change

/** A shared endpoint denotes a pedal change. Only overlapping holds form a union. */
export function separatePedalChanges(events: readonly PedalEvent[]): PedalEvent[] {
  const holds: PedalEvent[] = [];
  for (const { startBeat, endBeat } of [...events].sort((a, b) => a.startBeat - b.startBeat)) {
    if (!(endBeat > startBeat + EPS)) continue;
    const prev = holds[holds.length - 1];
    if (prev && startBeat < prev.endBeat - EPS) {
      prev.endBeat = Math.max(prev.endBeat, endBeat);
    } else {
      holds.push({ startBeat, endBeat });
    }
  }
  // Leave room for key-ups exactly on the boundary. Equal-time automation coalesces.
  for (let i = 1; i < holds.length; i++) {
    const prev = holds[i - 1], next = holds[i];
    if (next.startBeat - prev.endBeat > EPS) continue;
    prev.endBeat -= Math.min(LIFT, (prev.endBeat - prev.startBeat) / 4);
    next.startBeat += Math.min(LIFT, (next.endBeat - next.startBeat) / 4);
  }
  return holds;
}

/** Resolve library performance markings once, before playback or native export. */
export function resolveScorePedals(
  notes: readonly NoteEvent[], events: readonly PedalEvent[], meter: TimeSignature, bpm: number,
): PedalEvent[] {
  const holds = separatePedalChanges(events);
  if (!holds.length) return holds;
  const bar = getBeatsPerMeasure(meter);
  // Identify repeating accompaniment patterns on the original markings, before
  // the small lifts above can make adjacent, hand-played events look regular.
  const isTemplate = (p: PedalEvent) => {
    const length = p.endBeat - p.startBeat;
    const offset = (p.startBeat - events[0].startBeat) * 8;
    if (Math.abs(offset - Math.round(offset)) > EPS) return false;
    const unit = length < bar / 4 ? bar / 4 : length < bar / 2 ? bar / 2 : bar;
    const gap = unit - length;
    return gap >= 0.04 - EPS && gap <= 0.15 + EPS;
  };
  const regular = events.length >= 4 && events.filter(isTemplate).length >= 0.9 * events.length;

  const ordered = [...notes].sort((a, b) => a.startBeat - b.startBeat);
  const releases = ordered.filter(n => n.midi <= 53)
    .map(n => ({ midi: n.midi, beat: n.startBeat + n.durationBeats }))
    .sort((a, b) => a.beat - b.beat);
  const result: PedalEvent[] = [];
  let onset = 0, off = 0;
  for (const hold of holds) {
    const { startBeat, endBeat } = hold;
    while (onset < ordered.length && ordered[onset].startBeat < startBeat) onset++;
    const first = onset;
    while (onset < ordered.length && ordered[onset].startBeat < endBeat) onset++;
    const template = regular && isTemplate(hold);
    const dense = onset - first >= 48;
    if (!template && !dense) {
      result.push(hold);
      continue;
    }
    const bass = new Set<number>();
    const pitches = new Set<number>();
    const classes = new Set<number>();
    let down = startBeat;
    for (let i = first; i < onset;) {
      const beat = ordered[i].startBeat;
      while (off < releases.length && releases[off].beat <= beat + EPS) {
        const r = releases[off++];
        if (r.beat >= down) bass.add(r.midi);
      }
      // Assess an entire chord together. Re-strikes clear the old strings, and
      // adjacent notes played together are not a reason to lift the pedal.
      let next = i;
      while (next < onset && ordered[next].startBeat <= beat + EPS) bass.delete(ordered[next++].midi);
      let clash = false;
      for (let j = i; j < next && !clash; j++) {
        const midi = ordered[j].midi;
        clash = midi <= 53 && (bass.has(midi - 2) || bass.has(midi - 1)
          || bass.has(midi + 1) || bass.has(midi + 2));
      }
      // Some imports have one continuous pedal across multiple changes of harmony.
      // A repeated chord, even a very long one, does not need an artificial lift.
      const crowded = dense && classes.size >= 6 && pitches.size >= 12 && beat - down >= 1;
      if (beat >= down && (crowded || (clash && (endBeat - beat) * 60 / bpm >= 0.2))) {
        if (beat - down >= 0.35) result.push({ startBeat: down, endBeat: beat - LIFT });
        down = beat + LIFT;
        bass.clear();
        pitches.clear();
        classes.clear();
      }
      for (; i < next; i++) {
        pitches.add(ordered[i].midi);
        classes.add(ordered[i].midi % 12);
      }
    }
    if (down === startBeat || endBeat - down >= 0.35) result.push({ startBeat: down, endBeat });
  }
  return result;
}
