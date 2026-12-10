import type { AuthContext, Env } from '../types.ts';

export interface RouteContext {
  request: Request;
  env: Env;
  url: URL;
  params: Record<string, string>;
  auth: AuthContext | null;
}

export type Handler = (ctx: RouteContext) => Promise<Response> | Response;

interface RouteDef {
  method: string;
  regex: RegExp;
  keys: string[];
  handler: Handler;
}

export class Router {
  private routes: RouteDef[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    const keys: string[] = [];
    const escaped = pattern
      .replace(/[.+*?^${}()|[\]\\]/g, '\\$&')
      .replace(/:([A-Za-z0-9_]+)/g, (_, k: string) => {
        keys.push(k);
        return '([^/]+)';
      });
    this.routes.push({
      method: method.toUpperCase(),
      regex: new RegExp(`^${escaped}$`),
      keys,
      handler,
    });
    return this;
  }

  get(pattern: string, handler: Handler): this {
    return this.add('GET', pattern, handler);
  }
  post(pattern: string, handler: Handler): this {
    return this.add('POST', pattern, handler);
  }
  put(pattern: string, handler: Handler): this {
    return this.add('PUT', pattern, handler);
  }
  patch(pattern: string, handler: Handler): this {
    return this.add('PATCH', pattern, handler);
  }
  delete(pattern: string, handler: Handler): this {
    return this.add('DELETE', pattern, handler);
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    const m = method.toUpperCase();
    for (const r of this.routes) {
      if (r.method !== m && !(r.method === 'GET' && m === 'HEAD')) continue;
      const hit = r.regex.exec(pathname);
      if (!hit) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => {
        params[k] = decodeURIComponent(hit[i + 1] || '');
      });
      return { handler: r.handler, params };
    }
    return null;
  }
}

export function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(headers || {}),
    },
  });
}

export function html(body: string, status = 200, headers?: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-robots-tag': 'noindex, nofollow',
      ...(headers || {}),
    },
  });
}

export function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

export async function readBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    return {} as T;
  }
}
