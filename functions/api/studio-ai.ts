/**
 * Cloudflare Pages Function: POST /api/studio-ai
 *
 * 服务端安全代理 DeepSeek API，配合访问口令（STUDIO_ACCESS_CODE）与基础限流防刷。
 * 环境变量请在 Cloudflare Pages -> Settings -> Environment variables 中配置（不要加 VITE_ 前缀）：
 *   - DEEPSEEK_API_KEY      (必填，Secret) DeepSeek 平台 API Key
 *   - STUDIO_ACCESS_CODE    (必填，Secret) 访问口令，支持逗号分隔多个口令，如 CAA2026,LIANGZHU2026
 *   - DEEPSEEK_BASE_URL     (可选) 默认 https://api.deepseek.com
 *   - RATE_LIMIT_PER_MINUTE (可选) 单 IP 每分钟最大请求数，默认 15
 */

interface Env {
  DEEPSEEK_API_KEY?: string;
  STUDIO_ACCESS_CODE?: string;
  DEEPSEEK_BASE_URL?: string;
  RATE_LIMIT_PER_MINUTE?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

type Role = 'system' | 'user' | 'assistant';
interface ChatMessage {
  role: Role;
  content: string;
}

const ALLOWED_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner']);
const ALLOWED_ROLES = new Set<Role>(['system', 'user', 'assistant']);
const MAX_MESSAGES = 14;
const MAX_TOTAL_CHARS = 24000;
const MAX_TOKENS = 1800;

// Best-effort per-isolate sliding window rate limiter
const rateBuckets = new Map<string, number[]>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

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
  if (rateBuckets.size > 500) {
    for (const [key, stamps] of rateBuckets) {
      if (!stamps.some((ts) => ts > cutoff)) rateBuckets.delete(key);
    }
  }
  return true;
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

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const enabled = Boolean(context.env.DEEPSEEK_API_KEY?.trim() && context.env.STUDIO_ACCESS_CODE?.trim());
  return jsonResponse({ ok: true, serverProxyEnabled: enabled, passcodeRequired: true });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const apiKey = context.env.DEEPSEEK_API_KEY?.trim() || '';
  const configuredPasscode = context.env.STUDIO_ACCESS_CODE?.trim() || '';
  if (!apiKey || !configuredPasscode) {
    return jsonResponse(
      { error: '服务端尚未完整配置 DEEPSEEK_API_KEY 或 STUDIO_ACCESS_CODE，暂无法使用口令模式。' },
      503,
    );
  }

  const providedPasscode = context.request.headers.get('X-Studio-Passcode') || '';
  if (!providedPasscode.trim()) {
    return jsonResponse({ error: '请先在右上角「DeepSeek 设置」中填写课程访问口令。' }, 401);
  }
  if (!verifyPasscode(providedPasscode, configuredPasscode)) {
    return jsonResponse({ error: '访问口令不正确，请向授课老师确认最新口令。' }, 401);
  }

  const ip =
    context.request.headers.get('CF-Connecting-IP') ||
    context.request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown';
  const parsedLimit = Number.parseInt(context.env.RATE_LIMIT_PER_MINUTE || '15', 10);
  const limitPerMinute = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 15;
  if (!checkRateLimit(ip, limitPerMinute)) {
    return jsonResponse({ error: '请求过于频繁，请稍等片刻再试。' }, 429);
  }

  let payload: { model?: unknown; messages?: unknown };
  try {
    payload = (await context.request.json()) as { model?: unknown; messages?: unknown };
  } catch {
    return jsonResponse({ error: '请求体不是有效的 JSON。' }, 400);
  }

  const model = typeof payload.model === 'string' && ALLOWED_MODELS.has(payload.model) ? payload.model : 'deepseek-chat';
  const messages = validateMessages(payload.messages);
  if (!messages) {
    return jsonResponse({ error: '对话内容为空或超出允许长度。' }, 400);
  }

  const base = (context.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '');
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
      const status = upstream.status === 429 ? 429 : 502;
      return jsonResponse(
        { error: `DeepSeek 上游返回异常（HTTP ${upstream.status}），请稍后重试或检查账户余额。` },
        status,
      );
    }

    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return jsonResponse({ error: isTimeout ? 'DeepSeek 响应超时，请稍后重试。' : '无法连接到 DeepSeek 服务。' }, 504);
  } finally {
    clearTimeout(timer);
  }
}
