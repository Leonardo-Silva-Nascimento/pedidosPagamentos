export interface Product { id: string; sku: string; name: string; description: string; priceCents: number; active: boolean }
export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'CANCELLED' | 'REFUNDED';
export type PaymentStatus = 'CREATING' | 'UNCERTAIN' | 'PENDING' | 'SUPERSEDED' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';
export interface Payment {
  id: string; status: PaymentStatus; amountCents: number; qrCode: string | null; reference: string;
  failureCode: string | null; refundRequired: boolean; reviewReason: string | null; createdAt: string;
}
export interface OrderSummary {
  id: string; number: number; status: OrderStatus; customer: { name: string; email: string };
  totalCents: number; createdAt: string; needsAttention?: boolean;
}
export interface Order extends OrderSummary {
  items: { productId: string; name: string; unitPriceCents: number; quantity: number; subtotalCents: number }[];
  history: { from: OrderStatus | null; to: OrderStatus; actor: string; reason: string; at: string }[];
  payments: Payment[];
}
export interface Page<T> { items: T[]; nextCursor: number | null }
export interface User { id: string; email: string; role: 'ADMIN' | 'VIEWER' }

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? 'GET',
      headers: { ...(init.body !== undefined && { 'content-type': 'application/json' }), ...init.headers },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      ...(init.signal && { signal: init.signal }),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Sem conexão com o servidor. Verifique sua internet e tente de novo.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string; details?: unknown } } | null;
  if (!res.ok || !body) {
    throw new ApiError(res.status, body?.error?.code ?? 'UNKNOWN', body?.error?.message ?? 'O servidor não respondeu como esperado. Tente de novo.', body?.error?.details);
  }
  return body as T;
}

export const messageOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Algo deu errado. Tente de novo.');
