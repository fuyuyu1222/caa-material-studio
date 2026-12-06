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
   - **1:1 毫米级 DXF & SVG**：自动按 `CUT`（红）、`SCORE`（蓝）、`ENGRAVE`（绿）分层分色并按激光板幅（600×400 / 900×600 / 1200×900 mm）自动排料。
   - **GLB（1:1 米制）+ XR Assembly JSON**：直接为第二阶段象山校区 PICO / Rokid 虚实辅助搭建与重合对比提供标准化资产包。

---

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
