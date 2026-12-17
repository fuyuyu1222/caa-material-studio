import type { UnitModelTools } from '../components/UnitModelStage';
import type { KerfTools } from '../components/KerfStage';
import type { StudioPhase } from '../xr/types';
import type {
  AgentMessage,
  DeepPartial,
  DeepSeekSettings,
  DesignSnapshot,
  DesignState,
  DesignVariantProposal,
  PipelineOutput,
  ViewportOptions,
} from './design';

export interface TopInstrumentBarProps {
  onImportModel: () => void;
  importedTitle?: string;
  activePhase: StudioPhase;
  onChangePhase: (phase: StudioPhase) => void;
  state: DesignState;
  output: PipelineOutput;
  deepseekSettings: DeepSeekSettings;
  onSelectRecipe: (recipe: DesignState) => void;
  onOpenDeepSeekSettings: () => void;
  onOpenBlueprint: () => void;
  onExportDXF: () => void;
  onExportSVG: () => void;
  onExportAI: () => void;
  onExportGLB: () => void;
  onExportXRJson: () => void;
  isExportingGLB: boolean;
}

export interface OrigamiSnapOptionsProps {
  origamiSnapOptions: { rollDeg: number; tiltDeg: number };
  onChangeOrigamiSnapOptions: (options: OrigamiSnapOptionsProps['origamiSnapOptions']) => void;
}

export interface LeftControlRackProps extends OrigamiSnapOptionsProps {
  kerfTools: KerfTools;
  unitTools: UnitModelTools;
  state: DesignState;
  output: PipelineOutput;
  viewport: ViewportOptions;
  onPatchState: (patch: DeepPartial<DesignState>) => void;
  onUpdateControlPoint: (id: string, offset: { dx: number; dy: number; dz: number }) => void;
  onResetControlPoints: () => void;
  onChangeViewport: (next: Partial<ViewportOptions>) => void;
  onOpenBlueprint: () => void;
}

export interface Viewport3DProps extends OrigamiSnapOptionsProps {
  kerfTools: KerfTools;
  unitTools: UnitModelTools;
  state: DesignState;
  output: PipelineOutput;
  viewport: ViewportOptions;
  onPatchState: (patch: DeepPartial<DesignState>) => void;
  onChangeViewport: (next: Partial<ViewportOptions>) => void;
  onUpdateControlPoint: (id: string, offset: { dx: number; dy: number; dz: number }) => void;
  onResetControlPoints: () => void;
}

export interface RightAgentDeckProps {
  state: DesignState;
  output: PipelineOutput;
  messages: AgentMessage[];
  isThinking: boolean;
  deepseekSettings: DeepSeekSettings;
  snapshots: DesignSnapshot[];
  onSendMessage: (prompt: string) => void;
  onApplyVariant: (variant: DesignVariantProposal) => void;
  onSaveSnapshot: () => void;
  onRestoreSnapshot: (snapshot: DesignSnapshot) => void;
  onDeleteSnapshot: (id: string) => void;
  onOpenDeepSeekSettings: () => void;
}

export interface BlueprintModalProps {
  open: boolean;
  state: DesignState;
  output: PipelineOutput;
  onPatchState?: (patch: DeepPartial<DesignState>) => void;
  onClose: () => void;
  onExportDXF: (sheetIndex: number) => void;
  onExportSVG: (sheetIndex: number) => void;
  onExportAI: (sheetIndex: number) => void;
}

export interface DeepSeekModalProps {
  open: boolean;
  settings: DeepSeekSettings;
  onSave: (settings: DeepSeekSettings) => void;
  onClose: () => void;
}
