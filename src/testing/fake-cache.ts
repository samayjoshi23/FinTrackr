/** In-memory stand-in for `IndexedDbCacheService`. Rows are copied, as IndexedDB does. */
export class FakeCache {
  private readonly stores = new Map<string, Map<string, Record<string, unknown>>>();

  private store(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    return this.stores.get(name)!;
  }
  private keyOf(row: Record<string, unknown>) {
    return String(row['key'] ?? row['id'] ?? row['uid']);
  }
  async getAll<T>(name: string) {
    return [...this.store(name).values()].map((r) => ({ ...r })) as T[];
  }
  async getAllByIndex<T>(name: string, index: string, value: unknown) {
    return (await this.getAll<Record<string, unknown>>(name)).filter(
      (r) => r[index] === value,
    ) as T[];
  }
  async getByKey<T>(name: string, key: string | number) {
    const row = this.store(name).get(String(key));
    return (row ? { ...row } : undefined) as T | undefined;
  }
  async put<T>(name: string, row: T) {
    const r = row as Record<string, unknown>;
    this.store(name).set(this.keyOf(r), { ...r });
    return row;
  }
  async putAll<T>(name: string, rows: T[]) {
    for (const r of rows) await this.put(name, r);
  }
  async delete(name: string, key: string | number) {
    this.store(name).delete(String(key));
  }
}

/** A promise resolved by hand, to hold a fake network call open. */
export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let already-queued async work finish. */
export const settle = () => new Promise<void>((r) => setTimeout(r, 5));
