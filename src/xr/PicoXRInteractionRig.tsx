import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Euler, Group, MathUtils, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Raycaster, Vector3, WebGLRenderer } from 'three';
import type { XRLiveControllerPose, XRLiveTelemetry } from './liveBridgeTypes';
import { invertible, normalizePartPose, pulseHaptic as pulse } from './physicsEngine';
import { wrapDegrees } from './workbench';
import {
  ModelMotion, modelAnchor, modelGroup, partPivot, partPose, PointDrag, releasePart, updatePartSnap, VelocityTracker, type SpatialInputProps, type Target,
} from './spatialInput';

export type LiveSample = Omit<XRLiveTelemetry, 'room' | 'clientId' | 'timestamp'>;
export type TelemetryCollectorRef = React.MutableRefObject<((sample: LiveSample) => void) | null>;

type RigProps = SpatialInputProps & {
  xrSession: XRSession;
  telemetryCollectorRef?: TelemetryCollectorRef;
  panelTab?: string;
  lastAction?: string;
};
// A short virtual pointer lets both corners be sampled in world space without optional hit-test support.
const DESK_POINTER_LENGTH = 0.06;
type Grab =
  | { kind: 'panel'; relative: Matrix4 }
  | { kind: 'point'; id: string; drag: PointDrag }
  | { kind: 'part'; id: string; interrupted: boolean; pivot: Group; relative: Matrix4; pose: ReturnType<typeof partPose> }
  | { kind: 'anchor'; motion: ControllerMotion };

function axis(value = 0) {
  return Math.abs(value) > 0.16 ? value : 0;
}

class Hand {
  ray = new Raycaster();
  matrix = new Matrix4();
  private world = new Matrix4();
  private inverse = new Matrix4();
  private scratch = new Vector3();
  private tracker = new VelocityTracker();
  private framingPress = false;
  private origin = new Vector3();
  private startDirection = new Vector3();
  private started = 0;
  private distance = 0;
  private depth = 0;
  private lastHover = '';
  private rayLength = 0.75;
  private orientation = new Quaternion();
  private pressed = 0;
  private trigger = false;
  private grip = false;
  private nativeTrigger = false;
  private moved = false;
  private blocked = true;
  grab: Grab | null = null;

  constructor(readonly source: XRInputSource) {}

  aim(gl: WebGLRenderer, frame: XRFrame, index: number) {
    const space = gl.xr.getReferenceSpace();
    if (!space) return false;
    const pose = frame.getPose(this.source.targetRaySpace, space);
    if (pose) this.matrix.fromArray(pose.transform.matrix);
    else {
      const controller = gl.xr.getController(index);
      if (!controller.visible) return false;
      controller.updateWorldMatrix(true, false);
      this.matrix.copy(controller.matrixWorld);
    }
    if (!invertible(this.matrix)) return false;
    this.ray.ray.origin.setFromMatrixPosition(this.matrix);
    this.ray.ray.direction.set(0, 0, -1).transformDirection(this.matrix);
    return true;
  }

  toTelemetryPose(hand: XRLiveControllerPose['hand']): XRLiveControllerPose {
    return {
      hand, connected: true,
      origin: this.ray.ray.origin.toArray(),
      direction: this.ray.ray.direction.toArray(),
      quaternion: this.orientation.setFromRotationMatrix(this.matrix).toArray(),
      rayLength: this.rayLength,
      triggerPressed: this.trigger, gripPressed: this.grip,
      hoveredLabel: this.lastHover || undefined,
      grabbedPartId: this.grab?.kind === 'part' ? this.grab.id : null,
    };
  }

  canPlace() {
    // Some runtimes dispatch select after selectend. Consumption must survive release.
    const allowed = !this.blocked && !this.moved && this.origin.distanceTo(this.ray.ray.origin) < 0.015
      && this.startDirection.dot(this.ray.ray.direction) > 0.998 && performance.now() - this.started < 180;
    this.blocked = true;
    return allowed;
  }

  private corner(props: RigProps) {
    return (props.input.deskHit ?? this.ray.ray.at(DESK_POINTER_LENGTH, this.scratch)).toArray();
  }

  private press(props: RigProps, motion: Navigation, hit: Target | null, trigger: boolean, other: Hand | undefined) {
    const { input, options } = props;
    const { gamepad } = this.source;
    this.blocked = true;
    if (this.grab || !input.anchor) return;
    this.started = performance.now();
    this.origin.copy(this.ray.ray.origin);
    this.startDirection.copy(this.ray.ray.direction);
    this.moved = !trigger;
    this.depth = 0;
    this.distance = hit?.hit.distance ?? 0.75;
    if (hit?.kind === 'bar' && input.panel && other?.grab?.kind !== 'panel') {
      this.grab = { kind: 'panel', relative: this.matrix.clone().invert().multiply(input.panel.matrixWorld) };
    } else if (hit?.kind === 'button' && trigger && !hit.hit.object.userData.disabled) {
      pulse(gamepad, 0.32, 28);
      props.onAction(hit.id, this.ray.ray.at(DESK_POINTER_LENGTH, this.scratch).y, gamepad);
    } else if (hit?.kind === 'bar' || hit?.kind === 'button' || hit?.kind === 'panel') {
      return;
    } else if (options.toolMode === 'frame-desk') {
      if (trigger && (!input.framingSource || input.framingSource === this.source)) {
        this.framingPress = !input.framingSource;
        props.onDeskPoint('press', this.corner(props), this.source, motion.yawDeg);
        pulse(gamepad, 0.32, 28);
      }
    } else if (hit?.kind === 'point' && options.showControlPoints && trigger) {
      if (input.livePoints.has(hit.id)) return;
      motion.select(props, 'active');
      const handle = props.controlHandles.find(h => h.id === hit.id);
      if (!handle) return;
      const drag = new PointDrag(handle, input.anchor.worldToLocal(hit.hit.point.clone()), props.surfaceScale);
      this.grab = { kind: 'point', id: hit.id, drag };
      input.livePoints.set(hit.id, drag.preview);
      props.onSelectHandle(hit.id);
    } else if (!trigger || options.toolMode === 'move-model') {
      const id = hit?.kind === 'model' ? hit.id : hit ? 'active' : undefined;
      if (id) motion.select(props, id);
      const model = motion.model(props, id);
      if (!model) return;
      this.blocked = !trigger || !!hit;
      this.grab = { kind: 'anchor', motion: model };
      model.grab(this, props);
      if (other?.grab?.kind === 'anchor' && other.grab.motion === model) {
        this.blocked = other.blocked = true;
      }
    } else if (hit?.kind === 'model') {
      motion.select(props, hit.id);
    } else if (hit?.kind === 'part') {
      motion.select(props, 'active');
      if (options.toolMode !== 'grab-part' || input.activePartGrabRef.has(hit.id)) return;
      const pivot = partPivot(hit);
      const interrupted = input.physics.hasPart(hit.id);
      input.physics.cancelPart(hit.id);
      this.tracker.reset(pivot.getWorldPosition(this.scratch));
      const pose = partPose(pivot);
      this.grab = { kind: 'part', id: hit.id, pose, pivot, interrupted,
        relative: this.matrix.clone().invert().multiply(pivot.matrixWorld) };
      input.activePartGrabRef.set(hit.id, pose);
    }
    if (this.grab && (this.moved || this.grab.kind === 'panel' || this.grab.kind === 'point')) {
      pulse(gamepad, 0.24, 26);
    }
  }

  private update(props: RigProps, now: number, push: number, releasing = false) {
    const g = this.grab;
    const { input } = props;
    if (!g || !input.anchor) return;
    const ray = this.ray.ray;
    if (!this.moved && (now - this.started >= 180 || this.origin.distanceTo(ray.origin) >= 0.015 || push !== 0)) {
      this.moved = true;
      if (g.kind === 'part' || g.kind === 'anchor') pulse(this.source.gamepad, 0.24, 26);
    }
    if (g.kind === 'anchor') {
      if (this.moved) this.blocked = true;
      return;
    }
    if (g.kind === 'panel') {
      if (input.panel) {
        this.world.multiplyMatrices(this.matrix, g.relative)
          .decompose(input.panel.position, input.panel.quaternion, input.panel.scale);
      }
      return;
    }
    this.depth = MathUtils.clamp(this.depth + push, Math.min(0, 0.04 - this.distance), 4);
    if (g.kind === 'point') {
      if (!input.livePoints.has(g.id)) return;
      const hit = ray.at(this.distance + this.depth, this.scratch);
      g.drag.update(input.anchor.worldToLocal(hit), props.onUpdateControlPoint, now, releasing);
      return;
    }
    if (!this.moved || !g.pivot.parent || input.activePartGrabRef.get(g.id) !== g.pose) return;
    // The parent includes the anchor's yaw, scale and the part's home centroid.
    this.world.multiplyMatrices(this.matrix, g.relative);
    this.scratch.setFromMatrixPosition(this.world).addScaledVector(ray.direction, this.depth);
    this.tracker.sample(this.scratch, now);
    this.world.setPosition(this.scratch);
    if (!invertible(g.pivot.parent.matrixWorld)) return;
    this.inverse.copy(g.pivot.parent.matrixWorld).invert();
    this.world.premultiply(this.inverse).decompose(g.pose.position, g.pose.quaternion, this.scratch);
    updatePartSnap(g.pose, input.anchor.scale.x, this.source.gamepad, props.snapRadius);
  }

  release(props: RigProps, cancelled = false) {
    const g = this.grab;
    this.grab = null;
    if (this.framingPress || (cancelled && props.input.framingSource === this.source)) {
      if (props.input.framingSource === this.source) {
        props.onDeskPoint(cancelled ? 'cancel' : 'release', this.corner(props), this.source);
      }
      this.framingPress = false;
    }
    if (g?.kind === 'anchor') {
      g.motion.drop(this, props, cancelled);
    } else if (g?.kind === 'point') {
      if (props.input.livePoints.delete(g.id)) g.drag.flush(props.onUpdateControlPoint);
    } else if (g?.kind === 'part' && props.input.activePartGrabRef.get(g.id) === g.pose) {
      props.input.activePartGrabRef.delete(g.id);
      if (!this.moved && !cancelled) props.onSelectPart(props.options.focusedPartId === g.id ? null : g.id);
      if (this.moved || g.interrupted) {
        releasePart(props, g.id, g.pivot, g.pose, this.tracker.velocity, cancelled, this.source.gamepad);
      }
    }
  }

  // Native events catch quick taps between frames. Gamepad polling covers runtimes without select events.
  select(event: XRInputSourceEvent, props: RigProps, motion: Navigation, other?: Hand) {
    this.nativeTrigger = true;
    if (event.type === 'selectstart') {
      if (!this.trigger) this.press(props, motion, props.input.pick(this.ray, props.options.toolMode === 'frame-desk'), true, other);
      this.trigger = true;
    } else {
      this.trigger = false;
      if (!this.grip || this.framingPress) {
        this.update(props, performance.now(), 0, true);
        this.release(props);
      }
    }
  }

  tick(props: RigProps, motion: Navigation, dt: number, beam: Group, other?: Hand) {
    const { input, onAction } = props;
    const { gamepad: gp, handedness } = this.source;
    const hit = input.pick(this.ray, props.options.toolMode === 'frame-desk');
    if (hit) input.hover(hit);
    const hover = hit ? hit.kind + ':' + hit.id : '';
    if (hover && hover !== this.lastHover && !this.grab) pulse(gp, 0.10, 12);
    this.lastHover = hover;

    const trigger = this.nativeTrigger ? this.trigger : !!gp?.buttons[0]?.pressed;
    const grip = !!gp?.buttons[1]?.pressed;
    if (trigger && !this.trigger) this.press(props, motion, hit, true, other);
    else if (grip && !this.grip && !trigger) this.press(props, motion, hit, false, other);
    if (!trigger && this.trigger && this.framingPress) this.release(props);
    this.trigger = trigger;
    this.grip = grip;
    const x = axis(gp?.axes[2]), y = axis(gp?.axes[3]);
    const g = this.grab;
    const depthTool = g?.kind === 'point' || g?.kind === 'part';
    if ((g?.kind === 'anchor' && !modelGroup(input, g.motion.id))
        || (g?.kind === 'part' && (input.activePartGrabRef.get(g.id) !== g.pose || !g.pivot.parent))
        || (g?.kind === 'point' && (!input.livePoints.has(g.id) || !props.options.showControlPoints))) {
      this.release(props, true);
    } else if (g) {
      this.update(props, performance.now(), depthTool ? -y * 0.32 * dt : 0, !trigger && !grip);
      if (!trigger && !grip) this.release(props);
    }
    if ((x || y) && !depthTool && props.options.toolMode !== 'frame-desk') {
      const model = motion.model(props);
      if (handedness === 'left') model?.pan(x * 190 * dt, 0, y * 190 * dt, 0);
      if (handedness === 'right') model?.pan(0, -y * 160 * dt, 0, x * 68 * dt);
    }
    const buttons = (gp?.buttons[4]?.pressed ? 1 : 0) | (gp?.buttons[5]?.pressed ? 2 : 0);
    const edge = buttons & ~this.pressed;
    if (edge & 1) onAction(handedness === 'left' ? 'step:prev' : 'step:next');
    if (edge & 2) onAction(handedness === 'left' ? 'cycle:explode' : 'toggle:anim');
    this.pressed = buttons;

    const snap = g?.kind === 'part' && g.pose.snap;
    const kind = hit?.kind ?? (depthTool ? g.kind : undefined);
    const framing = props.options.toolMode === 'frame-desk' && !g
      && (this.framingPress || (hit?.kind !== 'bar' && hit?.kind !== 'button' && hit?.kind !== 'panel'));
    const color = framing ? 0x39edff : snap ? 0x34d399 : kind === 'point' ? 0xf472de : kind === 'part' ? 0xffb340 : 0x56eaff;
    if (framing && input.framingSource === this.source) props.onDeskPoint('preview', this.corner(props), this.source);
    const length = framing ? DESK_POINTER_LENGTH : hit?.hit.distance ?? (depthTool ? this.distance + this.depth : 0.75);
    this.rayLength = length;
    beam.visible = true;
    beam.position.copy(this.ray.ray.origin);
    beam.quaternion.setFromRotationMatrix(this.matrix);
    const [laser, tip, glow] = beam.children as Mesh[];
    laser.position.z = -length / 2;
    laser.scale.y = length;
    tip.position.z = glow.position.z = -length;
    // Viewer hit tests need not lie on the hand ray. The bridge draws that marker.
    tip.visible = glow.visible = framing ? !input.deskHit : !!hit || depthTool;
    tip.scale.setScalar(framing ? 1.8 : 1);
    glow.scale.setScalar(framing ? 2 : snap ? 1.7 : 1);
    for (const child of beam.children) ((child as Mesh).material as MeshBasicMaterial).color.setHex(color);
  }
}

// Bind each controller to a model until release, independently of panel selection.
class ControllerMotion extends ModelMotion {
  private hands: Hand[] = [];
  private tracker = new VelocityTracker();
  private relative = new Matrix4();
  private world = new Matrix4();
  private angles = new Euler();
  private rotation = new Quaternion();
  private position = new Vector3();
  private scale = new Vector3();
  private span = new Vector3();
  private startMid = new Vector3();
  private startAngle = 0;
  private startDistance = 0;
  private startAnchor = { ...this.anchor };
  private stick = new Vector3();
  private stickYaw = 0;

  grab(hand: Hand, props: RigProps) {
    this.takeOver(props);
    this.tracker.reset(modelGroup(props.input, this.id)!.position);
    if (hand.source.handedness === 'left') this.hands.unshift(hand);
    else this.hands.push(hand);
    this.rebase(props);
  }

  rebase(props: RigProps) {
    const [left, right] = this.hands;
    const group = modelGroup(props.input, this.id);
    if (!left || !group) return;
    group.updateWorldMatrix(true, false);
    if (!right) {
      this.relative.copy(left.matrix).invert().multiply(group.matrixWorld);
      return;
    }
    const l = left.ray.ray.origin, r = right.ray.ray.origin;
    this.startMid.addVectors(l, r).multiplyScalar(0.5);
    this.span.subVectors(r, l);
    this.startAngle = Math.atan2(-this.span.z, this.span.x);
    this.startDistance = Math.max(this.span.length(), 0.04);
    Object.assign(this.startAnchor, this.anchor);
  }

  pan(x: number, y: number, z: number, yaw: number) {
    this.stick.x += x;
    this.stick.y += y;
    this.stick.z += z;
    this.stickYaw += yaw;
  }

  step(props: RigProps) {
    const [left, right] = this.hands;
    const a = this.anchor;
    const stick = this.stick.lengthSq() > 0 || this.stickYaw !== 0;
    if (stick && !left) this.takeOver(props);
    if (right) {
      const l = left.ray.ray.origin, r = right.ray.ray.origin;
      const span = this.span.subVectors(r, l);
      const base = this.startAnchor;
      if (Math.hypot(span.x, span.z) > 0.025) {
        const delta = Math.atan2(-span.z, span.x) - this.startAngle;
        a.yawDeg = wrapDegrees(base.yawDeg + MathUtils.radToDeg(delta));
      }
      if (!a.lockRealScale) a.scale = MathUtils.clamp(base.scale * span.length() / this.startDistance, 0.15, 3.0);
      const d = this.position.addVectors(l, r).multiplyScalar(0.5).sub(this.startMid);
      a.xMm = base.xMm + 1000 * d.x;
      a.yMm = base.yMm + 1000 * d.y;
      a.zMm = base.zMm + 1000 * d.z;
    } else if (left) {
      this.world.multiplyMatrices(left.matrix, this.relative).decompose(this.position, this.rotation, this.scale);
      const e = this.angles.setFromQuaternion(this.rotation.normalize(), 'YXZ');
      a.xMm = this.position.x * 1000;
      a.yMm = this.position.y * 1000;
      a.zMm = this.position.z * 1000;
      a.yawDeg = MathUtils.radToDeg(e.y);
      a.pitchDeg = a.freeRotate ? MathUtils.radToDeg(e.x) : 0;
      a.rollDeg = a.freeRotate ? MathUtils.radToDeg(e.z) : 0;
    }
    if (stick) {
      a.xMm += this.stick.x;
      a.yMm += this.stick.y;
      a.zMm += this.stick.z;
      a.yawDeg = wrapDegrees(a.yawDeg + this.stickYaw);
      this.stick.setScalar(0);
      this.stickYaw = 0;
    }
    if (left) {
      this.update(props, false, true);
      this.tracker.sample(this.position.set(a.xMm, a.yMm, a.zMm).multiplyScalar(0.001));
    } else if (stick) this.update(props);
    else this.flush(props);
    // Keep stick edits in the next controller-relative pose.
    if (left && stick) this.rebase(props);
  }

  drop(hand: Hand, props: RigProps, cancelled: boolean) {
    if (!cancelled) this.step(props);
    this.hands = this.hands.filter(h => h !== hand);
    if (this.hands.length) {
      // Recompute the surviving wrist offset to avoid a jump at the hand-off.
      this.rebase(props);
    } else if (cancelled) {
      this.update(props, true);
    } else if (this.release(props, this.tracker.velocity, hand.source.gamepad)
        && !props.input.physics.modelBodies.has(this.id)) {
      pulse(hand.source.gamepad, 0.5, 45);
    }
  }
}

class Navigation {
  private models = new Map<string, ControllerMotion>();
  private initialized = false;
  private selected = '';
  private observedSelection = '';
  center = true;
  yawDeg = 0;

  select(props: RigProps, id: string) {
    this.selected = id;
    props.onSelectModel(id);
  }

  model(props: RigProps, id = this.selected || props.selectedModelId) {
    const anchor = modelAnchor(props, id);
    if (!anchor || !modelGroup(props.input, id)) return;
    let model = this.models.get(id);
    if (!model) {
      model = new ControllerMotion(id, anchor);
      this.models.set(id, model);
    }
    return model;
  }

  start(props: RigProps, frame: XRFrame, space: XRReferenceSpace) {
    const { input } = props;
    if (this.observedSelection !== props.selectedModelId) {
      this.observedSelection = this.selected = props.selectedModelId;
    }
    for (const [id, motion] of this.models) {
      const anchor = modelAnchor(props, id);
      if (!anchor || !modelGroup(input, id)) this.models.delete(id);
      else if (motion.observe(anchor)) motion.rebase(props);
    }
    if (!this.center && props.options.toolMode !== 'frame-desk') return;
    const viewer = frame.getViewerPose(space);
    if (!viewer) return;
    const m = viewer.transform.matrix;
    const yaw = Math.atan2(m[8], m[10]);
    this.yawDeg = MathUtils.radToDeg(yaw);
    if (!this.center || !input.panel) return;
    const offset = (x: number, y: number, z: number) => new Vector3(
      m[12] + x * Math.cos(yaw) + z * Math.sin(yaw), m[13] + y,
      m[14] - x * Math.sin(yaw) + z * Math.cos(yaw));
    if (!this.initialized) {
      input.panel.position.copy(offset(-0.34, -0.02, -0.48));
      input.panel.rotation.set(0, yaw + 0.36, 0);
      input.panel.scale.setScalar(1);
    }
    const model = this.model(props);
    if (!model) return;
    model.takeOver(props);
    const eyeY = m[13];
    const effectiveScale = model.anchor.lockRealScale ? 1 : model.anchor.scale;
    const minBottomY = Number.isFinite(props.boundsMeters.min.y) ? props.boundsMeters.min.y * effectiveScale : 0;
    const hasValidDesk = props.desk.enabled
      && Math.hypot(props.desk.center[0] - m[12], props.desk.center[2] - m[14]) <= 2.5
      && props.desk.center[1] <= eyeY - 0.12;
    if (hasValidDesk) {
      Object.assign(model.anchor, {
        xMm: props.desk.center[0] * 1000,
        yMm: (props.desk.center[1] - minBottomY) * 1000,
        zMm: props.desk.center[2] * 1000,
        yawDeg: this.yawDeg,
        pitchDeg: 0,
        rollDeg: 0,
      });
    } else {
      const p = offset(0, 0, -0.55);
      // In local-floor space (y=0 is floor), a standard desk is ~0.75m high; clamp below eye level for low seating.
      const deskY = eyeY >= 0.9 ? Math.min(0.75, eyeY - 0.36) : eyeY - 0.42;
      Object.assign(model.anchor, {
        xMm: p.x * 1000,
        yMm: (deskY - minBottomY) * 1000,
        zMm: p.z * 1000,
        yawDeg: this.yawDeg,
        pitchDeg: 0,
        rollDeg: 0,
      });
    }
    model.update(props, true);
    model.rebase(props);
    this.center = false;
    this.initialized = true;
  }

  sync(props: RigProps) {
    for (const motion of this.models.values()) motion.step(props);
  }
}

function Laser({ register }: { register: (group: Group | null) => void }) {
  return (
    <group ref={register} visible={false}>
      <mesh rotation-x={Math.PI / 2} renderOrder={25}>
        <cylinderGeometry args={[0.00062, 0.00062, 1, 6]} />
        <meshBasicMaterial toneMapped={false} transparent opacity={0.72} depthWrite={false} depthTest={false} />
      </mesh>
      <mesh renderOrder={26}>
        <sphereGeometry args={[0.003, 12, 8]} />
        <meshBasicMaterial toneMapped={false} transparent depthWrite={false} depthTest={false} />
      </mesh>
      <mesh renderOrder={27}>
        <sphereGeometry args={[0.006, 12, 8]} />
        <meshBasicMaterial toneMapped={false} transparent opacity={0.25} depthWrite={false} depthTest={false} />
      </mesh>
    </group>
  );
}

// Compare with the last transmitted pose so slow movement accumulates beyond sensor jitter.
function moved(position: Vector3, rotation: Quaternion, p: number[], q: number[]) {
  const dx = position.x - p[0], dy = position.y - p[1], dz = position.z - p[2];
  const dot = rotation.x * q[0] + rotation.y * q[1] + rotation.z * q[2] + rotation.w * q[3];
  return dx * dx + dy * dy + dz * dz > 0.002 ** 2 || Math.abs(dot) < 0.99999;
}

export function PicoXRInteractionRig(props: RigProps) {
  const { input, xrSession } = props;
  const { gl } = useThree();
  const latest = useRef(props);
  latest.current = props;
  const hands = useMemo(() => new Map<XRInputSource, Hand>(), [xrSession]);
  const motion = useMemo(() => new Navigation(), [xrSession]);
  const aimed = useRef<Hand[]>([]);
  const lastTelemetryAt = useRef(-Infinity);
  const lastProbeAt = useRef(-Infinity);
  const previous = useRef<LiveSample | null>(null);
  const head = useMemo(() => new Vector3(), []);
  const orientation = useMemo(() => new Quaternion(), []);
  const angles = useMemo(() => new Euler(), []);
  const beams = useRef<(Group | null)[]>([]);
  function getHand(source: XRInputSource) {
    let hand = hands.get(source);
    if (!hand) {
      hand = new Hand(source);
      hands.set(source, hand);
    }
    return hand;
  }
  function otherHand(hand: Hand) {
    for (const candidate of hands.values()) if (candidate !== hand) return candidate;
  }
  useLayoutEffect(() => {
    gl.xr.getController(0);
    gl.xr.getController(1);
    input.centerAnchor = () => { motion.center = true; };
    const aim = (event: XRInputSourceEvent) => {
      const hand = getHand(event.inputSource);
      const i = Array.prototype.indexOf.call(xrSession.inputSources, event.inputSource);
      return i >= 0 && hand.aim(gl, event.frame, i) ? hand : null;
    };
    input.canPlace = (event) => {
      const hand = aim(event);
      if (!hand || !hand.canPlace() || input.pick(hand.ray)) return false;
      // On runtimes that emit select before selectend, finish the old pose first.
      if (hand.grab?.kind === 'anchor') hand.release(latest.current);
      return true;
    };
    const select = (event: XRInputSourceEvent) => {
      const hand = aim(event);
      if (hand) hand.select(event, latest.current, motion, otherHand(hand));
      else {
        hands.get(event.inputSource)?.release(latest.current, true);
        hands.delete(event.inputSource);
      }
    };
    const disconnect = (event: XRInputSourcesChangeEvent) => {
      for (const source of event.removed) {
        hands.get(source)?.release(latest.current, true);
        hands.delete(source);
      }
    };
    xrSession.addEventListener('selectstart', select);
    xrSession.addEventListener('selectend', select);
    xrSession.addEventListener('inputsourceschange', disconnect);
    return () => {
      xrSession.removeEventListener('selectstart', select);
      xrSession.removeEventListener('selectend', select);
      xrSession.removeEventListener('inputsourceschange', disconnect);
      input.centerAnchor = input.canPlace = null;
      for (const hand of hands.values()) hand.release(latest.current, true);
      hands.clear();
      input.hovered.clear();
    };
  }, [gl, hands, input, motion, xrSession]);

  useFrame((_, dt, frame) => {
    for (const beam of beams.current) if (beam) beam.visible = false;
    const space = gl.xr.getReferenceSpace();
    if (!frame || !space) return;
    motion.start(props, frame, space);
    input.hovered.clear();
    aimed.current.length = 0;
    for (let i = 0; i < Math.min(xrSession.inputSources.length, 2); i++) {
      const hand = getHand(xrSession.inputSources[i]);
      if (hand.aim(gl, frame, i)) aimed.current.push(hand);
    }
    for (let i = 0; i < aimed.current.length; i++) {
      const hand = aimed.current[i], beam = beams.current[i];
      if (beam) hand.tick(props, motion, Math.min(dt, 0.08), beam, otherHand(hand));
    }
    motion.sync(props);
  }, -2);

  // Registered after the part meshes, so this samples the actual visible pivots
  // (including magnetic previews and gravity), not the last React commit.
  useFrame((_, __, frame) => {
    const collect = props.telemetryCollectorRef?.current;
    const anchor = input.anchor;
    if (!collect || !frame || !anchor) return;
    const now = performance.now();
    if (now - lastProbeAt.current < 80) return;
    lastProbeAt.current = now;
    const camera = gl.xr.getCamera();
    camera.getWorldPosition(head);
    camera.getWorldQuaternion(orientation);
    const last = previous.current;
    const elapsed = now - lastTelemetryAt.current;
    let active = !last || moved(head, orientation, last.headPosition, last.headQuaternion)
      || input.activePartGrabRef.size > 0 || input.physics.livePartPoses.size > 0 || input.physics.modelBodies.size > 0;
    if (!active && last && elapsed < 250) {
      for (const hand of aimed.current) {
        const old = hand.source.handedness === 'left' ? last.leftHand : last.rightHand;
        if (!old || hand.grab || moved(hand.ray.ray.origin, orientation.setFromRotationMatrix(hand.matrix), old.origin, old.quaternion)) {
          active = true;
          break;
        }
      }
      if (!active) {
        for (const [id, pivot] of input.partPivots) {
          const old = last.partTransforms?.[id];
          if (old ? moved(pivot.position, pivot.quaternion, old.position, old.quaternion)
            : pivot.position.lengthSq() > 0.002 ** 2 || Math.abs(pivot.quaternion.w) < 0.99999) {
            active = true;
            break;
          }
        }
      }
      if (!active) return;
      camera.getWorldQuaternion(orientation);
    }
    lastTelemetryAt.current = now;
    const { options, desk, panelTab, lastAction } = props;
    const { toolMode, showControlPoints, currentStep, explodedFactor, overlayStyle } = options;
    angles.setFromQuaternion(anchor.quaternion, 'YXZ');
    const partTransforms: NonNullable<LiveSample['partTransforms']> = Object.create(null);
    for (const [id, pivot] of input.partPivots) {
      // Sparse map. An absent pivot is at home, including after a snap.
      if (!normalizePartPose(pivot)) continue;
      if (pivot.position.lengthSq() < 1e-14 && Math.abs(pivot.quaternion.w) > 1 - 1e-12) continue;
      partTransforms[id] = { position: pivot.position.toArray(), quaternion: pivot.quaternion.toArray() };
    }
    const sample: LiveSample = {
      immersive: true,
      headPosition: head.toArray(),
      headQuaternion: orientation.toArray(),
      anchor: {
        ...options.anchor,
        xMm: anchor.position.x * 1000, yMm: anchor.position.y * 1000, zMm: anchor.position.z * 1000,
        yawDeg: MathUtils.radToDeg(angles.y), pitchDeg: MathUtils.radToDeg(angles.x),
        rollDeg: MathUtils.radToDeg(angles.z), scale: anchor.scale.x,
      },
      partTransforms, desk, toolMode, showControlPoints, currentStep, explodedFactor, overlayStyle, panelTab, lastAction,
    };
    for (const hand of aimed.current) {
      const side = hand.source.handedness;
      if (side === 'left') sample.leftHand = hand.toTelemetryPose(side);
      if (side === 'right') sample.rightHand = hand.toTelemetryPose(side);
    }
    previous.current = sample;
    collect(sample);
  });

  return <>{[0, 1].map(i => <Laser key={i} register={beam => { beams.current[i] = beam; }} />)}</>;
}
