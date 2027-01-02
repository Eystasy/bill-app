import {
  getApiBase,
  isNativeClient,
} from './platform';
import { secureStorage } from './secureStorage';
import type {
  Member,
  PeriodPreset,
  PushOpPayload,
  PushResult,
  RemoteRecord,
  ServerConfig,
  SessionUser,
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  requestId?: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, requestId?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function isNetworkError(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT');
}

export function errorText(err: unknown, fallback = '操作失败，请稍后重试'): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof Error) return err.message || fallback;
  return fallback;
}

const ACCESS_KEY = 'bill_access_token';
const REFRESH_KEY = 'bill_refresh_token';
const EXPIRY_KEY = 'bill.accessExpiry';

let accessToken: string | null = null;
let refreshToken: string | null = null;
let accessExpiresAt = 0;
let tokensLoaded = false;
let refreshing: Promise<'ok' | 'invalid' | 'network'> | null = null;
let onAuthLost: (() => void) | null = null;

export function setAuthLostHandler(fn: (() => void) | null): void {
  onAuthLost = fn;
}

export function apiUrl(path: string): string {
  return `${getApiBase()}${path}`;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const parts = document.cookie ? document.cookie.split('; ') : [];
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx) === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1));
      } catch {
        return part.slice(idx + 1);
      }
    }
  }
  return '';
}

async function storeNativeTokens(data: {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}): Promise<void> {
  if (data.access_token) accessToken = data.access_token;
  if (data.refresh_token) refreshToken = data.refresh_token;
  accessExpiresAt = Date.now() + (data.expires_in ?? 900) * 1000;
  try {
    localStorage.setItem(EXPIRY_KEY, String(accessExpiresAt));
  } catch {
    /* ignore */
  }
  if (accessToken) await secureStorage.set(ACCESS_KEY, accessToken);
  if (refreshToken) await secureStorage.set(REFRESH_KEY, refreshToken);
}

export async function loadNativeTokens(): Promise<void> {
  if (tokensLoaded) return;
  tokensLoaded = true;
  if (!isNativeClient()) return;
  accessToken = await secureStorage.get(ACCESS_KEY);
  refreshToken = await secureStorage.get(REFRESH_KEY);
  accessExpiresAt = Number(localStorage.getItem(EXPIRY_KEY) || 0);
}

/** 本机是否保存过登录令牌（不联网）。 */
export async function hasNativeSession(): Promise<boolean> {
  await loadNativeTokens();
  return Boolean(accessToken || refreshToken);
}

export async function clearNativeTokens(): Promise<void> {
  accessToken = null;
  refreshToken = null;
  accessExpiresAt = 0;
  try {
    localStorage.removeItem(EXPIRY_KEY);
  } catch {
    /* ignore */
  }
  await secureStorage.delete(ACCESS_KEY);
  await secureStorage.delete(REFRESH_KEY);
}

function networkError(err: unknown, timedOut = false): ApiError {
  if (timedOut) return new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试');
  if (err instanceof ApiError) return err;
  return new ApiError(0, 'NETWORK_ERROR', '网络不可用，本机已保存');
}

export async function refreshSession(): Promise<'ok' | 'invalid' | 'network'> {
  if (refreshing) return refreshing;
  refreshing = (async (): Promise<'ok' | 'invalid' | 'network'> => {
    const native = isNativeClient();
    if (native) {
      await loadNativeTokens();
      if (!refreshToken) return 'invalid';
    }
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (native) headers.set('X-Client-Mode', 'native');
    else {
      const csrf = readCookie('bill_csrf');
      if (csrf) headers.set('X-CSRF-Token', csrf);
    }
    let res: Response;
    try {
      res = await fetch(apiUrl('/api/auth/refresh'), {
        method: 'POST',
        headers,
        body: JSON.stringify(native ? { refresh_token: refreshToken } : {}),
        credentials: native ? 'omit' : 'include',
      });
    } catch {
      return 'network';
    }
    if (res.ok) {
      const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (native) await storeNativeTokens(data);
      return 'ok';
    }
    if (res.status === 401 || res.status === 403) {
      if (native) await clearNativeTokens();
      return 'invalid';
    }
    return 'network';
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

interface FetchOptions {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | Record<string, unknown> | null;
  signal?: AbortSignal;
  /** attach credentials (default true) */
  auth?: boolean;
  /** retry once after refreshing on 401 (default true) */
  retry?: boolean;
  /** request timeout in ms; 0 disables (used for SSE) */
  timeoutMs?: number;
}

async function authFetch(path: string, opts: FetchOptions = {}): Promise<Response> {
  const { method = 'GET', signal, auth = true, retry = true, timeoutMs = 30_000 } = opts;
  const native = isNativeClient();
  const headers = new Headers(opts.headers || {});
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  let body: BodyInit | undefined;
  if (opts.body !== undefined && opts.body !== null) {
    if (isForm || typeof opts.body === 'string') {
      body = opts.body as BodyInit;
    } else if (opts.body instanceof Blob || opts.body instanceof ArrayBuffer) {
      body = opts.body as BodyInit;
    } else {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      body = JSON.stringify(opts.body);
    }
  }

  if (auth) {
    if (native) {
      await loadNativeTokens();
      if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
    } else if (method !== 'GET' && method !== 'HEAD') {
      const csrf = readCookie('bill_csrf');
      if (csrf) headers.set('X-CSRF-Token', csrf);
    }
  }

  const ctrl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    onAbort = () => ctrl.abort();
    signal.addEventListener('abort', onAbort);
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs);
  }

  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers,
      body,
      credentials: native ? 'omit' : 'include',
      signal: ctrl.signal,
      cache: 'no-store',
    });
  } catch (err) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw networkError(err, timedOut);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }

  if (res.status === 401 && auth && retry) {
    const refreshed = await refreshSession();
    if (refreshed === 'ok') return authFetch(path, { ...opts, retry: false });
    if (refreshed === 'network') throw networkError(null);
    onAuthLost?.();
  }
  return res;
}

async function parseError(res: Response): Promise<ApiError> {
  let code = `HTTP_${res.status}`;
  let message = `请求失败（${res.status}）`;
  let requestId: string | undefined;
  let details: unknown;
  try {
    const data = (await res.json()) as {
      error?: { code?: string; message?: string; request_id?: string; details?: unknown };
      detail?: unknown;
    };
    if (data?.error) {
      code = data.error.code || code;
      message = data.error.message || message;
      requestId = data.error.request_id;
      details = data.error.details;
    } else if (data?.detail) {
      details = data.detail;
      if (Array.isArray(data.detail) && data.detail[0]?.msg) message = data.detail[0].msg;
      else if (typeof data.detail === 'string') message = data.detail;
    }
  } catch {
    /* body was not JSON */
  }
  if (res.status === 401) code = code === 'HTTP_401' ? 'UNAUTHENTICATED' : code;
  return new ApiError(res.status, code, message, requestId, details);
}

async function request<T>(path: string, opts: FetchOptions = {}): Promise<T> {
  const res = await authFetch(path, opts);
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface AuthResponse {
  user?: SessionUser;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

async function authPost(path: string, body: Record<string, unknown>): Promise<SessionUser> {
  const native = isNativeClient();
  await loadNativeTokens();
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (native) headers.set('X-Client-Mode', 'native');
  let res: Response;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    res = await fetch(apiUrl(path), {
      signal: ctrl.signal,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      credentials: native ? 'omit' : 'include',
    });
  } catch (err) {
    throw networkError(err, ctrl.signal.aborted);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw await parseError(res);
  const data = (await res.json()) as AuthResponse;
  if (native && data.access_token) await storeNativeTokens(data);
  if (!data.user) throw new ApiError(500, 'BAD_RESPONSE', '服务器返回了无法识别的登录结果');
  return data.user;
}

export async function login(username: string, password: string): Promise<SessionUser> {
  return authPost('/api/auth/login', { username, password });
}

export interface InviteInput {
  code: string;
  username: string;
  password: string;
  display_name?: string;
}

export async function acceptInvite(input: InviteInput): Promise<SessionUser> {
  return authPost('/api/invites/accept', {
    code: input.code,
    username: input.username,
    password: input.password,
    ...(input.display_name ? { display_name: input.display_name } : {}),
  });
}

export async function logout(): Promise<void> {
  const native = isNativeClient();
  await loadNativeTokens();
  try {
    await authFetch('/api/auth/logout', {
      method: 'POST',
      body: native ? { refresh_token: refreshToken ?? undefined } : {},
      auth: true,
      retry: false,
      timeoutMs: 8000,
    });
  } catch {
    /* logging out locally must always succeed */
  }
  await clearNativeTokens();
}

export async function fetchMe(): Promise<SessionUser> {
  return request<SessionUser>('/api/me');
}

export async function fetchConfig(): Promise<ServerConfig> {
  return request<ServerConfig>('/api/config', { auth: false, retry: false });
}

export async function fetchMembers(): Promise<Member[]> {
  const data = await request<{ members: Member[] }>('/api/group/members');
  return data.members;
}

export interface InviteCreated {
  code: string;
  expires_at: number;
}

export interface InviteRow {
  expires_at: number;
  used_at: number | null;
  created_at: number | null;
  state: 'active' | 'used' | 'expired';
}

export async function createInvite(): Promise<InviteCreated> {
  return request<InviteCreated>('/api/invites', { method: 'POST', body: {} });
}

export async function listInvites(): Promise<InviteRow[]> {
  const data = await request<{ invites: InviteRow[] }>('/api/invites');
  return data.invites;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export interface HeadResult {
  seq: number | null;
  notModified: boolean;
  etag: string | null;
}

export async function syncHead(etag?: string | null): Promise<HeadResult> {
  const headers = new Headers();
  if (etag) headers.set('If-None-Match', etag);
  const res = await authFetch('/api/sync/head', { headers });
  if (res.status === 304) return { seq: null, notModified: true, etag: etag ?? null };
  if (!res.ok) throw await parseError(res);
  const data = (await res.json()) as { seq: number };
  return { seq: data.seq, notModified: false, etag: res.headers.get('ETag') ?? null };
}

export interface PullPage {
  records: RemoteRecord[];
  next: number;
  has_more: boolean;
  seq: number;
}

export async function syncPull(since: number, limit = 500, signal?: AbortSignal): Promise<PullPage> {
  return request<PullPage>(`/api/sync/pull?since=${encodeURIComponent(String(since))}&limit=${limit}`, { signal });
}

export interface PushResponse {
  results: PushResult[];
  seq?: number;
}

export async function syncPush(ops: PushOpPayload[], batchId?: string, signal?: AbortSignal): Promise<PushResponse> {
  return request<PushResponse>('/api/sync/push', {
    method: 'POST',
    body: batchId ? { ops, batch_id: batchId } : { ops },
    signal,
  });
}

export interface ChecksumResult {
  checksum: string;
  seq: number;
  count: number;
}

export async function syncChecksum(): Promise<ChecksumResult> {
  return request<ChecksumResult>('/api/sync/checksum');
}

// ---------------------------------------------------------------------------
// OCR & AI
// ---------------------------------------------------------------------------

export async function ocrImage(image: Blob): Promise<string[]> {
  const form = new FormData();
  form.append('file', image, 'bill.jpg');
  const data = await request<{ lines: string[] }>('/api/ocr', { method: 'POST', body: form, timeoutMs: 60_000 });
  return data.lines ?? [];
}

export interface AiSummary {
  scope: string;
  period: Record<string, unknown>;
  currency: string;
  [key: string]: unknown;
}

export interface AiScope {
  ledger_id: string; // "total" or a ledger UUID
  period: {
    preset: PeriodPreset;
    anchor: string;
    start?: string;
    end?: string;
    today: string;
  };
}

export type AiPreset = 'overview' | 'save' | 'where' | 'anomaly' | 'budget' | 'settle' | 'forecast' | 'chat';

export interface AiRequest {
  scope: AiScope;
  preset: AiPreset;
  question?: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  include_notes: boolean;
}

export type SseEvent =
  | { type: 'meta'; cached?: boolean; summary?: AiSummary; model?: string }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; code?: string; message?: string };

/** Stream `/api/ai/analyze` (SSE over fetch). */
export async function streamAi(
  body: AiRequest,
  onEvent: (ev: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await authFetch('/api/ai/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
    timeoutMs: 0,
  });
  if (!res.ok) throw await parseError(res);
  if (!res.body) throw new ApiError(500, 'BAD_RESPONSE', '服务器没有返回分析内容');

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const consume = (chunk: string) => {
    const lines = chunk.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload) as SseEvent);
      } catch {
        /* ignore malformed keepalive frames */
      }
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      // SSE frames are separated by a blank line.
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const sepMatch = /\r?\n\r?\n/.exec(buffer.slice(idx))!;
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + sepMatch[0].length);
        consume(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer);
  } finally {
    reader.releaseLock();
  }
}

/** Token for native WebSocket first-frame auth; null on web (cookie auth). */
export async function getWsAccessToken(): Promise<string | null> {
  if (!isNativeClient()) return null;
  await loadNativeTokens();
  if (!accessToken) return null;
  if (accessExpiresAt && Date.now() > accessExpiresAt - 30_000) {
    const r = await refreshSession();
    if (r !== 'ok') return null;
  }
  return accessToken;
}

export function wsUrl(): string {
  const base = getApiBase() || window.location.origin;
  return `${base.replace(/^http/i, 'ws')}/api/ws`;
}

export const api = {
  login,
  acceptInvite,
  logout,
  fetchMe,
  fetchConfig,
  fetchMembers,
  createInvite,
  listInvites,
  syncHead,
  syncPull,
  syncPush,
  syncChecksum,
  ocrImage,
  streamAi,
  getWsAccessToken,
  wsUrl,
  refreshSession,
  clearNativeTokens,
};
