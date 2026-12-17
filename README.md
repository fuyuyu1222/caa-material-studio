# 材料探索 / MATERIAL STUDIO · 中国美术学院工作坊

面向「**材料探索：参数化设计与沉浸式交互体验**」（中国美术学院工业设计学院 × 跨媒体艺术学院）的一体化参数化曲面、工业片材结构、激光切割制图与 DeepSeek AI 共创工作台。

## 核心工作流

1. **曲面构成（Surface Composition）**：内置 5 类参数化母体曲面（莫比乌斯折带、环面拱门、双曲鞍壳、潮汐波拱、谐波螺亭），支持滑块雕塑或自然语言向 DeepSeek 智能体生成。
2. **三大工业片材模块（Sheet Modules）**：
   - **切割折叠（Kirigami）**：真实三维边长刚体展开、镂空切孔、折脊深浅、0%–100% 折展预演、搭接耳与折角标注。
   - **开槽互锁（Waffle）**：真实平面 X/Z 肋片切片、按 `板厚 + 切缝公差` 自动计算半搭接槽口、可选减重孔与编号雕刻。
   - **条带编织（Weaving）**：平纹 / 斜纹 / 45° 斜编上下穿插、三维铆钉定位、按真实三维弧长展直并精准冲孔。
3. **站立与承重实时校验**：实时计算边界尺寸、预估克重、质心投影（CoM）与着地支撑凸包，给出稳定余量与针对金属/木板/亚克力的激光工艺提醒。
4. **制造与 XR 输出**：
   - **1:1 毫米激光图纸**支持 DXF、SVG 和 Adobe Illustrator（.ai）。顶部按钮导出第一张板，在「切割图纸」中可选择其他板。AI 画板与激光板幅等大，`CUT`（红）保留切割路径，`SCORE`（蓝）保留刻痕，`ENGRAVE`（绿）的文字转为矢量轮廓。
   - **GLB（1:1 米制）+ XR Assembly JSON**：为第二阶段提供标准化资产包。
5. **Phase 2 · 象山 XR 虚实辅助搭建（顶部一键切换，针对工作坊硬件深度适配）**：
   - **PICO 4 Ultra（PICO 浏览器 WebXR `immersive-ar`）**：双 32MP 彩色 VST 实景透视 1:1 叠加、桌面 Hit-Test 锚定、内置立体可见的 **3D 空间 HUD 信息板**（绕开 PICO 浏览器不渲染 HTML `dom-overlay` 的限制），以及完整 **6DoF 双手柄操控**（左摇杆前后左右平移、右摇杆偏航旋转/升降、握持键直接抓取移动、右手 A/左手 X 切步、B 开关插接动效、Y 切换爆炸预演；需 HTTPS 或 ADB 转发 `localhost`）。
   - **Rokid Max 2（RA301 光学透视 AR 眼镜）**：针对 Birdbath Micro-OLED 光学结构定制 **纯黑（`#000000`）100% 透明底色** 与高亮发光荧光蓝线条（摘下遮光罩直接透视现实桌面），内置 **2D 透视 / Half-SBS（镜腿亮度键 2s）/ Full-SBS（亮度键 8s）** 真双目立体分屏渲染、53–75 mm 瞳距（IPD）与聚散距离微调、纯净全屏投射模式，以及完整键盘/Station 2 快捷键（`←/→` 切步、`Space` 动效、`F` 全屏、`H` 纯净模式、`WASD/QE` 微调锚点）。
   - **桌面 MR 模拟 + 手机/iPad 摄像头 AR**：支持电脑端 1:1 模拟与手机后置镜头实景叠影（含画面冻结与前后镜头切换）。
   - **实时互通与外部导入**。可直接同步 Phase 1 当前方案，也可拖入独立模型或工作台的 GLB 与 XR JSON 资产包。普通分享二维码只包含设计参数。要传输外部模型和操作进度，请使用本地 PICO 桥接服务。
   - **分步虚实引导**：支持全景总览 / 分步（Step 1..N）/ 单件聚焦高亮、插接方向导引箭头与滑入动效、原生 3D Sprite 零件编号标牌、零件已装勾选进度、全息透视 / 线框校准 / 标准实体切换、1:1 着地轮廓标尺及 X/Y/Z/Yaw 毫米级台面校准。

---

## 虚拟拆装

点击顶部「导入模型」或直接把文件拖入页面。没有模型时，点击「试拆台灯 · 7 件」。导入只替换 XR 主模型，Phase 1 参数保持不变。

| 文件 | 识别方式 | 单位和默认朝向 |
| --- | --- | --- |
| STEP / STP | 保留 OCCT 解析出的各个实体、装配位置和可用名称 | 按文件单位转换成毫米，Z 向上 |
| GLB / glTF | 按场景中的网格对象和实例拆装，保留父级变换。外置 BIN 需一同选取 | 米，Y 向上 |
| OBJ | 按对象或组识别 | 默认毫米，Y 向上 |
| STL | 单文件可识别互不相连的网格。多文件默认每份一件 | 默认毫米，Z 向上 |
| XR JSON | 搭配对应的 GLB 恢复步骤清单。内含设计参数时也可单独重建 | 沿用工作台的装配清单 |

选择文件前可以调整 OBJ / STL 单位和 STEP / OBJ / STL 朝向。多份 STL 需要共用同一装配坐标原点。如果分别以各自中心导出，原来的相对位置就无法还原。

「自动识别」先读取已有对象，只有单一网格且没有零件编号时才尝试按连通性拆分。「按独立网格」会检查每个对象，可能分出装饰碎片。「保留原对象」适合由多块网格构成的单个零件。融合成连续实体的物体需要在源文件中先分件。导入用于静态几何拆装，保留可用基础色，未还原贴图、骨骼、运动副或 CAD 约束。单次选择上限为 100 MB，直接导入的网格上限为 120 万面、512 件。

1. 拖动零件取下，或在清单点「取下」。点「全部拆开」将各件分列在原位两侧。拖空白处转动视角，滚轮缩放，左右方向键选件。
2. 把零件移回对应的蓝色虚影，变绿时松手磁吸就位。也可以在清单中单独装回或点「全部装回」。进度按实际位置和姿态计算。吸附目标来自导入时的装配位置，未做工序或碰撞可行性验证。
3. PICO 空间面板的「操作」页提供全拆、全装和单件操作。独立模型下 A / X 选件，B 取下或装回选中件，Y 全部拆开。启用本地自动同步后，浏览器会把转换后的 GLB 和零件位姿发到本地桥接房间。GLB 与清单合计需小于 45 MB。
4. 「导出装配 GLB」保存原位装好的独立零件，不保存本次临时摆放或材质预览。切回 Phase 1 或刷新页面会退出当前装配。

运行 `node scripts/smoke-xr-assembly.mjs` 检查导入、拆装布局、磁吸和 GLB 往返。运行 `node scripts/build-assembly-offline.mjs` 在上一级的 output 目录生成「材料探索_虚拟拆装.html」。双击文件可离线试拆和导入，USB / 局域网同步需要运行本地服务。

## 一、长期线上部署（GitHub + Cloudflare Pages / Vercel，口令防刷）

项目已内置服务端安全代理接口 `/api/studio-ai`（同时兼容 Cloudflare Pages `functions/api/studio-ai.ts` 与 Vercel `api/studio-ai.ts`）：
- **API Key 仅保存在服务器环境变量**，不会打包进前端代码。
- **访问口令校验 + 单 IP 频率限制 + 单次 Token 上限**，防止额度被盗刷。
- 学生打开网页后，只需点击右上角 `DeepSeek · 离线` → 输入老师给的**课程访问口令**即可使用；不填口令也能完整使用离线规则引擎。

### 推荐部署步骤（Cloudflare Pages，免费且国内访问更稳）
1. 将本目录（`material-studio/`）推送到一个独立的 GitHub 仓库（`.gitignore` 已自动排除 `node_modules/`、`dist/` 与 `.env.local`）。
2. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**，选择你的仓库。
3. 构建配置填写：
   - **Framework preset**: `Vite`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. 进入项目的 **Settings → Variables and Secrets**，添加以下环境变量（类型选 **Secret**）：
   - `DEEPSEEK_API_KEY`：你的 DeepSeek API Key（`sk-...`）
   - `STUDIO_ACCESS_CODE`：自定义访问口令，支持英文逗号分隔多个口令（例如 `CAA2026,LIANGZHU2026`），每期课程可直接在这里更换口令，无需改代码。
   - `RATE_LIMIT_PER_MINUTE`（可选）：单 IP 每分钟上限，默认 `15`。
5. 重新触发一次部署（Retry deployment），完成后即可长期使用；强烈建议同时在 DeepSeek 控制台设置**月度消费上限**，并按需绑定自定义域名。

> 如部署到 **Vercel**，步骤完全相同：导入 GitHub 仓库后，在 **Settings → Environment Variables** 配置 `DEEPSEEK_API_KEY` 与 `STUDIO_ACCESS_CODE` 即可自动启用 `/api/studio-ai`。

---

## 二、本地开发与课堂局域网启动

```bash
cd material-studio
npm install        # 首次运行需要，已安装可跳过
npm run dev
```

启动后终端会打印本机与局域网地址：
- 本机访问：`http://localhost:5173`
- 学生同 Wi-Fi 访问：`http://<老师电脑局域网IP>:5173`

### 本地测试口令代理模式
复制 `.env.example` 为 `.env.local`，填写 `DEEPSEEK_API_KEY` 与 `STUDIO_ACCESS_CODE` 后重启 `npm run dev`，即可在本地直接用「课程口令」测试 `/api/studio-ai`。
