import { Box3, BufferGeometry, Group, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import { applyAnchor, applyAnchorTransformToMatrix, evaluateDeskPlacement } from './deskPhysics';
import type { XRAnchorTransform, XRDeskSurface, XRPartItem, XRPartTransform } from './types';

function finiteVector(v: Vector3) {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

export function invertible(matrix: Matrix4) {
  const det = matrix.determinant();
  return Number.isFinite(det) && Math.abs(det) > 1e-12;
}

// Check before normalizing. Three maps a zero quaternion to identity, hiding a bad pose.
export function normalizePartPose({ position, quaternion }: { position: Vector3; quaternion: Quaternion }) {
  const lengthSq = quaternion.lengthSq();
  if (!finiteVector(position) || !Number.isFinite(lengthSq) || lengthSq <= 1e-12 ||
      !Number.isFinite(quaternion.x) || !Number.isFinite(quaternion.y) ||
      !Number.isFinite(quaternion.z) || !Number.isFinite(quaternion.w)) {
    position.setScalar(0);
    quaternion.identity();
    return false;
  }
  if (Math.abs(lengthSq - 1) > 1e-12) quaternion.normalize();
  return true;
}

export function normalizedTransform(value: XRPartTransform): XRPartTransform | null {
  const p = value?.position, q = value?.quaternion;
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite) ||
      !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return null;
  const length = Math.hypot(...q);
  if (!Number.isFinite(length) || length <= 1e-6) return null;
  if (Math.abs(length - 1) <= 1e-12) return value;
  return { position: p, quaternion: [q[0] / length, q[1] / length, q[2] / length, q[3] / length] };
}

export function validPartTransforms(poses: Record<string, XRPartTransform>) {
  const result: Record<string, XRPartTransform> = Object.create(null);
  for (const id of Object.keys(poses)) {
    const pose = normalizedTransform(poses[id]);
    if (pose) result[id] = pose;
  }
  return result;
}

const GRAVITY = 8.6;
const HOME_QUAT = new Quaternion();
const SNAP_ANGLE = MathUtils.degToRad(48);
const STUDIO: XRDeskSurface = {
  enabled: true, center: [0, 0, 0], yawDeg: 0, widthMeters: 3.6, depthMeters: 3.6, showShadow: false,
};
const rawBounds = new WeakMap<BufferGeometry, Box3>();

export function getPartPivotBounds(geometry: BufferGeometry, centroidMeters: [number, number, number], unitScale: number) {
  let raw = rawBounds.get(geometry);
  if (!raw || raw !== geometry.boundingBox) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    raw = geometry.boundingBox!;
    rawBounds.set(geometry, raw);
  }
  const box = raw.clone();
  if (box.isEmpty()) return box.set(new Vector3(), new Vector3());
  box.min.multiplyScalar(unitScale);
  box.max.multiplyScalar(unitScale);
  return box.translate(new Vector3(...centroidMeters).negate());
}

export function getEffectiveDeskSurface(desk: XRDeskSurface, isImmersive: boolean): XRDeskSurface | null {
  return desk.enabled ? desk : isImmersive ? null : STUDIO;
}

export function evaluatePartSnap(localPos: Vector3, localQuat: Quaternion, anchorScale: number,
  out = { near: false, snap: false, worldDist: 0, angleRad: 0 }, radius = 0.045) {
  out.worldDist = localPos.length() * anchorScale;
  out.angleRad = localQuat.angleTo(HOME_QUAT);
  out.near = out.worldDist < radius * (95 / 45);
  out.snap = (out.worldDist < radius && out.angleRad < SNAP_ANGLE) || out.worldDist < radius * (28 / 45);
  return out;
}

type Pad = XRInputSource['gamepad'] | undefined;
const ignoreHapticError = () => {};
export function pulseHaptic(gamepad: Pad, strength: number, ms: number) {
  try {
    void gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms)?.catch(ignoreHapticError);
  } catch { /* Some runtimes expose an actuator but reject pulses. */ }
}

export function pulseSnapLock(gamepad: Pad) {
  pulseHaptic(gamepad, 0.72, 46);
  if (gamepad && typeof window !== 'undefined') window.setTimeout(() => pulseHaptic(gamepad, 0.38, 26), 78);
}

export interface PhysicsRipple {
  id: number;
  kind: 'impact' | 'snap';
  position: [number, number, number];
  color: string;
  maxRadius: number;
  age: number;
  duration: number;
}

type ModelGroup = (id: string) => Group | null | undefined;
type PartCommit = (id: string, transform: XRPartTransform) => void;
type LivePose = { position: Vector3; quaternion: Quaternion; snapFlash?: number };
type ModelDrop = {
  id: string; anchor: XRAnchorTransform; localBounds: Box3; surface: XRDeskSurface;
  velocityMetersPerSec?: Vector3; gamepad?: Pad;
  onCommit: (id: string, patch: Pick<XRAnchorTransform, 'xMm' | 'yMm' | 'zMm'>) => void;
};
type PartAction = { partId: string; pivot: Group; gamepad?: Pad; onCommit: PartCommit };
type PartDrop = PartAction & {
  localBounds: Box3; anchorScale: number; velocityWorld?: Vector3; angularVelocity?: Vector3; surface: XRDeskSurface;
};
type Scatter = {
  parts: XRPartItem[]; unitScale: number; anchorGroup: Group; anchorScale: number;
  surface: XRDeskSurface; partPivots: Map<string, Group>; onCommit: PartCommit; currentStep?: number; gamepad?: Pad;
};
type Falling = {
  vel: Vector3; bounces: number; grounded: boolean; wobbleAmp: number; wobbleTime: number;
  desk: DeskFrame; radius: number; insetX: number; insetZ: number;
};
type ModelDropBody = ModelDrop & Falling & { snapYMm: number; centerOffset: Vector3 };
type PartDropBody = PartDrop & Falling & {
  pos: Vector3; quat: Quaternion; angVel: Vector3; pose: LivePose;
};
type PartSnapBody = PartAction & { startPos: Vector3; startQuat: Quaternion; age: number; pose: LivePose };

// Desk-local X/Z projection. Y is always world height, even on a rotated desk.
class DeskFrame {
  readonly c: number;
  readonly s: number;
  readonly halfW: number;
  readonly halfD: number;
  constructor(readonly surface: XRDeskSurface) {
    const yaw = MathUtils.degToRad(surface.yawDeg);
    this.c = Math.cos(yaw);
    this.s = Math.sin(yaw);
    this.halfW = surface.widthMeters / 2;
    this.halfD = surface.depthMeters / 2;
  }

  toWorld(p: Vector3, x: number, z: number) {
    p.x = this.surface.center[0] + x * this.c + z * this.s;
    p.z = this.surface.center[2] - x * this.s + z * this.c;
    return p;
  }

  clamp(p: Vector3, insetX: number, insetZ: number) {
    const dx = p.x - this.surface.center[0], dz = p.z - this.surface.center[2];
    const x = dx * this.c - dz * this.s, z = dx * this.s + dz * this.c;
    const w = Math.max(0, this.halfW - insetX), d = Math.max(0, this.halfD - insetZ);
    this.toWorld(p, MathUtils.clamp(x, -w, w), MathUtils.clamp(z, -d, d));
    return Math.max(Math.abs(x) - this.halfW, Math.abs(z) - this.halfD);
  }
}

function falling(surface: XRDeskSurface, velocity: Vector3 | undefined, limit: number, radius: number): Falling {
  return { desk: new DeskFrame(surface), vel: new Vector3().copy(velocity ?? ZERO).clampLength(0, limit),
    insetX: 0, insetZ: 0, grounded: false, bounces: 0, wobbleAmp: 0, wobbleTime: 0, radius };
}
const ZERO = new Vector3();
const WOBBLE_AXIS = new Vector3(1, 0, 0.42).normalize();

export class SpatialPhysicsEngine {
  readonly modelBodies = new Map<string, ModelDropBody>();
  readonly partBodies = new Map<string, PartDropBody>();
  readonly partSnaps = new Map<string, PartSnapBody>();
  readonly livePartPoses = new Map<string, LivePose>();
  readonly ripples: PhysicsRipple[] = [];
  private readonly freeRings = Array.from({ length: 16 }, (): PhysicsRipple => ({
    id: 0, kind: 'impact', position: [0, 0, 0], color: '', maxRadius: 0, age: 0, duration: 0,
  }));
  private nextRing = 0;
  private readonly center = new Vector3();
  private readonly corner = new Vector3();
  private readonly axis = new Vector3();
  private readonly scale = new Vector3();
  private readonly spin = new Quaternion();
  private readonly world = new Matrix4();
  private readonly inverse = new Matrix4();
  private dt = 0;
  private getGroup: ModelGroup = () => null;

  private emit(kind: PhysicsRipple['kind'], pos: Vector3, y: number, radius: number, color: string) {
    const ring = this.freeRings.pop() ?? this.ripples.shift()!;
    ring.id = ++this.nextRing;
    ring.kind = kind;
    ring.position[0] = pos.x;
    ring.position[1] = y;
    ring.position[2] = pos.z;
    ring.color = color;
    ring.maxRadius = radius;
    ring.age = 0;
    ring.duration = kind === 'impact' ? 0.42 : 0.36;
    this.ripples.push(ring);
  }

  cancelModel(id: string) {
    const body = this.modelBodies.get(id);
    this.modelBodies.delete(id);
    return body?.anchor;
  }

  hasPart(id: string) { return this.livePartPoses.has(id); }

  cancelPart(id: string) {
    this.partBodies.delete(id);
    this.partSnaps.delete(id);
    this.livePartPoses.delete(id);
  }

  clearAll() {
    this.modelBodies.clear();
    this.partBodies.clear();
    this.partSnaps.clear();
    this.livePartPoses.clear();
    while (this.ripples.length) this.freeRings.push(this.ripples.pop()!);
  }

  dropModel(args: ModelDrop) {
    const { localBounds, anchor, surface, velocityMetersPerSec } = args;
    const report = evaluateDeskPlacement(localBounds, anchor, surface);
    if (!report.centerInside || (Math.abs(report.gapMm) <= 2 && (velocityMetersPerSec?.y ?? 0) >= -0.15)) return false;
    // Only translation changes during flight. The placement report's exact seating
    // height and the rotated center offset therefore stay invariant for every step.
    const matrix = applyAnchorTransformToMatrix(anchor).setPosition(0, 0, 0);
    const centerOffset = localBounds.getCenter(new Vector3()).applyMatrix4(matrix);
    matrix.premultiply(this.inverse.makeRotationY(-MathUtils.degToRad(surface.yawDeg)));
    const size = localBounds.clone().applyMatrix4(matrix).getSize(this.corner);
    const radius = MathUtils.clamp(Math.hypot(size.x, size.z) * 0.575, 0.06, 0.24);
    const body: ModelDropBody = { ...args, ...falling(surface, velocityMetersPerSec, 1.8, radius),
      anchor: { ...anchor }, centerOffset, snapYMm: report.snapYMm };
    // Preserve the release position for a model already overhanging an edge,
    // but keep its footprint from sliding any further out.
    const dx = anchor.xMm * 0.001 + centerOffset.x - surface.center[0];
    const dz = anchor.zMm * 0.001 + centerOffset.z - surface.center[2];
    const { c, s, halfW, halfD } = body.desk;
    body.insetX = Math.min(size.x / 2, Math.max(0, halfW - Math.abs(c * dx - s * dz)));
    body.insetZ = Math.min(size.z / 2, Math.max(0, halfD - Math.abs(s * dx + c * dz)));
    if (report.gapMm < -2) {
      body.anchor.yMm = report.snapYMm;
      body.vel.y = Math.min(0.6, Math.abs(report.gapMm) * 0.012);
    }
    this.modelBodies.set(args.id, body);
    return true;
  }

  private startPose(id: string, pivot: Group) {
    this.cancelPart(id);
    const pose = { position: pivot.position.clone(), quaternion: pivot.quaternion.clone(), snapFlash: 0 };
    this.livePartPoses.set(id, pose);
    return pose;
  }

  dropPart(args: PartDrop) {
    return this.launchPart(args);
  }

  private launchPart(args: PartDrop, slot?: Vector3) {
    const { partId, pivot, localBounds, anchorScale, surface, velocityWorld, angularVelocity } = args;
    if (!normalizePartPose(pivot) || !surface.enabled || !pivot.parent ||
        !Number.isFinite(anchorScale) || anchorScale <= 0 || !finiteVector(localBounds.min) || !finiteVector(localBounds.max)
        || (slot && !finiteVector(slot)) || (velocityWorld && !finiteVector(velocityWorld))
        || (angularVelocity && !finiteVector(angularVelocity))) return false;
    pivot.updateWorldMatrix(true, false);
    if (!invertible(pivot.matrixWorld)) return false;
    const pos = new Vector3(), quat = new Quaternion();
    pivot.matrixWorld.decompose(pos, quat, this.scale);
    if (!normalizePartPose({ position: pos, quaternion: quat })) return false;
    const size = localBounds.getSize(this.corner);
    const radius = MathUtils.clamp(size.length() * anchorScale * 0.45, 0.045, 0.095);
    const fall = falling(surface, velocityWorld, 2, radius);
    if (!slot) {
      const outside = fall.desk.clamp(this.center.copy(pos), 0.02, 0.02);
      if (outside > 0.06) return false;
      // In the outer 20 mm of tolerance, defer correction until desk contact.
      if (outside <= 0.04) pos.copy(this.center);
    }
    const angVel = angularVelocity?.clone() ?? new Vector3(fall.vel.z, 0, -fall.vel.x).multiplyScalar(1.4);
    angVel.clampLength(0, 3.2);
    const body: PartDropBody = { ...args, ...fall, pos, quat, angVel, pose: this.startPose(partId, pivot) };
    const gap = this.lowest(body) - surface.center[1];
    if (gap < 0) pos.y -= gap;
    if (gap <= 0.0001 && body.vel.y <= 0 && body.vel.y >= -0.14) {
      body.grounded = true;
      body.vel.y = 0;
    }
    if (slot) {
      // Aim at a distinct desk cell, accounting for the first rebound and frictional run-out.
      const vy = body.vel.y;
      const speed = Math.sqrt(vy * vy + 2 * GRAVITY * Math.max(0, gap));
      const travelTime = (vy + speed) / GRAVITY + 0.6 * speed / GRAVITY + 0.065;
      body.vel.subVectors(slot, pos).setY(0).divideScalar(travelTime)
        .clampLength(0, Math.sqrt(4 - vy * vy)).setY(vy);
    }
    if (!finiteVector(pos) || !finiteVector(body.vel) || !finiteVector(angVel) || !Number.isFinite(gap)) {
      this.cancelPart(partId);
      return false;
    }
    this.partBodies.set(partId, body);
    return true;
  }

  snapPartHome(args: PartAction & { startPos: Vector3; startQuat: Quaternion }) {
    const { partId, pivot, startPos, startQuat, gamepad } = args;
    const pose = this.startPose(partId, pivot);
    pose.position.copy(startPos);
    pose.quaternion.copy(startQuat);
    normalizePartPose(pose);
    pivot.position.copy(pose.position);
    pivot.quaternion.copy(pose.quaternion);
    pose.snapFlash = 1;
    this.partSnaps.set(partId, { ...args, pose, startPos: pose.position.clone(), startQuat: pose.quaternion.clone(), age: 0 });
    pulseSnapLock(gamepad);
    if (pivot.parent) {
      const home = pivot.parent.getWorldPosition(this.center);
      if (finiteVector(home)) this.emit('snap', home, home.y, 0.085, '#34D399');
    }
  }

  scatterPartsToDesk({ parts, anchorGroup, anchorScale, unitScale, surface, partPivots, onCommit, currentStep, gamepad }: Scatter) {
    anchorGroup.updateWorldMatrix(true, true);
    let candidates = parts.filter(p => p.group !== 'RIVET' && partPivots.has(p.id));
    if (candidates.length > 16) {
      const active = candidates.filter(p => currentStep && p.stepIndex === currentStep);
      const pool = active.length >= 16 ? active : candidates.filter(p => !currentStep || p.stepIndex !== currentStep);
      candidates = active.length >= 16 ? [] : active;
      const slots = 16 - candidates.length;
      for (let i = 0; i < slots; i++) candidates.push(pool[Math.floor((i + 0.5) * pool.length / slots)]);
    }
    const count = Math.min(16, candidates.length);
    if (!count || !surface.enabled) return 0;
    const desk = new DeskFrame(surface);
    const columns = MathUtils.clamp(Math.round(Math.sqrt(count * desk.halfW / desk.halfD)), 1, count);
    const rows = Math.ceil(count / columns);
    const slot = new Vector3();
    let launched = 0;
    for (let i = 0; i < count; i++) {
      const part = candidates[i], row = Math.floor(i / columns);
      const rowSize = Math.min(columns, count - row * columns);
      const x = ((i % columns + 0.5) / rowSize * 2 - 1) * desk.halfW;
      const z = ((row + 0.5) / rows * 2 - 1) * desk.halfD;
      desk.toWorld(slot, x, z);
      const angle = i * 2.39996;
      if (this.launchPart({ partId: part.id, gamepad, pivot: partPivots.get(part.id)!, anchorScale, surface, onCommit,
        localBounds: getPartPivotBounds(part.geometry, part.centroidMeters, unitScale),
        velocityWorld: new Vector3(0, 0.65 + 0.2 * Math.sin(angle), 0),
        angularVelocity: new Vector3(Math.cos(angle), 0.45, Math.sin(angle)).multiplyScalar(1.6) }, slot)) launched++;
    }
    return launched;
  }

  private lowest(body: PartDropBody) {
    const { min, max } = body.localBounds;
    this.world.compose(body.pos, body.quat, this.scale.setScalar(body.anchorScale));
    let lowest = Infinity;
    const { c, s, halfW, halfD } = body.desk;
    let extentX = 0.025, extentZ = 0.025;
    for (let i = 0; i < 8; i++) {
      this.corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
      lowest = Math.min(lowest, this.corner.applyMatrix4(this.world).y);
      const x = this.corner.x - body.pos.x, z = this.corner.z - body.pos.z;
      extentX = Math.max(extentX, Math.abs(c * x - s * z));
      extentZ = Math.max(extentZ, Math.abs(s * x + c * z));
    }
    // Oversized parts cannot fit fully. Keep their pivots pickable on the table.
    body.insetX = extentX <= halfW ? extentX : 0.025;
    body.insetZ = extentZ <= halfD ? extentZ : 0.025;
    return lowest;
  }

  private contact(body: ModelDropBody | PartDropBody, center: Vector3) {
    const model = 'anchor' in body;
    const { vel, bounces, gamepad, surface } = body;
    const speed = Math.max(0, -vel.y);
    // Resting contact is not a new bounce. In particular, gravity must not keep
    // retriggering haptics on long frames while a body slides to a stop.
    if (!body.grounded && speed > 0.14) {
      this.emit('impact', center, surface.center[1] + 0.002, body.radius,
        model ? body.id === 'active' ? '#22D3EE' : '#34D399' : '#F59E0B');
      if (model) pulseHaptic(gamepad, MathUtils.clamp(0.24 + speed * 0.34, 0.24, 0.78), bounces ? 22 : 46);
      else pulseHaptic(gamepad, MathUtils.clamp(0.18 + speed * 0.28, 0.2, 0.62), bounces ? 18 : 34);
      body.wobbleAmp = MathUtils.clamp(speed * 0.045, 0.012, 0.065);
      body.wobbleTime = 0;
      body.bounces++;
    }
    const rebound = speed * (model ? bounces ? 0.16 : 0.27 : bounces ? 0.18 : 0.30);
    body.grounded = rebound < (model ? 0.18 : 0.16);
    vel.y = body.grounded ? 0 : rebound;
    const friction = Math.exp(-(model ? 13 : 12) * this.dt);
    vel.x *= friction;
    vel.z *= friction;
    if (!model) body.angVel.multiplyScalar(0.52);
    return body.bounces >= 3 || (body.grounded && Math.hypot(vel.x, vel.z) < 0.025
      && (!model || body.wobbleAmp < 0.002));
  }

  private advance(body: Falling) {
    if (!body.grounded) body.vel.y -= GRAVITY * this.dt;
    body.wobbleAmp *= Math.exp(-12 * this.dt);
    body.wobbleTime += this.dt;
  }

  private stepModel = (body: ModelDropBody) => {
    const { anchor, id, vel, centerOffset, snapYMm } = body;
    const group = this.getGroup(id);
    if (!group) { this.cancelModel(id); return; }
    this.advance(body);
    const p = this.center.set(anchor.xMm, anchor.yMm, anchor.zMm).multiplyScalar(0.001)
      .addScaledVector(vel, this.dt).add(centerOffset);
    body.desk.clamp(p, body.insetX, body.insetZ);
    anchor.xMm = (p.x - centerOffset.x) * 1000;
    anchor.zMm = (p.z - centerOffset.z) * 1000;
    anchor.yMm += vel.y * this.dt * 1000;
    if (anchor.yMm <= snapYMm) {
      anchor.yMm = snapYMm;
      if (this.contact(body, p)) {
        applyAnchor(group, anchor);
        this.modelBodies.delete(id);
        body.onCommit(id, { xMm: anchor.xMm, yMm: snapYMm, zMm: anchor.zMm });
        return;
      }
    }
    applyAnchor(group, anchor);
    if (body.wobbleAmp) group.rotateOnAxis(WOBBLE_AXIS, body.wobbleAmp * Math.sin(28 * body.wobbleTime));
  };

  private finishPart(body: PartDropBody | PartSnapBody) {
    const { pivot, partId } = body;
    normalizePartPose(pivot);
    this.cancelPart(partId);
    body.onCommit(partId, { position: pivot.position.toArray(), quaternion: pivot.quaternion.toArray() });
  }

  private finishAtHome(body: PartSnapBody | PartDropBody) {
    body.pivot.position.setScalar(0);
    body.pivot.quaternion.identity();
    this.finishPart(body);
  }

  private stepPart = (body: PartDropBody) => {
    const { pos, vel, quat, angVel, pivot, pose, surface, partId } = body;
    const parent = pivot.parent;
    if (!parent) { this.cancelPart(partId); return; }
    parent.updateWorldMatrix(true, false);
    if (!invertible(parent.matrixWorld) || !finiteVector(vel) || !finiteVector(angVel) ||
        !normalizePartPose({ position: pos, quaternion: quat })) return this.finishAtHome(body);
    this.advance(body);
    pos.addScaledVector(vel, this.dt);
    const speed = angVel.length();
    if (speed > 0.001) quat.premultiply(this.spin.setFromAxisAngle(this.axis.copy(angVel).divideScalar(speed), speed * this.dt)).normalize();
    const gap = this.lowest(body) - surface.center[1];
    if (!Number.isFinite(gap)) return this.finishAtHome(body);
    let done = false;
    if (gap <= 0 || body.grounded) {
      pos.y -= gap;
      body.desk.clamp(pos, body.insetX, body.insetZ);
      done = this.contact(body, pos);
    }
    this.inverse.copy(parent.matrixWorld).invert();
    this.world.compose(pos, quat, this.scale.setScalar(body.anchorScale)).premultiply(this.inverse)
      .decompose(pose.position, pose.quaternion, this.scale);
    if (!done && body.wobbleAmp) {
      this.spin.setFromAxisAngle(WOBBLE_AXIS, body.wobbleAmp * Math.sin(28 * body.wobbleTime));
      pose.quaternion.multiply(this.spin);
    }
    if (!normalizePartPose(pose)) return this.finishAtHome(body);
    pivot.position.copy(pose.position);
    pivot.quaternion.copy(pose.quaternion);
    if (done) this.finishPart(body);
  };

  private stepSnap = (body: PartSnapBody) => {
    const { pivot, pose, startPos, startQuat } = body;
    body.age += this.dt;
    const remaining = Math.max(0, 1 - body.age / 0.14);
    pose.snapFlash = remaining;
    const weight = remaining ** 3;
    pose.position.copy(startPos).multiplyScalar(weight);
    pose.quaternion.slerpQuaternions(startQuat, HOME_QUAT, 1 - weight);
    if (!remaining || !normalizePartPose(pose)) return this.finishAtHome(body);
    pivot.position.copy(pose.position);
    pivot.quaternion.copy(pose.quaternion);
  };

  step(dt: number, getModelGroup: ModelGroup) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    this.getGroup = getModelGroup;
    let kept = 0;
    for (let i = 0; i < this.ripples.length; i++) {
      const ring = this.ripples[i];
      ring.age += dt;
      if (ring.age < ring.duration) this.ripples[kept++] = ring;
      else this.freeRings.push(ring);
    }
    this.ripples.length = kept;
    const steps = dt > 0.02 ? 2 : 1;
    this.dt = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.modelBodies.forEach(this.stepModel);
      this.partBodies.forEach(this.stepPart);
      this.partSnaps.forEach(this.stepSnap);
    }
  }
}
