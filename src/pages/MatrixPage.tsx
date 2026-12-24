import { useEffect, useState } from 'react';
import { GitFork, Info, RefreshCw, User } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiRequest, formatDate } from '../lib/api';
import type { MatrixNode, MatrixTreeNode } from '../types';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  LoadingSpinner,
  StatusBadge,
} from '../components/ui/Glass';

function TreeNodeCard({
  node,
  selectedUid,
  onSelect,
}: {
  node: MatrixTreeNode | null;
  selectedUid: string | null;
  onSelect: (n: MatrixTreeNode) => void;
}) {
  if (!node) {
    return (
      <div className="flex flex-col items-center">
        <div className="w-32 rounded-xl border border-dashed border-slate-400/40 dark:border-white/15 bg-white/5 px-3 py-2.5 text-center text-[11px] text-slate-400">
          Open Slot
        </div>
      </div>
    );
  }

  const isSelected = selectedUid === node.uid;
  return (
    <div className="flex flex-col items-center">
      <button
        onClick={() => onSelect(node)}
        className={`w-36 rounded-xl px-3 py-2.5 text-left transition cursor-pointer border ${
          isSelected
            ? 'bg-gradient-to-br from-burgundy/35 to-dusty-rose/25 border-gold shadow-lg shadow-burgundy/25'
            : 'glass-panel-subtle hover:bg-white/20 border-white/20'
        }`}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="font-mono text-[10px] font-bold text-burgundy dark:text-gold">
            #{node.placementSequence}
          </span>
          <span className="text-[10px] uppercase text-slate-400">
            L{node.level}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold truncate text-burgundy dark:text-dusty-rose">
          <User className="h-3.5 w-3.5 shrink-0 opacity-70" />
          <span className="truncate">@{node.username}</span>
        </div>
        {node.placementSide && (
          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 capitalize">
            {node.placementSide} branch
          </div>
        )}
      </button>

      {(node.leftChild || node.rightChild || node.hasMoreLeft || node.hasMoreRight) && (
        <div className="flex flex-col items-center w-full">
          <div className="h-5 w-px bg-slate-400/40 dark:bg-white/20" />
          <div className="flex items-start justify-center gap-4 relative">
            <div className="flex flex-col items-center">
              <div className="h-4 w-px bg-slate-400/40 dark:bg-white/20" />
              {node.leftChild ? (
                <TreeNodeCard
                  node={node.leftChild}
                  selectedUid={selectedUid}
                  onSelect={onSelect}
                />
              ) : (
                <div className="w-32 rounded-xl border border-dashed border-slate-400/35 px-3 py-2 text-center text-[10px] text-slate-400">
                  {node.hasMoreLeft ? 'Expand left…' : 'Open Left'}
                </div>
              )}
            </div>
            <div className="flex flex-col items-center">
              <div className="h-4 w-px bg-slate-400/40 dark:bg-white/20" />
              {node.rightChild ? (
                <TreeNodeCard
                  node={node.rightChild}
                  selectedUid={selectedUid}
                  onSelect={onSelect}
                />
              ) : (
                <div className="w-32 rounded-xl border border-dashed border-slate-400/35 px-3 py-2 text-center text-[10px] text-slate-400">
                  {node.hasMoreRight ? 'Expand right…' : 'Open Right'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function MatrixPage() {
  const [position, setPosition] = useState<{
    placed: boolean;
    node: MatrixNode | null;
    parent: MatrixNode | null;
    leftChild: MatrixNode | null;
    rightChild: MatrixNode | null;
  } | null>(null);
  const [tree, setTree] = useState<MatrixTreeNode | null>(null);
  const [meta, setMeta] = useState<{ totalNodes: number; maxLevel: number }>({
    totalNodes: 0,
    maxLevel: 0,
  });
  const [rootUid, setRootUid] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<MatrixTreeNode | null>(null);
  const [loading, setLoading] = useState(true);
  const [placing, setPlacing] = useState(false);
  const [autoTried, setAutoTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { profile, refreshProfile } = useAuth();
  const isActive = profile?.accountStatus === 'active';

  const load = async (targetRoot?: string) => {
    setLoading(true);
    setError(null);
    try {
      const pos = await apiRequest<typeof position>('/matrix/position');
      setPosition(pos);
      if (pos?.placed) {
        const q = targetRoot ? `?rootUid=${encodeURIComponent(targetRoot)}&depth=3` : '?depth=3';
        const res = await apiRequest<{
          tree: MatrixTreeNode | null;
          meta: { totalNodes: number; maxLevel: number };
        }>(`/matrix/tree${q}`);
        setTree(res.tree);
        setMeta(res.meta);
        setSelected(res.tree);
      } else {
        setTree(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load matrix data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(rootUid);
  }, [rootUid]);

  const requestPlacement = async (silent = false) => {
    setPlacing(true);
    if (!silent) setError(null);
    try {
      await apiRequest('/matrix/place', { method: 'POST' });
      await load(rootUid);
      setError(null);
    } catch (err) {
      // For automatic attempts, surface the reason but don't treat as a hard crash.
      setError(err instanceof Error ? err.message : 'Placement failed.');
    } finally {
      setPlacing(false);
    }
  };

  // Automatic placement only for activated accounts.
  useEffect(() => {
    if (isActive && !loading && position && !position.placed && !autoTried && !placing) {
      setAutoTried(true);
      void requestPlacement(true);
    }
  }, [isActive, loading, position, autoTried, placing]);

  return (
    <div className="space-y-6">
      <AlertBanner
        tone="info"
        title="Structural 2×2 Binary Matrix (Breadth-First, Left-to-Right)"
        message="Matrix placement is strictly structural and visual. It is separate from your referral sponsor relationship and never triggers automatic payouts or financial liabilities."
      />

      {error && <AlertBanner tone="error" title="Matrix error" message={error} />}

      {loading ? (
        <LoadingSpinner label="Loading global 2×2 matrix…" />
      ) : !position?.placed ? (
        <GlassCard className="p-8">
          <EmptyState
            icon={<GitFork className="h-6 w-6" />}
            title={
              !isActive
                ? 'Activate your account'
                : placing
                  ? 'Assigning your matrix position...'
                  : 'Not yet placed in the global matrix'
            }
            description={
              !isActive
                ? 'Deposit at least $20 and click Activate Account on your Wallet page.'
                : placing
                  ? 'The system is assigning the next available breadth-first, left-to-right position automatically.'
                  : 'Your position is assigned automatically. You can retry the check below.'
            }
            action={
              isActive ? (
                <GlassButton
                  onClick={async () => {
                    await refreshProfile();
                    await load(rootUid);
                  }}
                  loading={placing}
                  variant="secondary"
                >
                  Refresh status
                </GlassButton>
              ) : undefined
            }
          />
        </GlassCard>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <GlassCard className="p-4">
              <div className="text-xs text-slate-400">Your Sequence</div>
              <div className="text-2xl font-bold font-mono mt-1">
                #{position.node?.placementSequence}
              </div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="text-xs text-slate-400">Depth Level</div>
              <div className="text-2xl font-bold font-mono mt-1">
                Level {position.node?.level}
              </div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="text-xs text-slate-400">Global Matrix Size</div>
              <div className="text-2xl font-bold font-mono mt-1">{meta.totalNodes}</div>
            </GlassCard>
            <GlassCard className="p-4">
              <div className="text-xs text-slate-400">Placement Parent</div>
              <div className="text-lg font-semibold mt-1 truncate">
                {position.parent ? `@${position.parent.username}` : 'Global Root'}
              </div>
            </GlassCard>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
            <GlassCard className="xl:col-span-3 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-burgundy dark:text-dusty-rose">
                    Subtree Visualization (Depth 3)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Click any member node to inspect details or refocus the subtree.
                  </p>
                </div>
                <div className="flex gap-2">
                  {rootUid && (
                    <GlassButton size="sm" variant="secondary" onClick={() => setRootUid(undefined)}>
                      Back to my root
                    </GlassButton>
                  )}
                  <GlassButton size="sm" variant="ghost" onClick={() => load(rootUid)}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    Refresh
                  </GlassButton>
                </div>
              </div>

              <div className="overflow-x-auto pb-6 pt-4">
                <div className="min-w-[680px] flex justify-center">
                  <TreeNodeCard
                    node={tree}
                    selectedUid={selected?.uid ?? null}
                    onSelect={setSelected}
                  />
                </div>
              </div>
            </GlassCard>

            <GlassCard className="p-5 space-y-4 h-fit">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Info className="h-4 w-4 text-gold" />
                <span>Selected Node</span>
              </div>
              {selected ? (
                <div className="space-y-3 text-xs">
                  <div className="glass-panel-subtle rounded-xl p-3 space-y-1">
                    <div className="font-semibold text-sm">@{selected.username}</div>
                    <div className="font-mono text-slate-400 break-all">{selected.uid}</div>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Sequence</span>
                    <span className="font-mono font-semibold">#{selected.placementSequence}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Depth Level</span>
                    <span className="font-mono font-semibold">L{selected.level}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Branch Side</span>
                    <StatusBadge status={selected.placementSide ?? 'root'} />
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Placed</span>
                    <span>{formatDate(selected.createdAt)}</span>
                  </div>
                  <GlassButton
                    size="sm"
                    variant="secondary"
                    className="w-full"
                    onClick={() => setRootUid(selected.uid)}
                  >
                    Zoom subtree here
                  </GlassButton>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Select a node in the matrix.</p>
              )}
            </GlassCard>
          </div>
        </>
      )}
    </div>
  );
}
