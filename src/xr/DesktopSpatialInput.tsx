import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { Group, Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { OrbitControls } from 'three-stdlib';
import { wrapDegrees } from './workbench';
import { ModelMotion, modelAnchor, modelGroup, partPivot, partPose, PointDrag, releasePart, updatePartSnap, VelocityTracker, type SpatialInputProps, type Target } from './spatialInput';

interface PointerDrag {
  pointerId: number;
  x: number;
  y: number;
  moved: boolean;
  target: Target | null;
  plane: Plane;
  start: Vector3;
  point?: PointDrag;
  part?: ReturnType<typeof partPose>;
  pivot?: Group;
  interrupted?: boolean;
  origin?: Vector3;
  orbit?: OrbitControls;
  framing?: boolean;
  panel?: { x: number; y: number };
  model?: { motion: ModelMotion; initial: ModelMotion['anchor']; rotate: boolean; lift: boolean };
}

// Capture before OrbitControls sees pointerdown. Keep the gesture alive across design rebuilds.
export function DesktopSpatialInput(props: SpatialInputProps) {
  const { gl, camera, get } = useThree();
  const { input } = props;
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const dom = gl.domElement;
    const ray = new Raycaster(), ndc = new Vector2(), hit = new Vector3();
    const world = new Vector3(), home = new Vector3(), tracker = new VelocityTracker();
    let drag: PointerDrag | null = null;
    function aim(event: PointerEvent) {
      const rect = dom.getBoundingClientRect();
      ndc.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
      ray.setFromCamera(ndc, camera);
    }
    function down(event: PointerEvent) {
      if (event.button !== 0 || drag || !input.anchor) return;
      aim(event);
      const target = input.pick(ray, latest.current.options.toolMode === 'frame-desk');
      const props = latest.current;
      const { options, controlHandles, surfaceScale, onSelectHandle, desk } = props;
      const ui = target?.kind === 'button' || target?.kind === 'panel' || target?.kind === 'bar';
      const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()),
        target?.hit.point ?? input.anchor.position);
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false, target, plane,
        start: target ? input.anchor.worldToLocal(target.hit.point.clone()) : new Vector3() };
      if (options.toolMode === 'frame-desk' && !ui) {
        plane.setComponents(0, 1, 0, desk.enabled ? -desk.center[1] : 0);
        if (!ray.ray.intersectPlane(plane, drag.start)) { drag = null; return; }
        drag.framing = true;
        props.onDeskPoint('press', drag.start.toArray());
      } else if (target?.kind === 'bar') {
        drag.panel = { ...input.panelOffset };
      } else if (target?.kind === 'point' && options.showControlPoints) {
        props.onSelectModel('active');
        const handle = controlHandles.find(h => h.id === target.id);
        if (!handle) { drag = null; return; }
        drag.point = new PointDrag(handle, drag.start, surfaceScale);
        input.livePoints.set(handle.id, drag.point.preview);
        onSelectHandle(handle.id);
      } else if (!ui && options.toolMode === 'move-model') {
        const id = target?.kind === 'model' ? target.id : target ? 'active' : props.selectedModelId;
        const anchor = modelAnchor(props, id);
        const group = modelGroup(input, id);
        if (!anchor || !group) { drag = null; return; }
        if (target) props.onSelectModel(id);
        const lift = event.altKey, rotate = event.shiftKey;
        if (lift || rotate) plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(hit), group.position);
        else plane.setComponents(0, 1, 0, -(target?.hit.point.y ?? group.position.y));
        if (!ray.ray.intersectPlane(plane, drag.start)) { drag = null; return; }
        const motion = new ModelMotion(id, anchor);
        drag.interrupted = motion.takeOver(props);
        tracker.reset(group.position);
        drag.model = { motion, initial: { ...motion.anchor }, rotate, lift };
      } else if (!target) return;
      else if (target.kind === 'model') {
        props.onSelectModel(target.id);
        drag = null;
        return;
      } else if (target.kind === 'part') {
        props.onSelectModel('active');
        if (options.toolMode !== 'grab-part') { drag = null; return; }
        drag.pivot = partPivot(target);
        drag.interrupted = input.physics.hasPart(target.id);
        input.physics.cancelPart(target.id);
        tracker.reset(drag.pivot.getWorldPosition(world));
        drag.part = partPose(drag.pivot);
        drag.origin = drag.part.position.clone();
        input.activePartGrabRef.set(target.id, drag.part);
      }
      const orbit = get().controls as OrbitControls | null;
      if (orbit?.enabled) {
        drag.orbit = orbit;
        orbit.enabled = false;
      }
      event.stopImmediatePropagation();
      dom.setPointerCapture(event.pointerId);
      dom.style.cursor = 'grabbing';
    }
    function move(event: PointerEvent) {
      if (drag && drag.pointerId !== event.pointerId) return;
      aim(event);
      if (!drag) {
        const target = input.pick(ray, latest.current.options.toolMode === 'frame-desk');
        input.hovered.clear();
        if (target) input.hover(target);
        if (latest.current.options.toolMode === 'frame-desk' && target?.kind !== 'button') {
          dom.style.cursor = 'crosshair';
          return;
        }
        dom.style.cursor = target?.kind === 'button' || target?.kind === 'part' || target?.kind === 'model' ? 'pointer'
          : target?.kind === 'point' ? 'grab' : '';
        return;
      }
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) drag.moved = true;
      if (drag.framing) {
        if (event.type !== 'pointerup' && ray.ray.intersectPlane(drag.plane, hit)) {
          latest.current.onDeskPoint('preview', hit.toArray());
        }
        return;
      }
      if (drag.panel && drag.moved) {
        input.panelOffset.x = drag.panel.x + (event.clientX - drag.x) / dom.clientWidth;
        input.panelOffset.y = drag.panel.y - (event.clientY - drag.y) / dom.clientHeight;
        return;
      }
      if (drag.model && drag.moved && ray.ray.intersectPlane(drag.plane, hit)) {
        const { initial, motion, rotate, lift } = drag.model;
        const a = motion.anchor;
        if (rotate) {
          a.yawDeg = wrapDegrees(initial.yawDeg + (event.clientX - drag.x) * 0.5);
          if (a.freeRotate) a.pitchDeg = wrapDegrees(initial.pitchDeg + (event.clientY - drag.y) * 0.5);
        } else if (lift) {
          a.yMm = initial.yMm + 1000 * (hit.y - drag.start.y);
        } else {
          a.xMm = initial.xMm + 1000 * (hit.x - drag.start.x);
          a.zMm = initial.zMm + 1000 * (hit.z - drag.start.z);
        }
        motion.update(latest.current, false, true);
        tracker.sample(world.set(a.xMm, a.yMm, a.zMm).multiplyScalar(0.001));
        return;
      }
      if (!drag.point && !(drag.part && drag.moved)) return;
      if (!input.anchor || !ray.ray.intersectPlane(drag.plane, hit)) return;
      input.anchor.worldToLocal(hit);
      if (drag.point) drag.point.update(hit, latest.current.onUpdateControlPoint, performance.now(), event.type === 'pointerup');
      if (drag.part && drag.origin && drag.pivot?.parent && drag.target
          && input.activePartGrabRef.get(drag.target.id) === drag.part) {
        const parent = drag.pivot.parent;
        parent.getWorldPosition(home);
        drag.part.position.subVectors(hit, drag.start).add(drag.origin);
        world.copy(drag.part.position).applyMatrix4(parent.matrixWorld);
        tracker.sample(world);
        // Pointer depth is ambiguous. Let a direct ray through the socket override the drag plane.
        const radius = latest.current.snapRadius ?? 0.045;
        // For off-center grabs, also accept the projected pivot over its home.
        const along = world.sub(home).dot(ray.ray.direction);
        if (ray.ray.distanceSqToPoint(home) < radius ** 2 ||
          world.addScaledVector(ray.ray.direction, -along).lengthSq() < radius ** 2) drag.part.position.setScalar(0);
        updatePartSnap(drag.part, input.anchor.scale.x, undefined, radius);
      }
    }
    function finish(event?: PointerEvent) {
      if (!drag || (event && event.pointerId !== drag.pointerId)) return;
      const click = event?.type === 'pointerup';
      if (click) move(event);
      const { target, moved, point, part, orbit, pointerId, framing, start, plane, model, pivot, interrupted } = drag;
      drag = null;
      if (orbit) orbit.enabled = true;
      if (dom.hasPointerCapture(pointerId)) dom.releasePointerCapture(pointerId);
      dom.style.cursor = '';
      input.hovered.clear();
      const { onAction, onUpdateControlPoint, onSelectPart, options } = latest.current;
      if (framing) {
        const commit = click && moved && options.toolMode === 'frame-desk' && ray.ray.intersectPlane(plane, hit);
        latest.current.onDeskPoint(commit ? 'release' : 'cancel', (commit ? hit : start).toArray());
        return;
      }
      if (model) {
        if ((moved || interrupted) && click) model.motion.release(latest.current, tracker.velocity);
        else if (moved) model.motion.update(latest.current, true);
        return;
      }
      if (target && point) {
        input.livePoints.delete(target.id);
        point.flush(onUpdateControlPoint);
      }
      if (target && part && pivot) {
        if (input.activePartGrabRef.get(target.id) !== part) return;
        input.activePartGrabRef.delete(target.id);
        if (moved || interrupted) releasePart(latest.current, target.id, pivot, part, tracker.velocity, !click);
      }
      if (!click || moved) return;
      if (!target) onSelectPart(null);
      else if (target.kind === 'part') onSelectPart(options.focusedPartId === target.id ? null : target.id);
      else if (target.kind === 'button' && !target.hit.object.userData.disabled) onAction(target.id);
    }
    function leave() {
      if (!drag) {
        input.hovered.clear();
        dom.style.cursor = '';
      }
    }
    const cancel = () => finish();
    dom.addEventListener('pointerdown', down, true);
    dom.addEventListener('pointermove', move);
    dom.addEventListener('pointerleave', leave);
    dom.addEventListener('lostpointercapture', finish);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', cancel);
    return () => {
      dom.removeEventListener('pointerdown', down, true);
      dom.removeEventListener('pointermove', move);
      dom.removeEventListener('pointerleave', leave);
      dom.removeEventListener('lostpointercapture', finish);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', cancel);
      cancel();
      leave();
    };
  }, [camera, get, gl, input]);
  return null;
}
