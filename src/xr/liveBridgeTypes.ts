import type { DesignState, MaterialId } from '../types/design';
import type { XRAnchorTransform, XRDeskSurface, XROverlayStyle, XRPartTransform, XRToolMode } from './types';

export type XRLiveRole = 'host' | 'headset';
export type XRLiveViewMirrorMode = 'off' | 'first-person' | 'third-person';

export interface XRLiveControllerPose {
  hand: 'left' | 'right';
  connected: boolean;
  origin: [number, number, number];
  direction: [number, number, number];
  quaternion: [number, number, number, number];
  rayLength: number;
  triggerPressed: boolean;
  gripPressed: boolean;
  hoveredLabel?: string;
  grabbedPartId?: string | null;
}

export interface XRLiveTelemetry {
  room: string;
  clientId: string;
  timestamp: number;
  immersive: boolean;
  headPosition: [number, number, number];
  headQuaternion: [number, number, number, number];
  leftHand?: XRLiveControllerPose;
  rightHand?: XRLiveControllerPose;
  anchor?: XRAnchorTransform;
  desk?: XRDeskSurface;
  partTransforms?: Record<string, XRPartTransform>;
  toolMode?: XRToolMode;
  showControlPoints?: boolean;
  panelTab?: string;
  currentStep?: number;
  explodedFactor?: number;
  overlayStyle?: XROverlayStyle;
  lastAction?: string;
}

export interface XRLiveRoomModelState {
  room: string;
  rev: number;
  updatedAt: number;
  source: XRLiveRole;
  clientId: string;
  title: string;
  checkedPartIds?: string[];
  designState?: DesignState;
  foldPlaying?: boolean;
  materialOverride?: MaterialId | null;
  overlayStyle?: XROverlayStyle;
  currentStep?: number;
  explodedFactor?: number;
  animateInsertion?: boolean;
  enableDeskPhysics?: boolean;
  toolMode?: XRToolMode;
  showControlPoints?: boolean;
  anchor?: XRAnchorTransform;
  desk?: XRDeskSurface;
  partTransforms?: Record<string, XRPartTransform>;
  importedAsset?: {
    assetId: string;
    hasGlb: boolean;
    hasJson: boolean;
    glbName?: string;
    jsonName?: string;
    updatedAt: number;
  } | null;
}

export interface XRLivePresence {
  hostConnected: boolean;
  headsetConnected: boolean;
  lastHeadsetSeenAt: number | null;
}

export interface PicoUsbDevice {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  isPico: boolean;
}

export interface PicoBridgeStatus extends XRLivePresence {
  bridgeAvailable: boolean;
  adbFound: boolean;
  adbPath?: string;
  port: number;
  lanUrls: string[];
  devices: PicoUsbDevice[];
  activeRoom: string;
  lastStateRev: number;
}

export interface PicoLaunchResult {
  ok: boolean;
  serial?: string;
  url?: string;
  reversed?: boolean;
  permissionsGranted?: boolean;
  launched?: boolean;
  error?: string;
  detail?: string;
}
