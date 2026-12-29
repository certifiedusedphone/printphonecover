// The design studio's cart, kept in the browser (IndexedDB) so it survives a page refresh
// or a cancelled payment. Each item is a finished design with its print file already rendered.

export type CartItem = {
  key: string;
  variantId: string;
  deviceName: string;
  productName: string;
  priceCents: number;
  design: unknown;
  print: Blob;
  preview: Blob;
};

const DB = "ppc-cart", STORE = "items";

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "key" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then((db) => new Promise<T | undefined>((res, rej) => {
    const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
    const req = fn(s);
    t.oncomplete = () => { db.close(); res(req ? (req.result as T) : undefined); };
    t.onerror = () => { db.close(); rej(t.error); };
  }));
}

export async function loadCart(): Promise<CartItem[]> {
  try {
    const items = (await tx<CartItem[]>("readonly", (s) => s.getAll())) ?? [];
    return items.sort((a, b) => a.key.localeCompare(b.key));
  } catch { return []; }
}

export async function saveCart(items: CartItem[]) {
  try { await tx("readwrite", (s) => { s.clear(); items.forEach((i) => s.put(i)); }); } catch { /* private mode: cart stays in memory */ }
}

export async function clearCart() {
  try { await tx("readwrite", (s) => { s.clear(); }); } catch { /* ignore */ }
}
