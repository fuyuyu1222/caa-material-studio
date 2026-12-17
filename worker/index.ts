import { onRequestGet, onRequestPost } from '../functions/api/studio-ai';

interface WorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DEEPSEEK_API_KEY?: string;
  STUDIO_ACCESS_CODE?: string;
  DEEPSEEK_BASE_URL?: string;
  RATE_LIMIT_PER_MINUTE?: string;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }

    if (url.pathname === '/api/studio-ai') {
      if (request.method === 'GET') {
        return onRequestGet({ request, env });
      }
      if (request.method === 'POST') {
        return onRequestPost({ request, env });
      }
      return new Response(JSON.stringify({ error: '仅支持 GET / POST 请求。' }), {
        status: 405,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
