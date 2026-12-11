import type { Account, Conversation, DocumentSummary, Message, User } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Fetch wrapper: same-origin cookies, CSRF header, consistent error objects. */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('x-requested-with', 'virallens');
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const error = body?.error ?? {};
    // Session expired or revoked while using the app: go back to login.
    if (res.status === 401 && !path.startsWith('/auth/') && typeof window !== 'undefined') {
      window.location.assign('/login');
    }
    throw new ApiError(res.status, error.code ?? 'error', error.message ?? `Request failed (${res.status}).`);
  }
  return body as T;
}

const json = (data: unknown) => JSON.stringify(data);

export const api = {
  me: () => request<{ user: User }>('/auth/me'),
  signup: (email: string, password: string) => request<{ user: User }>('/auth/signup', { method: 'POST', body: json({ email, password }) }),
  login: (email: string, password: string) => request<{ user: User }>('/auth/login', { method: 'POST', body: json({ email, password }) }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),

  listDocuments: () => request<{ documents: DocumentSummary[] }>('/documents'),
  uploadDocument: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ document: DocumentSummary }>('/documents', { method: 'POST', body: form });
  },
  replaceDocument: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ document: DocumentSummary }>(`/documents/${id}/versions`, { method: 'POST', body: form });
  },
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: 'DELETE' }),
  documentFileUrl: (id: string, page?: number) => `/api/documents/${id}/file${page ? `#page=${page}` : ''}`,

  ask: (question: string, conversationId?: string) =>
    request<{ conversation: Conversation; messages: Message[] }>('/chat/ask', {
      method: 'POST',
      body: json({ question, conversationId }),
    }),
  listConversations: () => request<{ conversations: Conversation[] }>('/chat/conversations'),
  getConversation: (id: string) => request<{ conversation: Conversation; messages: Message[] }>(`/chat/conversations/${id}`),
  deleteConversation: (id: string) => request<void>(`/chat/conversations/${id}`, { method: 'DELETE' }),

  account: () => request<{ account: Account }>('/account'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('/account/password', { method: 'POST', body: json({ currentPassword, newPassword }) }),
  deleteAccount: (password: string) => request<void>('/account', { method: 'DELETE', body: json({ password }) }),
};

export const MAX_UPLOAD_MB = 25;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
