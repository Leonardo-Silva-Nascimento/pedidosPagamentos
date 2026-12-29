import { useSyncExternalStore } from 'react';

/** Estado persistido no navegador e compartilhado entre componentes e abas. */
function persisted<T>(key: string, empty: T) {
  let cache: { raw: string | null; value: T } = { raw: null, value: empty };
  const listeners = new Set<() => void>();
  const get = (): T => {
    const raw = localStorage.getItem(key);
    if (raw !== cache.raw) {
      let value = empty;
      try {
        if (raw) value = JSON.parse(raw) as T;
      } catch {
        // Conteudo corrompido: recomeca vazio.
      }
      cache = { raw, value };
    }
    return cache.value;
  };
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    window.addEventListener('storage', fn);
    return () => {
      listeners.delete(fn);
      window.removeEventListener('storage', fn);
    };
  };
  return {
    get,
    set(value: T) {
      localStorage.setItem(key, JSON.stringify(value));
      listeners.forEach((fn) => fn());
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
}

export interface CartLine { productId: string; name: string; priceCents: number; quantity: number }
export const cart = persisted<CartLine[]>('cart', []);
export const setQuantity = (line: Omit<CartLine, 'quantity'>, quantity: number) => {
  const others = cart.get();
  const next = { ...line, quantity: Math.min(100, quantity) };
  if (quantity <= 0) cart.set(others.filter((l) => l.productId !== line.productId));
  else if (others.some((l) => l.productId === line.productId)) cart.set(others.map((l) => (l.productId === line.productId ? next : l)));
  else cart.set([...others, next]);
};
export const cartTotal = (lines: CartLine[]) => lines.reduce((s, l) => s + l.priceCents * l.quantity, 0);

export interface SavedOrder { id: string; number: number; token: string }
export const savedOrders = persisted<SavedOrder[]>('orders', []);

/** A mesma tentativa de compra reutiliza a chave, inclusive apos recarregar; dados novos geram outra. */
export function idempotencyKeyFor(payload: string): string {
  const saved = JSON.parse(sessionStorage.getItem('attempt') ?? 'null') as { payload: string; key: string } | null;
  if (saved?.payload === payload) return saved.key;
  const key = crypto.randomUUID();
  sessionStorage.setItem('attempt', JSON.stringify({ payload, key }));
  return key;
}
