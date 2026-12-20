import { useCallback, useRef } from 'react';
import { Box3, Group, Intersection, MathUtils, Mesh, Quaternion, Raycaster, Vector3 } from 'three';
import type { ControlHandle3D } from '../types/design';
import { applyAnchor, evaluateDeskPlacement } from './deskPhysics';
import { evaluatePartSnap, getEffectiveDeskSurface, getPartPivotBounds, normalizePartPose, pulseHaptic, SpatialPhysicsEngine } from './physicsEngine';
import { placedLocalBounds } from './multiModel';
import type { XRDeskSurface, XRPlacedModel, XRAnchorTransform, XRAssemblyOptions, XRDesignCallbacks, XRPartItem, XRPartTransform } from './types';

export { applyAnchor } from './deskPhysics';

export type SpatialInputProps = {
  input: SpatialInput;
  isImmersive?: boolean;
  assetParts: XRPartItem[];
  snapRadius?: number;
  unitScale: number;
  onPartSnapped?: (partId: string) => void;
  options: XRAssemblyOptions;
  controlHandles: ControlHandle3D[];
  surfaceScale: number;
  onAction: (action: string, tipY?: number, gamepad?: XRInputSource['gamepad']) => void;
  onSelectModel: (id: string) => void;
  selectedModelId: string;
  placedModels: XRPlacedModel[];
  boundsMeters: Box3;
  onUpdateModelAnchor: (id: string, patch: Partial<XRAnchorTransform>) => void;
  desk: XRDeskSurface;
  onDeskPoint: (phase: 'press' | 'preview' | 'release' | 'cancel', point: XRDeskSurface['center'],
    source?: XRInputSource, yawDeg?: number) => void;
  onSelectPart: (id: string | null) => void;
  onSelectHandle: (id: string) => void;
  onUpdatePartTransform: (id: string, transform: XRPartTransform) => void;
  onUpdateControlPoint: XRDesignCallbacks['onUpdateControlPoint'];
};

export type Target = {
  kind: 'bar' | 'button' | 'panel' | 'point' | 'part' | 'model';
  id: string;
  hit: Intersection;
};

export function partPose(group: Group) {
  normalizePartPose(group);
  return { position: group.position.clone(), quaternion: group.quaternion.clone(), snap: false, near: false, wasSnap: false, worldDist: 0, angleRad: 0 };
}

export function poseValue(pose: ReturnType<typeof partPose>): XRPartTransform {
  normalizePartPose(pose);
  return { position: pose.position.toArray(), quaternion: pose.quaternion.toArray() };
}

export class VelocityTracker {
  readonly velocity = new Vector3();
  private last = new Vector3();
  private delta = new Vector3();
  private time = 0;

  reset(position: Vector3) {
    this.velocity.setScalar(0);
    this.last.copy(position);
    this.time = performance.now();
  }

  sample(position: Vector3, now = performance.now()) {
    const dt = (now - this.time) / 1000;
    if (dt < 0.001) return;
    this.delta.subVectors(position, this.last).divideScalar(dt);
    this.velocity.lerp(this.delta, 1 - Math.exp(-dt / 0.06));
    this.last.copy(position);
    this.time = now;
  }
}

export function updatePartSnap(pose: ReturnType<typeof partPose>, scale: number, gamepad?: XRInputSource['gamepad'], radius?: number) {
  if (!normalizePartPose(pose) || !Number.isFinite(scale) || scale <= 0) {
    pose.near = pose.snap = pose.wasSnap = false;
    return;
  }
  evaluatePartSnap(pose.position, pose.quaternion, scale, pose, radius);
  if (pose.snap && !pose.wasSnap) pulseHaptic(gamepad, 0.30, 22);
  pose.wasSnap = pose.snap;
}

export function releasePart(props: SpatialInputProps, partId: string, pivot: Group, pose: ReturnType<typeof partPose>,
  velocityWorld: Vector3, cancelled: boolean, gamepad?: XRInputSource['gamepad']) {
  const { input, options, onUpdatePartTransform, onPartSnapped } = props;
  if (!normalizePartPose(pose)) {
    pivot.position.setScalar(0);
    pivot.quaternion.identity();
    onUpdatePartTransform(partId, poseValue(pose));
    return;
  }
  if (!cancelled && pose.snap) {
    // Start from the visible magnetic preview, including its rotation.
    input.physics.snapPartHome({ partId, pivot, startPos: pivot.position, startQuat: pivot.quaternion, gamepad,
      onCommit(id, transform) {
        onUpdatePartTransform(id, transform);
        onPartSnapped?.(id);
      } });
    return;
  }
  pivot.position.copy(pose.position);
  pivot.quaternion.copy(pose.quaternion);
  if (!cancelled && options.enableDeskPhysics) {
    const surface = getEffectiveDeskSurface(props.desk, !!props.isImmersive);
    const part = props.assetParts.find(item => item.id === partId);
    if (surface && part && input.physics.dropPart({
      partId, pivot, surface, velocityWorld, gamepad, onCommit: onUpdatePartTransform,
      anchorScale: input.anchor?.scale.x ?? 1,
      localBounds: getPartPivotBounds(part.geometry, part.centroidMeters, props.unitScale),
    })) return;
  }
  onUpdatePartTransform(partId, poseValue(pose));
}

// Keep GPU-frame state outside React. Only the actual pick meshes enter the raycast lists.
export class SpatialInput {
  readonly physics = new SpatialPhysicsEngine();
  readonly partPivots = new Map<string, Group>();
  anchor: Group | null = null;
  panel: Group | null = null;
  panelOffset = { x: 0, y: 0 };
  deskHit: Vector3 | null = null;
  framingSource: XRInputSource | null = null;
  parts: Mesh[] = [];
  models: Mesh[] = [];
  modelGroups = new Map<string, Group>();
  points: Mesh[] = [];
  hud: Mesh[] = [];
  hovered = new Set<string>();
  activePartGrabRef = new Map<string, ReturnType<typeof partPose>>();
  livePoints = new Map<string, Vector3>();
  canPlace: ((event: XRInputSourceEvent) => boolean) | null = null;
  centerAnchor: (() => void) | null = null;
  private hits: Intersection[] = [];

  hover(target: Target) {
    this.hovered.add(target.kind + ':' + target.id);
  }

  pick(ray: Raycaster, panelOnly = false): Target | null {
    const hits = this.hits;
    hits.length = 0;
    if (this.panel?.visible) {
      this.panel.updateWorldMatrix(true, true);
      ray.intersectObject(this.panel, true, hits);
      if (hits.length) {
        const hit = hits[0];
        const { xrPanelDrag, xrUiAction } = hit.object.userData;
        if (xrPanelDrag) return { kind: 'bar', id: 'drag', hit };
        if (xrUiAction) return { kind: 'button', id: xrUiAction, hit };
        return { kind: 'panel', id: 'glass', hit };
      }
    }
    if (panelOnly) return null;
    if (this.hud.length) {
      ray.intersectObjects(this.hud, false, hits);
      if (hits.length) return { kind: 'panel', id: 'hud', hit: hits[0] };
    }
    if (this.points.length) {
      ray.intersectObjects(this.points, false, hits);
      if (hits.length) return { kind: 'point', id: hits[0].object.userData.xrControlPointId, hit: hits[0] };
    }
    ray.intersectObjects(this.parts, false, hits);
    if (this.models.length) ray.intersectObjects(this.models, false, hits);
    if (hits[0]?.object.userData.xrModelId) return { kind: 'model', id: hits[0].object.userData.xrModelId, hit: hits[0] };
    if (hits.length) return { kind: 'part', id: hits[0].object.userData.xrPartId, hit: hits[0] };
    return null;
  }
}

export function useRayTarget(list: Mesh[]) {
  const previous = useRef<Mesh | null>(null);
  return useCallback((mesh: Mesh | null) => {
    if (previous.current) {
      const index = list.indexOf(previous.current);
      if (index >= 0) list.splice(index, 1);
    }
    if (mesh) list.push(mesh);
    previous.current = mesh;
  }, [list]);
}

// The pick mesh is nested under the inverse-centroid geometry group inside the moving pivot.
export function partPivot(target: Target) {
  return target.hit.object.parent!.parent as Group;
}

export class PointDrag {
  private start: Vector3;
  private position: Vector3;
  private delta = new Vector3();
  private lastSent = -Infinity;
  private dirty = false;
  private offset: { dx: number; dy: number; dz: number };
  readonly preview: Vector3;

  constructor(private handle: ControlHandle3D, localHit: Vector3, private scale: number) {
    this.start = localHit.clone();
    this.position = new Vector3(...handle.position).multiplyScalar(0.001);
    this.preview = this.position.clone();
    const [dx, dy, dz] = handle.offset;
    this.offset = { dx, dy, dz };
  }

  update(localHit: Vector3, send: XRDesignCallbacks['onUpdateControlPoint'], now: number, releasing = false) {
    const scale = Math.max(50, this.scale);
    const d = this.delta.subVectors(localHit, this.start).multiplyScalar(1000 / scale);
    const [x, y, z] = this.handle.offset;
    const clamp = (n: number) => MathUtils.clamp(Number(n.toFixed(4)), -0.35, 0.35);
    const dx = clamp(x + d.x), dy = clamp(y + d.y), dz = clamp(z + d.z);
    if (dx !== this.offset.dx || dy !== this.offset.dy || dz !== this.offset.dz) {
      this.offset = { dx, dy, dz };
      this.preview.set(dx - x, dy - y, dz - z).multiplyScalar(scale * 0.001).add(this.position);
      this.dirty = true;
    }
    if (!releasing && this.dirty && now - this.lastSent >= 55) {
      this.dirty = false;
      this.lastSent = now;
      this.flush(send);
    }
  }

  flush(send: XRDesignCallbacks['onUpdateControlPoint']) {
    send?.(this.handle.id, this.offset);
  }
}

export function modelAnchor(props: SpatialInputProps, id: string) {
  return id === 'active' ? props.options.anchor : props.placedModels.find(m => m.id === id)?.anchor;
}

export function modelGroup(input: SpatialInput, id: string) {
  return id === 'active' ? input.anchor : input.modelGroups.get(id);
}

function samePose(a: XRAnchorTransform, b: XRAnchorTransform) {
  return a.xMm === b.xMm && a.yMm === b.yMm && a.zMm === b.zMm && a.yawDeg === b.yawDeg
    && a.pitchDeg === b.pitchDeg && a.rollDeg === b.rollDeg && a.scale === b.scale
    && a.freeRotate === b.freeRotate && a.lockRealScale === b.lockRealScale;
}

// A gesture owns its model ID even if the other controller changes selection.
// Held poses stay local through release and flight. Stick-only edits are throttled.
export class ModelMotion {
  readonly anchor: XRAnchorTransform;
  private observed: XRAnchorTransform;
  private published: XRAnchorTransform;
  private last = -Infinity;
  private dirty = false;

  constructor(readonly id: string, anchor: XRAnchorTransform) {
    this.anchor = { ...anchor };
    this.observed = this.published = anchor;
  }

  observe(anchor: XRAnchorTransform) {
    if (anchor === this.observed) return false;
    this.observed = anchor;
    // Ignore our own delayed React echo, but honor edits from the other hand or sidebar.
    if (samePose(anchor, this.published)) return false;
    this.published = anchor;
    Object.assign(this.anchor, anchor);
    this.dirty = false;
    return true;
  }

  takeOver(props: SpatialInputProps) {
    const flying = props.input.physics.cancelModel(this.id);
    if (flying) {
      Object.assign(this.anchor, flying);
      const group = modelGroup(props.input, this.id);
      if (group) applyAnchor(group, flying);
    }
    return !!flying;
  }

  update(props: SpatialInputProps, force = false, held = false) {
    const group = modelGroup(props.input, this.id);
    if (!group) return;
    const a = this.anchor;
    applyAnchor(group, a);
    if (held) return;
    this.dirty = true;
    const now = performance.now();
    if (!force && now - this.last < 55) return;
    this.last = now;
    this.dirty = false;
    const pose = {
      xMm: +a.xMm.toFixed(2), yMm: +a.yMm.toFixed(2), zMm: +a.zMm.toFixed(2),
      yawDeg: +a.yawDeg.toFixed(3), pitchDeg: +a.pitchDeg.toFixed(3), rollDeg: +a.rollDeg.toFixed(3),
      scale: +a.scale.toFixed(5),
    };
    const next = { ...a, ...pose };
    if (samePose(this.published, next)) return;
    this.published = next;
    props.onUpdateModelAnchor(this.id, pose);
  }

  flush(props: SpatialInputProps) {
    if (this.dirty) this.update(props);
  }

  release(props: SpatialInputProps, velocityWorld?: Vector3, gamepad?: XRInputSource['gamepad']) {
    const { desk, placedModels, boundsMeters } = props;
    let landed = false;
    const model = placedModels.find(m => m.id === this.id);
    const bounds = model ? placedLocalBounds(model.asset) : boundsMeters;
    const surface = props.options.enableDeskPhysics && getEffectiveDeskSurface(desk, !!props.isImmersive);
    if (surface) {
      const { yawDeg, pitchDeg, rollDeg, scale } = this.anchor;
      if (props.input.physics.dropModel({
        id: this.id, anchor: this.anchor, localBounds: bounds, surface, velocityMetersPerSec: velocityWorld, gamepad,
        onCommit: (id, position) => {
          const patch = { ...position, yawDeg, pitchDeg, rollDeg, scale };
          Object.assign(this.anchor, patch);
          this.published = { ...this.anchor };
          props.onUpdateModelAnchor(id, patch);
        },
      })) {
        this.dirty = false;
        return true;
      }
    }
    if (desk.enabled) {
      const report = evaluateDeskPlacement(bounds, this.anchor, desk);
      if (report.centerInside && Math.abs(report.gapMm) <= 25 && report.overhangMm <= 35) {
        this.anchor.yMm = report.snapYMm;
        landed = true;
      }
    }
    this.update(props, true);
    return landed;
  }
}

export const homeRotation = new Quaternion();
