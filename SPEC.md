# CAA Material Exploration AI Studio — Architecture & Engineering Spec

## 1. Mission & Course Context
Built for China Academy of Art (School of Industrial Design × School of Intermedia Art) Workshop:
**"材料探索：参数化设计与沉浸式交互体验" (Material Exploration: Parametric Design & Immersive Interaction)**

Core pedagogical workflow (Phase 1):
1. **Surface Composition (曲面构成)**: Students pick or sculpt a 3D parametric parent surface (Möbius Strip, Torus / Toroidal Arch, Hyperbolic Paraboloid Saddle, Twisted Wave Vault, or AI Harmonic Shell), or ask the DeepSeek AI Agent in natural language to sculpt it.
2. **Sheet Material & 3 Structural Modules (三大片材模块布局)**: On top of the SAME parent surface, students seamlessly switch and tune three fabricable sheet-material structural languages:
   - `kirigami` (**切割折叠 / Kirigami Origami**): Developable pleated/origami strips discretizing the surface, with kirigami aperture cutouts, fold progress slider (`0..1`), and true-edge-length 2D unfolded strips with cut (red), score/fold (blue), and fold-angle/part-ID engraving (green).
   - `interlocking` (**开槽互锁 / Planar Waffle Ribs**): True planar cross-section ribs along X and Z axes sliced from the parent surface, with automatic mating half-lap notch slots whose exact width is `material.thickness + interlocking.kerfTolerance`, optional circular lightening holes, and engraved `A1..An` / `B1..Bm` identifiers.
   - `weaving` (**条带编织 / Bending-Active Strip Weaving**): Geodesic/UV or ±45° bias over-under interlaced strips following the surface curvature (`plain` / `twill` / `bias`), with rivet/pin holes at every crossing, flattened by true 3D arc-length into 2D laser-cut strips with exact hole spacing and crossing labels.
3. **Self-Standing Stability & Craft Feedback (站立承重评估与工艺提醒)**: Real-time bounding box (mm), weight estimate (g), Center of Mass (CoM), ground contact convex hull on `y = 0`, stability margin & verdict (`stable` / `marginal` / `unstable`), and material-specific fabrication warnings (bend radius, wood grain cracking, metal springback, thin rib necking).
4. **Laser Cutting & XR Export (制造与跨端输出)**:
   - Automatic 2D shelf/skyline bin-packing onto the chosen laser bed (`bedWidth × bedHeight` mm) with overflow detection.
   - 1:1 millimeter-accurate **DXF** (`CUT` red=1, `SCORE` blue=5, `ENGRAVE` green=3) and **SVG** export.
   - 3D **GLB** export (via Three.js `GLTFExporter`) + **XR Assembly JSON** (`assemblySteps`, part centroids, material metadata, scale in meters for Phase 2 PICO/Rokid MR overlay).
5. **DeepSeek AI Agent**: OpenAI-compatible DeepSeek integration (`deepseek-chat` & `deepseek-reasoner`), works via dev proxy `/api/deepseek` in `npm run dev` AND direct `https://api.deepseek.com/v1/chat/completions` in static builds, with graceful offline rule-based fallback so classroom demos never stall.

## 2. Visual Direction — Style A (Poster-Aligned Swiss Minimalist Experimental White)
- **Canvas & Surfaces**: Warm gallery paper background (`#F6F6F4`), crisp white cards (`#FFFFFF`), subtle stone hover/surface (`#EFEFEC`), 1px ultra-thin architectural hairline borders (`#E2E2DE`).
- **Accents**: Electric Cobalt Blue (`#2546F0`, soft tint `#EEF1FE`) for active module/surface tabs, primary CTA buttons, precision slider thumbs, and translucent parent-surface wireframe overlay; deep ink black (`#111111`) for bold bilingual display headers; semantic fabrication colors strictly reserved for laser layers & standing status (`#DC2626` Cut Red, `#2563EB` Score Blue, `#15803D` Engrave / Stable Green).
- **Typography**: Bold high-contrast bilingual title bar (`材料探索 / MATERIAL STUDIO`), clean Swiss grotesk hierarchy, tabular monospace (`font-mono`) for millimeter, gram, fold-angle, and slot-clearance readouts.
- **Layout Rhythm**: Clean 3-column studio grid separated by 1px hairlines, plus a slender vertical tool-rail along the viewport edge for quick 3D overlay toggles (Parent Wireframe, Stability Ring, Wireframe Compare, Explode, Assembly Step, Camera Reset).
- **3D Studio Stage**: Bright seamless architectural paper studio (`#F7F7F5`) with fine millimeter perspective grid, soft contact shadows, crisp studio key+fill lighting so brushed aluminum, brass, stainless steel, birch/walnut grain, and acrylic read cleanly on classroom projectors.
- **2D Laser Preview**: Crisp white architectural blueprint card in the lower-left sidebar displaying red cut paths, blue fold/score lines, and green part labels (clicking opens the full-screen Blueprint Inspector modal).

## 3. Strict Module & File Architecture
All code lives inside `material-studio/src/`:
- `src/types/design.ts` — ALREADY CREATED, DO NOT BREAK existing exported interfaces (you may add strictly backward-compatible optional fields if genuinely needed).
- `src/data/presets.ts` — Material presets (`MATERIAL_PRESETS`), Surface presets (`SURFACE_PRESETS`), default `DesignState` (`DEFAULT_DESIGN_STATE`), quick classroom starter recipes (`WORKSHOP_RECIPES`).
- `src/engine/surfaces.ts` — Parametric surface evaluator `evaluateSurface(config, u, v)` returning `{ pos, normal, du, dv }`, ground-alignment transform so `minY = 0` cleanly, and `buildBaseSurfaceGeometry(config)`. Must support all 5 `SurfaceType`: `mobius`, `torus`, `saddle`, `waveVault`, `aiShell`.
- `src/engine/kirigami.ts` — Generates 3D pleated/cutout strip meshes AND exact true-edge-length unfolded `LaserPart2D[]` (each strip unfolded quad-by-quad in 2D using actual 3D edge lengths & diagonals so it folds back accurately; includes kirigami diamond/slot cutouts, blue crease score lines, fold angle annotations, optional glue tabs).
- `src/engine/interlocking.ts` — Generates true planar X-slice and Z-slice waffle ribs by intersecting/sampling the surface height/thickness profile along fixed X and Z planes, building 3D extruded planar meshes with real notched slots, and matching 2D `LaserPart2D[]` polygons with slot width `thickness + kerfTolerance` and optional lightening holes. Every rib MUST be planar and non-degenerate.
- `src/engine/weaving.ts` — Generates over-under interlaced strips along the surface (`plain`, `twill`, `bias` ±45°), with 3D thickened ribbon geometry + rivet pin markers at intersections, and true 3D arc-length flattened `LaserPart2D[]` strips with circular rivet holes (`rivetDiameter`) at exact cumulative arc-length positions and crossing labels.
- `src/engine/stability.ts` — Computes `StabilityMetrics` from 3D part geometries + material density/thickness: exact bounding box, volume/mass estimate, weighted CoM, 2D ground contact convex hull (Graham scan / monotone chain for vertices near `y <= groundTolerance`), signed distance from CoM `(x,z)` to hull boundary (`stabilityMarginMm`), standing verdict, and material-aware craft warnings.
- `src/engine/nesting.ts` — 2D bin-packing (`nestLaserParts(parts2D, bedWidth, bedHeight, spacingMm)`) using shelf/guillotine packing with optional 90° rotation, multi-sheet support, utilization ratio, and overflow part list.
- `src/engine/pipeline.ts` — Master `runDesignPipeline(state: DesignState): PipelineOutput` that runs surface + selected module + nesting + stability + assemblySteps cleanly, with defensive guards against NaN or empty geometry.
- `src/exporters/dxf.ts` — Generates valid AutoCAD R12/R2000 ASCII DXF in millimeters with layers `CUT` (color 1 red), `SCORE` (color 5 blue), `ENGRAVE` (color 3 green). Closed `LWPOLYLINE`/`POLYLINE`, `LINE`, `CIRCLE`, `TEXT`.
- `src/exporters/svg.ts` — Generates valid 1:1 mm SVG (`width="...mm" height="...mm" viewBox="0 0 W H"`) with `<g id="CUT">`, `<g id="SCORE">`, `<g id="ENGRAVE">` and red/blue/green strokes (`0.2mm`).
- `src/exporters/xrExport.ts` — Exports 3D scene as binary `.glb` using `three/examples/jsm/exporters/GLTFExporter.js` (scaled to meters: `0.001`) AND downloads XR Assembly Manifest `.json` (containing `DesignState`, `assemblySteps`, `stability`, `partMeta` for Phase 2 PICO/Rokid).
- `src/ai/deepseek.ts` — DeepSeek AI Agent client + robust local offline Chinese/English intent parser fallback. Supports returning: natural Chinese explanation, craft advice bullets, a direct `patch: DeepPartial<DesignState>` applied immediately, AND optional 2–3 `variants: DesignVariantProposal[]` comparison cards.
- `src/components/`:
  - `TopInstrumentBar.tsx` — Header with CAA Material Studio branding, project title, quick recipe selector, DeepSeek status LED & settings button, and export buttons (DXF, SVG, GLB, XR JSON).
  - `LeftControlRack.tsx` — Structured 3-tab/stacked instrument rack: (1) 曲面构成 Surface Selector & Sculpt Faders, (2) 三大片材模块 Module Selector & Parametric Faders, (3) 材料与板幅 Material Swatches & Laser Bed Settings, plus compact OLED **2D 激光展开实时蓝图** preview (clickable to open full-screen 2D Blueprint Inspector modal).
  - `Viewport3D.tsx` — R3F Canvas in bright studio lighting, technical millimeter cutting-mat floor, PBR material shading, optional translucent parent surface overlay, wireframe compare mode, CoM & ground support hull visualization, explode slider, and step-by-step assembly scrubber (`Step 1..N`).
  - `RightAgentDeck.tsx` — DeepSeek AI Co-Creation Chat, one-click Chinese design prompt chips (surface sculpting, module switching, stability fixing, 3-variant comparison), interactive variant proposal cards, craft mentor alerts, and **Design Snapshots Gallery (版本快照对比)** with save/restore/delete.
  - `BlueprintModal.tsx` — Expanded interactive 2D Laser Blueprint viewer with sheet switcher, layer toggles (Cut/Score/Engrave), part inspector, and direct SVG/DXF download.
  - `DeepSeekModal.tsx` — Settings modal for DeepSeek API Key, Base URL, Model (`deepseek-chat` / `deepseek-reasoner`), connection test button, and clear note that offline fallback always works without a key.
- `src/App.tsx` & `src/main.tsx` — Full state orchestration, snapshot persistence (`localStorage`), undo/reset, responsive 3-column hardware layout.

## 4. Non-Negotiable Acceptance Gates
1. `npx tsc --noEmit` and `npm run build` MUST pass with 0 errors.
2. Every combination of `5 surfaces × 3 modules = 15 combinations` MUST produce:
   - Non-empty 3D geometries with zero `NaN` vertex coordinates, resting cleanly near `y = 0`.
   - Non-empty 2D `LaserPart2D` parts with positive width/height, closed polygons, and valid nesting.
   - Valid DXF & SVG output strings with `CUT`, `SCORE`, `ENGRAVE` layers.
3. No runtime console errors in browser, smooth orbit/slider interaction, and clear Braun/TE industrial instrument visual polish.
