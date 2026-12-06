import { Box3, BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { createDefaultControlPoints } from '../data/presets';
import type { ControlHandle3D, SurfaceConfig, SurfaceControlPoint, SurfaceType } from '../types/design';
import { bounded } from './geometry';

const TAU = Math.PI * 2;
const unit = (x: number) => bounded(x, 0, 1, 0);

function validType(t: unknown): SurfaceType {
  return t === 'mobius' || t === 'torus' || t === 'saddle' ? t : 'torus';
}

function prepareControlPoints(type: SurfaceType, rawPoints: SurfaceControlPoint[] | undefined): SurfaceControlPoint[] {
  const defaults = createDefaultControlPoints(type);
  if (!Array.isArray(rawPoints) || rawPoints.length !== defaults.length) return defaults;
  return defaults.map((base, idx) => {
    const incoming = rawPoints[idx];
    if (!incoming) return base;
    return {
      ...base,
      u: bounded(incoming.u, 0, 1, base.u),
      v: bounded(incoming.v, 0, 1, base.v),
      dx: bounded(incoming.dx, -0.35, 0.35, 0),
      dy: bounded(incoming.dy, -0.35, 0.35, 0),
      dz: bounded(incoming.dz, -0.35, 0.35, 0),
      radius: bounded(incoming.radius, 0.08, 0.6, base.radius),
    };
  });
}

function prepare(c: SurfaceConfig): SurfaceConfig {
  const type = validType(c.type);
  return {
    type,
    scale: bounded(c.scale, 1, 5000, 240),
    widthRatio: bounded(c.widthRatio, 0.25, 1.2, 0.8),
    heightScale: bounded(c.heightScale, 0.5, 1.8, 1),
    twist: bounded(c.twist, -8, 8, 1),
    arcSpan: bounded(c.arcSpan, 0.45, 1, 0.55),
    waveAmp: unit(c.waveAmp),
    waveFreq: bounded(c.waveFreq, 1, 5, 3),
    baseFlare: bounded(c.baseFlare, 0.7, 1.6, 1),
    tiltX: bounded(c.tiltX, -45, 45, 0),
    controlPoints: prepareControlPoints(type, c.controlPoints),
  };
}

// Interpolating neighboring harmonics keeps closed seams continuous at fractional frequencies.
function harmonic(angle: number, frequency: number, phase = 0) {
  const n = Math.floor(frequency), mix = frequency - n;
  return (1 - mix) * Math.sin(n * angle + phase) + mix * Math.sin((n + 1) * angle + phase);
}

function baseRaw(c: SurfaceConfig, u: number, v: number) {
  const a = 2 * u - 1, b = 2 * v - 1, theta = TAU * u;
  const w = c.widthRatio, amp = c.waveAmp, freq = c.waveFreq;
  let x: number, y: number, z: number;
  switch (c.type) {
    case 'mobius': {
      const roll = Math.PI * u * Math.max(1, Math.round(c.twist)) + 0.28;
      const lobe = harmonic(theta, freq, 0);
      const halfBand = 0.055 + 0.19 * w;
      const reach = b * halfBand;
      const r = 0.40 * (1 + 0.075 * amp * Math.cos(3 * theta)) + reach * Math.cos(roll);
      const flare = 1 + (c.baseFlare - 1) * (1 - lobe) / 2;
      x = r * Math.cos(theta) * flare;
      z = r * Math.sin(theta) * flare;
      // Lift center curve by halfBand * |sin(roll)| so the ribbon's lower edge rests evenly on its sculptural lobes
      y = 0.03 * Math.cos(3 * theta) + 0.045 * amp * lobe + halfBand * Math.abs(Math.sin(roll)) + reach * Math.sin(roll);
      break;
    }
    case 'torus': {
      const t = Math.PI / 2 + Math.PI * c.arcSpan * a;
      const q = TAU * v + 0.5 * c.twist * Math.sin(t);
      const minor = (0.055 + 0.12 * w) * (1 + 0.17 * amp * harmonic(t, freq));
      const r = 0.39 + minor * Math.cos(q);
      const foot = (1 - Math.sin(t)) / 2;
      x = r * Math.cos(t) * (1 + (c.baseFlare - 1) * foot);
      y = r * Math.sin(t) * (1 + 0.09 * amp * harmonic(t, freq));
      z = minor * Math.sin(q) * (1 + 2 * (c.baseFlare - 1) * foot) + 0.025 * amp * Math.cos(2 * t);
      break;
    }
    case 'saddle': {
      const arch = 1 - a * a;
      x = 0.49 * a * (1 + (c.baseFlare - 1) * a * a) + 0.05 * c.twist * b * arch;
      z = (0.15 + 0.32 * w) * b + 0.055 * c.twist * a * arch;
      y = arch * (0.24 + 0.17 * b * b + 0.055 * c.twist * a * b
        + 0.07 * amp * Math.sin(Math.PI * freq * b + a));
      break;
    }
  }
  const tilt = c.tiltX * Math.PI / 180, h = y * c.heightScale;
  return new Vector3(x, h * Math.cos(tilt) - z * Math.sin(tilt), h * Math.sin(tilt) + z * Math.cos(tilt)).multiplyScalar(c.scale);
}

/** Smooth Gaussian RBF displacement driven by interactive 3D control points. */
function controlDisplacement(c: SurfaceConfig, u: number, v: number): Vector3 {
  const delta = new Vector3();
  const periodicU = c.type === 'mobius';
  const periodicV = c.type === 'torus';
  for (const cp of c.controlPoints) {
    if (cp.dx === 0 && cp.dy === 0 && cp.dz === 0) continue;
    let du = Math.abs(u - cp.u);
    let dv = Math.abs(v - cp.v);
    if (periodicU) du = Math.min(du, 1 - du);
    if (periodicV) dv = Math.min(dv, 1 - dv);
    const r = Math.max(0.08, cp.radius);
    const weight = Math.exp(-(du * du + dv * dv) / (2 * r * r));
    delta.x += weight * cp.dx * c.scale;
    delta.y += weight * cp.dy * c.scale;
    delta.z += weight * cp.dz * c.scale;
  }
  return delta;
}

function raw(c: SurfaceConfig, u: number, v: number) {
  return baseRaw(c, u, v).add(controlDisplacement(c, u, v));
}

export function evaluateSurfaceRaw(config: SurfaceConfig, u: number, v: number): Vector3 {
  return raw(prepare(config), unit(u), unit(v));
}

export function createSurfaceEvaluator(config: SurfaceConfig) {
  const c = prepare(config);
  const axes = ['x', 'y', 'z'] as const;
  const uSteps = 64, vSteps = 40;
  const bounds = Array.from({ length: 6 }, () => ({ score: Infinity, u: 0, v: 0 }));
  for (let i = 0; i <= uSteps; i++) for (let j = 0; j <= vSteps; j++) {
    const u = i / uSteps, v = j / vSteps, p = raw(c, u, v);
    for (let k = 0; k < 6; k++) {
      const score = p[axes[k >> 1]] * (k % 2 ? -1 : 1);
      if (score < bounds[k].score) bounds[k] = { score, u, v };
    }
  }
  bounds.forEach((best, k) => {
    let step = 1;
    for (let n = 0; n < 150 && step > 1e-7; n++) {
      const { u, v, score } = best;
      for (const du of [-1, 0, 1]) for (const dv of [-1, 0, 1]) {
        const x = unit(u + du * step / uSteps), y = unit(v + dv * step / vSteps);
        const candidate = raw(c, x, y)[axes[k >> 1]] * (k % 2 ? -1 : 1);
        if (candidate < best.score) Object.assign(best, { score: candidate, u: x, v: y });
      }
      if (best.score === score) step /= 2;
    }
  });
  const [xmin, xmax, ymin, ymax, zmin, zmax] = bounds.map(p => p.score);
  const offset = new Vector3((xmin - xmax) / 2, ymin, (zmin - zmax) / 2);

  function pointAt(u: number, v: number) {
    const p = raw(c, unit(u), unit(v)).sub(offset);
    if (p.y < 1e-9) p.y = 0;
    return p;
  }

  function basePointAt(u: number, v: number) {
    return baseRaw(c, unit(u), unit(v)).sub(offset);
  }

  function samplePoint(u: number, v: number) {
    u = unit(u); v = unit(v);
    const h = 1e-5, u0 = unit(u - h), u1 = unit(u + h), v0 = unit(v - h), v1 = unit(v + h);
    const du = raw(c, u1, v).sub(raw(c, u0, v)).divideScalar(u1 - u0);
    const dv = raw(c, u, v1).sub(raw(c, u, v0)).divideScalar(v1 - v0);
    const normal = new Vector3().crossVectors(du, dv);
    if (normal.lengthSq() < 1e-18) normal.set(0, 1, 0);
    return { pos: pointAt(u, v), normal: normal.normalize(), du, dv };
  }

  function controlHandles(): ControlHandle3D[] {
    return c.controlPoints.map((cp) => {
      const pos = pointAt(cp.u, cp.v);
      const base = basePointAt(cp.u, cp.v);
      return {
        id: cp.id,
        label: cp.label,
        position: [pos.x, pos.y, pos.z],
        basePosition: [base.x, Math.max(0, base.y), base.z],
        offset: [cp.dx, cp.dy, cp.dz],
      };
    });
  }

  return {
    pointAt,
    samplePoint,
    controlHandles,
    groundUV: { u: bounds[2].u, v: bounds[2].v },
    bounds: new Box3(new Vector3(xmin, ymin, zmin).sub(offset), new Vector3(-xmax, -ymax, -zmax).sub(offset)),
  };
}

export type SurfaceEvaluator = ReturnType<typeof createSurfaceEvaluator>;

let lastSample: { key: string; evaluator: SurfaceEvaluator } | undefined;
export function evaluateSurface(config: SurfaceConfig, u: number, v: number) {
  const key = JSON.stringify(config);
  if (lastSample?.key !== key) lastSample = { key, evaluator: createSurfaceEvaluator(config) };
  return lastSample.evaluator.samplePoint(u, v);
}

function parameterGrid(n: number, ground: number) {
  const grid = Array.from({ length: n + 1 }, (_, i) => i / n);
  if (ground > 1e-8 && ground < 1 - 1e-8 && n >= 2) {
    grid[Math.max(1, Math.min(n - 1, Math.round(ground * n)))] = ground;
  }
  return grid;
}

export function buildBaseSurfaceGeometry(config: SurfaceConfig, uSegs = 72, vSegs = 40, evaluator = createSurfaceEvaluator(config)) {
  const nu = Math.round(bounded(uSegs, 2, 512, 72)), nv = Math.round(bounded(vSegs, 2, 512, 40));
  const pos: number[] = [], normals: number[] = [], uv: number[] = [], index: number[] = [];
  for (const u of parameterGrid(nu, evaluator.groundUV.u)) for (const v of parameterGrid(nv, evaluator.groundUV.v)) {
    const sample = evaluator.samplePoint(u, v);
    pos.push(sample.pos.x, sample.pos.y, sample.pos.z);
    normals.push(sample.normal.x, sample.normal.y, sample.normal.z);
    uv.push(u, v);
  }
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * (nv + 1) + j, b = a + nv + 1;
    index.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geom.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geom.setIndex(index);
  geom.computeBoundingBox();
  return geom;
}
