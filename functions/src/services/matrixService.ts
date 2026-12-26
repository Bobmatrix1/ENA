import { AUTO_POOL_MAX_LEVEL } from '../config/autoPool';
import type { MatrixMetaDoc, MatrixNodeDoc, PlacementSide, UserDoc } from '../types/domain';
import type { DbAdapter } from './firestoreAdapter';

const META_DOC_ID = 'global';

export interface MatrixPlacementResult {
  alreadyPlaced: boolean;
  node: MatrixNodeDoc;
}

/**
 * Atomic Global 2x2 Binary Matrix Placement (Breadth-First, Left-to-Right).
 *
 * Placement order guarantee:
 *   Member 1 -> Root (level 0, seq 1)
 *   Member 2 -> Member 1 Left (level 1, seq 2)
 *   Member 3 -> Member 1 Right (level 1, seq 3)
 *   Member 4 -> Member 2 Left (level 2, seq 4)
 *   Member 5 -> Member 2 Right (level 2, seq 5)
 *   Member 6 -> Member 3 Left (level 2, seq 6)
 *   Member 7 -> Member 3 Right (level 2, seq 7)
 *   Member 8 -> Member 4 Left (level 3, seq 8)
 *   Member 9 -> Member 4 Right (level 3, seq 9)
 *
 * CRITICAL:
 * - Strictly structural & visualization only — NEVER triggers rewards or financial liabilities.
 * - Strictly separate from referral sponsorId.
 * - Fully atomic via Firestore transaction keyed on matrixMeta/global.
 */
export async function placeMemberAtomically(
  db: DbAdapter,
  uid: string,
  nowIso = new Date().toISOString()
): Promise<MatrixPlacementResult> {
  return db.runTransaction(async (tx) => {
    const existingSnap = await tx.get<MatrixNodeDoc>({ collection: 'matrix', id: uid });
    if (existingSnap.exists && existingSnap.data()) {
      return { alreadyPlaced: true, node: existingSnap.data()! };
    }

    const userRef = { collection: 'users', id: uid };
    const userSnap = await tx.get<UserDoc>(userRef);
    if (!userSnap.exists || !userSnap.data()) {
      throw new Error('USER_NOT_FOUND');
    }
    const user = userSnap.data()!;
    if (user.accountStatus !== 'active') {
      throw new Error('ACCOUNT_ACTIVATION_REQUIRED');
    }

    const metaRef = { collection: 'matrixMeta', id: META_DOC_ID };
    const metaSnap = await tx.get<MatrixMetaDoc>(metaRef);
    const meta: MatrixMetaDoc =
      metaSnap.exists && metaSnap.data()
        ? metaSnap.data()!
        : {
            nextSequence: 1,
            totalNodes: 0,
            rootUid: null,
            maxLevel: 0,
            updatedAt: nowIso,
          };

    const sequence = meta.nextSequence;
    let parentId: string | null = null;
    let placementSide: PlacementSide = null;
    let level = 0;

    if (meta.totalNodes === 0 || !meta.rootUid) {
      // First eligible member becomes global root
      meta.rootUid = uid;
    } else {
      // Find lowest placementSequence node that still has an open left or right slot
      const openCandidates = await tx.query<MatrixNodeDoc>('matrix', {
        filters: [{ field: 'isFull', op: '==', value: false }],
        orderBy: [{ field: 'placementSequence', direction: 'asc' }],
        limit: 1,
      });

      if (openCandidates.length === 0) {
        throw new Error('MATRIX_INVARIANT_ERROR: No open parent slot found.');
      }

      const parent = openCandidates[0].data;
      // Auto Pool has exactly 20 levels (matrix node levels 0..20); never create level 21.
      if (parent.level >= AUTO_POOL_MAX_LEVEL) {
        throw new Error('MATRIX_LEVEL_20_FULL');
      }
      if (parent.leftChildId === null) {
        parentId = parent.uid;
        placementSide = 'left';
        level = parent.level + 1;
        const updatedParent: MatrixNodeDoc = {
          ...parent,
          leftChildId: uid,
          isFull: parent.rightChildId !== null,
        };
        tx.set({ collection: 'matrix', id: parent.uid }, updatedParent);
      } else if (parent.rightChildId === null) {
        parentId = parent.uid;
        placementSide = 'right';
        level = parent.level + 1;
        const updatedParent: MatrixNodeDoc = {
          ...parent,
          rightChildId: uid,
          isFull: true,
        };
        tx.set({ collection: 'matrix', id: parent.uid }, updatedParent);
      } else {
        throw new Error('MATRIX_OCCUPIED_OVERWRITE_PREVENTED');
      }
    }

    const newNode: MatrixNodeDoc = {
      uid,
      username: user.username,
      parentId,
      placementSide,
      leftChildId: null,
      rightChildId: null,
      isFull: false,
      level,
      placementSequence: sequence,
      createdAt: nowIso,
    };

    const nextMeta: MatrixMetaDoc = {
      nextSequence: sequence + 1,
      totalNodes: meta.totalNodes + 1,
      rootUid: meta.rootUid,
      maxLevel: Math.max(meta.maxLevel, level),
      updatedAt: nowIso,
    };

    tx.set({ collection: 'matrix', id: uid }, newNode);
    tx.set(metaRef, nextMeta);
    tx.update(userRef, {
      placementParentId: parentId,
      placementSide,
      matrixLevel: level,
      matrixSequence: sequence,
      updatedAt: nowIso,
    });

    return { alreadyPlaced: false, node: newNode };
  });
}

export interface MatrixTreeNodeView {
  uid: string;
  username: string;
  parentId: string | null;
  placementSide: PlacementSide;
  level: number;
  placementSequence: number;
  createdAt: string;
  leftChild: MatrixTreeNodeView | null;
  rightChild: MatrixTreeNodeView | null;
  hasMoreLeft: boolean;
  hasMoreRight: boolean;
}

/**
 * Fetches a bounded subtree (max depth 4 = at most 31 nodes) for fast paginated visualization.
 */
export async function getMatrixSubtree(
  db: DbAdapter,
  rootUid: string,
  maxDepth = 3
): Promise<MatrixTreeNodeView | null> {
  const cappedDepth = Math.max(0, Math.min(4, Math.trunc(maxDepth)));
  const build = async (uid: string, depthRemaining: number): Promise<MatrixTreeNodeView | null> => {
    const node = await db.getDoc<MatrixNodeDoc>('matrix', uid);
    if (!node) return null;

    let leftChild: MatrixTreeNodeView | null = null;
    let rightChild: MatrixTreeNodeView | null = null;
    let hasMoreLeft = false;
    let hasMoreRight = false;

    if (depthRemaining > 0) {
      if (node.leftChildId) {
        leftChild = await build(node.leftChildId, depthRemaining - 1);
      }
      if (node.rightChildId) {
        rightChild = await build(node.rightChildId, depthRemaining - 1);
      }
    } else {
      hasMoreLeft = Boolean(node.leftChildId);
      hasMoreRight = Boolean(node.rightChildId);
    }

    return {
      uid: node.uid,
      username: node.username,
      parentId: node.parentId,
      placementSide: node.placementSide,
      level: node.level,
      placementSequence: node.placementSequence,
      createdAt: node.createdAt,
      leftChild,
      rightChild,
      hasMoreLeft,
      hasMoreRight,
    };
  };

  return build(rootUid, cappedDepth);
}

/**
 * Paginated global BFS sequence listing.
 */
export async function listMatrixNodesPaginated(
  db: DbAdapter,
  page = 1,
  pageSize = 25
): Promise<{
  items: MatrixNodeDoc[];
  total: number;
  page: number;
  pageSize: number;
  maxLevel: number;
  rootUid: string | null;
}> {
  const safePage = Math.max(1, Math.trunc(page));
  const safeSize = Math.max(1, Math.min(100, Math.trunc(pageSize)));
  const meta = await db.getDoc<MatrixMetaDoc>('matrixMeta', META_DOC_ID);
  const items = await db.query<MatrixNodeDoc>('matrix', {
    orderBy: [{ field: 'placementSequence', direction: 'asc' }],
    offset: (safePage - 1) * safeSize,
    limit: safeSize,
  });

  return {
    items: items.map((i) => i.data),
    total: meta?.totalNodes ?? items.length,
    page: safePage,
    pageSize: safeSize,
    maxLevel: meta?.maxLevel ?? 0,
    rootUid: meta?.rootUid ?? null,
  };
}
