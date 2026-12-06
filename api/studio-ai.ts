/**
 * Vercel Serverless Function: POST /api/studio-ai
 *
 * 与 Cloudflare Pages Function 行为完全一致，便于无缝部署到 Vercel。
 * 环境变量请在 Vercel -> Project Settings -> Environment Variables 中配置：
 *   - DEEPSEEK_API_KEY      (必填) DeepSeek API Key
 *   - STUDIO_ACCESS_CODE    (必填) 访问口令，支持逗号分隔多个口令
 *   - DEEPSEEK_BASE_URL     (可选) 默认 https://api.deepseek.com
 *   - RATE_LIMIT_PER_MINUTE (可选) 单 IP 每分钟最大请求数，默认 15
 */

type Role = 'system' | 'user' | 'assistant';
interface ChatMessage {
  role: Role;
  content: string;
}

interface NodeReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface NodeRes {
  status: (code: number) => NodeRes;
  setHeader: (name: string, value: string) => void;
  json: (data: unknown) => void;
  send: (body: string) => void;
}

const ALLOWED_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner']);
const ALLOWED_ROLES = new Set<Role>(['system', 'user', 'assistant']);
const MAX_MESSAGES = 14;
const MAX_TOTAL_CHARS = 24000;
const MAX_TOKENS = 1800;

const rateBuckets = new Map<string, number[]>();

function timingSafeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function verifyPasscode(provided: string, configuredRaw: string): boolean {
  const candidate = provided.trim();
  if (!candidate) return false;
  const allowedCodes = configuredRaw
    .split(/[,;\n]+/)
    .map((code) => code.trim())
    .filter(Boolean);
  return allowedCodes.some((code) => timingSafeEqual(candidate, code));
}

function checkRateLimit(ip: string, limitPerMinute: number): boolean {
  const now = Date.now();
  const cutoff = now - 60_000;
  const recent = (rateBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= limitPerMinute) {
    rateBuckets.set(ip, recent);
    return false;
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  return true;
}

function headerValue(headers: NodeReq['headers'], name: string): string {
  const raw = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(raw)) return raw[0] || '';
  return raw || '';
}

function validateMessages(raw: unknown): ChatMessage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_MESSAGES) return null;
  const messages: ChatMessage[] = [];
  let totalChars = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (typeof role !== 'string' || !ALLOWED_ROLES.has(role as Role)) return null;
    if (typeof content !== 'string' || !content.trim()) return null;
    totalChars += content.length;
    if (totalChars > MAX_TOTAL_CHARS) return null;
    messages.push({ role: role as Role, content });
  }
  return messages;
}

export default async function handler(req: NodeReq, res: NodeRes): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim() || '';
  const configuredPasscode = process.env.STUDIO_ACCESS_CODE?.trim() || '';

  if (req.method === 'GET') {
    res.status(200).json({
      ok: true,
      serverProxyEnabled: Boolean(apiKey && configuredPasscode),
      passcodeRequired: true,
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: '仅支持 POST 请求。' });
    return;
  }

  if (!apiKey || !configuredPasscode) {
    res.status(503).json({
      error: '服务端尚未完整配置 DEEPSEEK_API_KEY 或 STUDIO_ACCESS_CODE，暂无法使用口令模式。',
    });
    return;
  }

  const providedPasscode = headerValue(req.headers, 'x-studio-passcode');
  if (!providedPasscode.trim()) {
    res.status(401).json({ error: '请先在右上角「DeepSeek 设置」中填写课程访问口令。' });
    return;
  }
  if (!verifyPasscode(providedPasscode, configuredPasscode)) {
    res.status(401).json({ error: '访问口令不正确，请向授课老师确认最新口令。' });
    return;
  }

  const ip = headerValue(req.headers, 'x-forwarded-for').split(',')[0]?.trim() || 'unknown';
  const parsedLimit = Number.parseInt(process.env.RATE_LIMIT_PER_MINUTE || '15', 10);
  const limitPerMinute = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 15;
  if (!checkRateLimit(ip, limitPerMinute)) {
    res.status(429).json({ error: '请求过于频繁，请稍等片刻再试。' });
    return;
  }

  let payload: { model?: unknown; messages?: unknown };
  try {
    payload = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body || {}) as { model?: unknown; messages?: unknown });
  } catch {
    res.status(400).json({ error: '请求体不是有效的 JSON。' });
    return;
  }

  const model = typeof payload.model === 'string' && ALLOWED_MODELS.has(payload.model) ? payload.model : 'deepseek-chat';
  const messages = validateMessages(payload.messages);
  if (!messages) {
    res.status(400).json({ error: '对话内容为空或超出允许长度。' });
    return;
  }

  const base = (process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '');
  const endpoint = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28_000);
  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        response_format: { type: 'json_object' },
        stream: false,
        max_tokens: MAX_TOKENS,
      }),
    });

    const text = await upstream.text();
    if (!upstream.ok) {
      res.status(upstream.status === 429 ? 429 : 502).json({
        error: `DeepSeek 上游返回异常（HTTP ${upstream.status}），请稍后重试或检查账户余额。`,
      });
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(text);
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    res.status(504).json({
      error: isTimeout ? 'DeepSeek 响应超时，请稍后重试。' : '无法连接到 DeepSeek 服务。',
    });
  } finally {
    clearTimeout(timer);
  }
}
