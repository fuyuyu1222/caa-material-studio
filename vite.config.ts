import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { picoBridgePlugin } from './server/picoBridgePlugin';

function localStudioAiProxy(env: Record<string, string>): Plugin {
  return {
    name: 'local-studio-ai-proxy',
    configureServer(server) {
      server.middlewares.use('/api/studio-ai', async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');

        const apiKey = (env.DEEPSEEK_API_KEY || '').trim();
        const configuredPasscode = (env.STUDIO_ACCESS_CODE || '').trim();

        if (req.method === 'GET') {
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, serverProxyEnabled: Boolean(apiKey && configuredPasscode), passcodeRequired: true }));
          return;
        }
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: '仅支持 POST 请求。' }));
          return;
        }
        if (!apiKey || !configuredPasscode) {
          res.statusCode = 503;
          res.end(JSON.stringify({ error: '本地 .env.local 尚未配置 DEEPSEEK_API_KEY 与 STUDIO_ACCESS_CODE。' }));
          return;
        }

        const headerCode = String(req.headers['x-studio-passcode'] || '').trim();
        const allowed = configuredPasscode.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
        if (!headerCode || !allowed.includes(headerCode)) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: '访问口令不正确，请检查 .env.local 中的 STUDIO_ACCESS_CODE。' }));
          return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        let payload: { model?: string; messages?: unknown[] };
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: '请求体不是有效的 JSON。' }));
          return;
        }

        const model = payload.model === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat';
        const base = (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
        const endpoint = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;

        try {
          const upstream = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: payload.messages,
              response_format: { type: 'json_object' },
              stream: false,
              max_tokens: 1800,
            }),
          });
          const text = await upstream.text();
          if (!upstream.ok) {
            res.statusCode = upstream.status === 429 ? 429 : 502;
            res.end(JSON.stringify({ error: `DeepSeek 上游返回异常（HTTP ${upstream.status}）。` }));
            return;
          }
          res.statusCode = 200;
          res.end(text);
        } catch {
          res.statusCode = 504;
          res.end(JSON.stringify({ error: '无法连接到 DeepSeek 服务。' }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    base: './',
    plugins: [react(), localStudioAiProxy(env), picoBridgePlugin()],
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api/deepseek': {
          target: 'https://api.deepseek.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/deepseek/, ''),
        },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
  };
});
