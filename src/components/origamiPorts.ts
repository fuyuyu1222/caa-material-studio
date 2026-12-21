import type { OrigamiConfig, OrigamiConnectionPort, OrigamiPortAnchor3D } from '../types/design';

export function portTargetKey(port: Pick<OrigamiConnectionPort, 'kind' | 'targetIndex'>) {
  return `${port.kind}:${port.targetIndex}`;
}

export function portDefinition({ portId: id, kind, targetIndex, label }: OrigamiPortAnchor3D): OrigamiConnectionPort {
  return { id, kind, targetIndex, label };
}

export function toggleOrigamiPort(config: OrigamiConfig, activePorts: OrigamiPortAnchor3D[], candidate: OrigamiPortAnchor3D) {
  const ports = config.connectionPorts ?? activePorts.map(portDefinition);
  const matches = (p: OrigamiConnectionPort) => portTargetKey(p) === portTargetKey(candidate);
  if (ports.some(matches)) return ports.filter(p => !matches(p));
  // Keep the identity tied to the facet/vertex when it is reselected after editing.
  let id = candidate.kind + '-' + candidate.targetIndex;
  const used = new Set(ports.map(p => p.id));
  for (let n = 1; used.has(id); n++) id = 'P' + n;
  return [...ports, { ...portDefinition(candidate), id }];
}
