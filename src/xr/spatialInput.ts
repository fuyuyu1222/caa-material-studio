import { useCallback, useRef } from 'react';
import { Box3, Group, Intersection, MathUtils, Mesh, Quaternion, Raycaster, Vector3 } from 'three';
import type { ControlHandle3D } from '../types/design';
import { anchorRotation, evaluateDeskPlacement } from './deskPhysics';
import { placedLocalBounds } from './multiModel';
import type { XRDeskSurface, XRPlacedModel, XRAnchorTransform, XRAssemblyOptions, XRDesignCallbacks, XRPartTransform } from './types';

export type SpatialInputProps = {
  input: SpatialInput;
  options: XRAssemblyOptions;
  controlHandles: ControlHandle3D[];
  surfaceScale: number;
  onAction: (action: string, tipY?: number) => void;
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
  return { position: group.position.clone(), quaternion: group.quaternion.clone(), snap: false };
}

export function poseValue(pose: ReturnType<typeof partPose>): XRPartTransform {
  return { position: pose.position.toArray(), quaternion: pose.quaternion.toArray() };
}

// Keep GPU-frame state outside React. Only the actual pick meshes enter the raycast lists.
export class SpatialInput {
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

export function applyAnchor(group: Group, anchor: XRAnchorTransform) {
  group.position.set(anchor.xMm, anchor.yMm, anchor.zMm).multiplyScalar(0.001);
  anchorRotation(anchor, group.rotation);
  group.scale.setScalar(anchor.lockRealScale ? 1 : anchor.scale);
  group.updateMatrixWorld(true);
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
// Render poses immediately and publish only changed poses at a bounded rate.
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

  update(props: SpatialInputProps, force = false) {
    const group = modelGroup(props.input, this.id);
    if (!group) return;
    const a = this.anchor;
    applyAnchor(group, a);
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

  release(props: SpatialInputProps) {
    const { desk, placedModels, boundsMeters } = props;
    let landed = false;
    if (desk.enabled) {
      const model = placedModels.find(m => m.id === this.id);
      const bounds = model ? placedLocalBounds(model.asset) : boundsMeters;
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
