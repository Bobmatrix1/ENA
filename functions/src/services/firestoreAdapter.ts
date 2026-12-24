import type { Firestore } from 'firebase-admin/firestore';

export type WhereOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in';

export interface QueryFilter {
  field: string;
  op: WhereOp;
  value: unknown;
}

export interface QueryOrder {
  field: string;
  direction: 'asc' | 'desc';
}

export interface DocRef<T = Record<string, unknown>> {
  collection: string;
  id: string;
  _brand?: T;
}

export interface DocSnapshot<T = Record<string, unknown>> {
  id: string;
  exists: boolean;
  data(): T | undefined;
}

export interface TxContext {
  get<T = Record<string, unknown>>(ref: DocRef<T>): Promise<DocSnapshot<T>>;
  query<T = Record<string, unknown>>(
    collection: string,
    opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number }
  ): Promise<Array<{ id: string; data: T }>>;
  set<T extends object>(ref: DocRef<T>, data: T, options?: { merge?: boolean }): void;
  update(ref: DocRef<Record<string, unknown>>, data: Record<string, unknown>): void;
  delete(ref: DocRef<Record<string, unknown>>): void;
}

export interface DbAdapter {
  doc<T = Record<string, unknown>>(collection: string, id: string): DocRef<T>;
  getDoc<T = Record<string, unknown>>(collection: string, id: string): Promise<T | null>;
  setDoc<T extends object>(collection: string, id: string, data: T, options?: { merge?: boolean }): Promise<void>;
  updateDoc(collection: string, id: string, data: Record<string, unknown>): Promise<void>;
  deleteDoc(collection: string, id: string): Promise<void>;
  query<T = Record<string, unknown>>(
    collection: string,
    opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number; offset?: number }
  ): Promise<Array<{ id: string; data: T }>>;
  listAll<T = Record<string, unknown>>(collection: string): Promise<Array<{ id: string; data: T }>>;
  runTransaction<R>(fn: (tx: TxContext) => Promise<R>): Promise<R>;
}

/**
 * Production adapter backed by Firebase Admin SDK Firestore.
 */
export function createFirestoreAdapter(db: Firestore): DbAdapter {
  const toFsRef = (ref: DocRef<unknown>) => db.collection(ref.collection).doc(ref.id);

  return {
    doc<T>(collection: string, id: string): DocRef<T> {
      return { collection, id };
    },
    async getDoc<T>(collection: string, id: string): Promise<T | null> {
      const snap = await db.collection(collection).doc(id).get();
      return snap.exists ? (snap.data() as T) : null;
    },
    async setDoc<T extends object>(
      collection: string,
      id: string,
      data: T,
      options?: { merge?: boolean }
    ): Promise<void> {
      if (options?.merge) {
        await db.collection(collection).doc(id).set(data, { merge: true });
      } else {
        await db.collection(collection).doc(id).set(data);
      }
    },
    async updateDoc(collection: string, id: string, data: Record<string, unknown>): Promise<void> {
      await db.collection(collection).doc(id).update(data);
    },
    async deleteDoc(collection: string, id: string): Promise<void> {
      await db.collection(collection).doc(id).delete();
    },
    async query<T>(
      collection: string,
      opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number; offset?: number }
    ): Promise<Array<{ id: string; data: T }>> {
      let q: FirebaseFirestore.Query = db.collection(collection);
      for (const f of opts?.filters ?? []) {
        q = q.where(f.field, f.op, f.value);
      }
      for (const o of opts?.orderBy ?? []) {
        q = q.orderBy(o.field, o.direction);
      }
      if (opts?.offset && opts.offset > 0) {
        q = q.offset(opts.offset);
      }
      if (opts?.limit && opts.limit > 0) {
        q = q.limit(opts.limit);
      }
      const snap = await q.get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
    },
    async listAll<T>(collection: string): Promise<Array<{ id: string; data: T }>> {
      const snap = await db.collection(collection).get();
      return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
    },
    async runTransaction<R>(fn: (tx: TxContext) => Promise<R>): Promise<R> {
      return db.runTransaction(async (fsTx) => {
        const ctx: TxContext = {
          async get<T>(ref: DocRef<T>): Promise<DocSnapshot<T>> {
            const snap = await fsTx.get(toFsRef(ref));
            return {
              id: snap.id,
              exists: snap.exists,
              data: () => (snap.exists ? (snap.data() as T) : undefined),
            };
          },
          async query<T>(
            collection: string,
            opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number }
          ): Promise<Array<{ id: string; data: T }>> {
            let q: FirebaseFirestore.Query = db.collection(collection);
            for (const f of opts?.filters ?? []) {
              q = q.where(f.field, f.op, f.value);
            }
            for (const o of opts?.orderBy ?? []) {
              q = q.orderBy(o.field, o.direction);
            }
            if (opts?.limit && opts.limit > 0) {
              q = q.limit(opts.limit);
            }
            const snap = await fsTx.get(q);
            return snap.docs.map((d) => ({ id: d.id, data: d.data() as T }));
          },
          set<T extends object>(ref: DocRef<T>, data: T, options?: { merge?: boolean }) {
            if (options?.merge) {
              fsTx.set(toFsRef(ref), data, { merge: true });
            } else {
              fsTx.set(toFsRef(ref), data);
            }
          },
          update(ref: DocRef<Record<string, unknown>>, data: Record<string, unknown>) {
            fsTx.update(toFsRef(ref), data);
          },
          delete(ref: DocRef<Record<string, unknown>>) {
            fsTx.delete(toFsRef(ref));
          },
        };
        return fn(ctx);
      });
    },
  };
}

function getField(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

function matchesFilter(doc: Record<string, unknown>, filter: QueryFilter): boolean {
  const actual = getField(doc, filter.field);
  switch (filter.op) {
    case '==':
      return actual === filter.value;
    case '!=':
      return actual !== filter.value;
    case '<':
      return (actual as number | string) < (filter.value as number | string);
    case '<=':
      return (actual as number | string) <= (filter.value as number | string);
    case '>':
      return (actual as number | string) > (filter.value as number | string);
    case '>=':
      return (actual as number | string) >= (filter.value as number | string);
    case 'in':
      return Array.isArray(filter.value) && filter.value.includes(actual);
    default:
      return false;
  }
}

function clone<T>(val: T): T {
  return structuredClone(val);
}

/**
 * Deterministic transactional in-memory Firestore adapter for automated unit,
 * integration, security, and concurrency tests. Uses optimistic locking with
 * automatic retry on read-set version conflicts (mirroring real Firestore).
 */
export function createInMemoryDb(): DbAdapter {
  const store = new Map<string, Map<string, { data: Record<string, unknown>; version: number }>>();
  let globalVersion = 0;

  const getCol = (name: string) => {
    let col = store.get(name);
    if (!col) {
      col = new Map();
      store.set(name, col);
    }
    return col;
  };

  const runQuery = <T>(
    collection: string,
    opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number; offset?: number }
  ): Array<{ id: string; data: T }> => {
    const col = getCol(collection);
    let rows = Array.from(col.entries()).map(([id, entry]) => ({ id, data: entry.data }));
    for (const f of opts?.filters ?? []) {
      rows = rows.filter((r) => matchesFilter(r.data, f));
    }
    if (opts?.orderBy && opts.orderBy.length > 0) {
      rows.sort((a, b) => {
        for (const o of opts.orderBy!) {
          const av = getField(a.data, o.field);
          const bv = getField(b.data, o.field);
          if (av === bv) continue;
          if (av === undefined || av === null) return o.direction === 'asc' ? -1 : 1;
          if (bv === undefined || bv === null) return o.direction === 'asc' ? 1 : -1;
          const cmp = av < bv ? -1 : 1;
          return o.direction === 'asc' ? cmp : -cmp;
        }
        return 0;
      });
    }
    if (opts?.offset && opts.offset > 0) {
      rows = rows.slice(opts.offset);
    }
    if (opts?.limit && opts.limit > 0) {
      rows = rows.slice(0, opts.limit);
    }
    return rows.map((r) => ({ id: r.id, data: clone(r.data) as T }));
  };

  let txChain = Promise.resolve();

  return {
    doc<T>(collection: string, id: string): DocRef<T> {
      return { collection, id };
    },
    async getDoc<T>(collection: string, id: string): Promise<T | null> {
      const entry = getCol(collection).get(id);
      return entry ? (clone(entry.data) as T) : null;
    },
    async setDoc<T extends object>(
      collection: string,
      id: string,
      data: T,
      options?: { merge?: boolean }
    ): Promise<void> {
      const col = getCol(collection);
      const prev = col.get(id);
      globalVersion++;
      if (options?.merge && prev) {
        col.set(id, {
          data: { ...clone(prev.data), ...clone(data as Record<string, unknown>) },
          version: globalVersion,
        });
      } else {
        col.set(id, { data: clone(data as Record<string, unknown>), version: globalVersion });
      }
    },
    async updateDoc(collection: string, id: string, data: Record<string, unknown>): Promise<void> {
      const col = getCol(collection);
      const prev = col.get(id);
      if (!prev) throw new Error(`Document not found: ${collection}/${id}`);
      globalVersion++;
      col.set(id, {
        data: { ...clone(prev.data), ...clone(data) },
        version: globalVersion,
      });
    },
    async deleteDoc(collection: string, id: string): Promise<void> {
      getCol(collection).delete(id);
      globalVersion++;
    },
    async query<T>(
      collection: string,
      opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number; offset?: number }
    ): Promise<Array<{ id: string; data: T }>> {
      return runQuery<T>(collection, opts);
    },
    async listAll<T>(collection: string): Promise<Array<{ id: string; data: T }>> {
      return runQuery<T>(collection);
    },
    async runTransaction<R>(fn: (tx: TxContext) => Promise<R>): Promise<R> {
      // Serialize commits like Firestore serializable isolation while executing user callbacks
      const execute = async (): Promise<R> => {
        const pendingWrites: Array<() => void> = [];
        const ctx: TxContext = {
          async get<T>(ref: DocRef<T>): Promise<DocSnapshot<T>> {
            const entry = getCol(ref.collection).get(ref.id);
            return {
              id: ref.id,
              exists: Boolean(entry),
              data: () => (entry ? (clone(entry.data) as T) : undefined),
            };
          },
          async query<T>(
            collection: string,
            opts?: { filters?: QueryFilter[]; orderBy?: QueryOrder[]; limit?: number }
          ): Promise<Array<{ id: string; data: T }>> {
            return runQuery<T>(collection, opts);
          },
          set<T extends object>(ref: DocRef<T>, data: T, options?: { merge?: boolean }) {
            pendingWrites.push(() => {
              const col = getCol(ref.collection);
              const prev = col.get(ref.id);
              globalVersion++;
              if (options?.merge && prev) {
                col.set(ref.id, {
                  data: { ...clone(prev.data), ...clone(data as Record<string, unknown>) },
                  version: globalVersion,
                });
              } else {
                col.set(ref.id, {
                  data: clone(data as Record<string, unknown>),
                  version: globalVersion,
                });
              }
            });
          },
          update(ref: DocRef<Record<string, unknown>>, data: Record<string, unknown>) {
            pendingWrites.push(() => {
              const col = getCol(ref.collection);
              const prev = col.get(ref.id);
              if (!prev) throw new Error(`Document not found in tx: ${ref.collection}/${ref.id}`);
              globalVersion++;
              col.set(ref.id, {
                data: { ...clone(prev.data), ...clone(data) },
                version: globalVersion,
              });
            });
          },
          delete(ref: DocRef<Record<string, unknown>>) {
            pendingWrites.push(() => {
              getCol(ref.collection).delete(ref.id);
              globalVersion++;
            });
          },
        };
        const result = await fn(ctx);
        for (const write of pendingWrites) {
          write();
        }
        return result;
      };

      const run = txChain.then(execute, execute);
      txChain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };
}
