import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Award,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  GraduationCap,
  Link2,
  MapPin,
  Search,
  Share2,
  Trophy,
  Users,
} from 'lucide-react';
import { apiRequest, formatDate } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import {
  GlassButton,
  GlassCard,
  GlassInput,
  GlassSelect,
  GlassTextarea,
  LoadingSpinner,
  StatCard,
  StatusBadge,
  cx,
} from '../components/ui/Glass';

type LearningMethod = 'Physical Classes' | 'Online Classes' | 'Both';
type QualificationStatus = string;

interface Skill {
  skillId: string;
  name: string;
  category: string;
  description?: string;
  isActive: boolean;
}
interface Community {
  communityId: string;
  name: string;
  description: string;
  location: string;
  leaderId: string;
  leaderUsername: string;
  inviteCode: string;
  inviteUrl: string;
  preferredLearningMethod: LearningMethod;
  totalMembers: number;
  totalQualifyingPoints: number;
  qualificationTarget: number;
  qualificationStatus: QualificationStatus;
  qualificationMilestoneLocked: boolean;
  qualifiedAt: string | null;
  createdAt: string;
}
interface Membership {
  membershipId: string;
  communityId: string;
  userId: string;
  fullName: string;
  email: string;
  selectedSkillId: string;
  selectedSkillName: string;
  pointsBaselineAtJoin: number;
  qualifyingPoints: number;
  joinedAt: string;
  learningMethod: LearningMethod;
  tutorAssignmentStatus: string;
  trainingStatus: string;
  certificateStatus: string;
}
interface Contribution {
  contributionId: string;
  communityId: string;
  userId: string;
  originalPointsTransactionId: string;
  pointsAmount: number;
  contributionStatus: 'credited' | 'reversed';
  createdAt: string;
}
interface Certificate {
  certificateId: string;
  certificateNumber: string;
  verificationCode: string;
  skillName: string;
  communityName: string;
  issuedAt: string;
  verificationUrl: string;
  memberName: string;
}
interface Dashboard {
  lifetimePoints: number;
  skills: Skill[];
  myCommunities: Array<{ membership: Membership; community: Community | null }>;
  ledCommunities: Community[];
  contributions: Contribution[];
  certificates: Certificate[];
  training: Array<{ recordId: string; communityId: string; skillId: string; attendancePercent: number; assessmentScore: number | null; completionStatus: string; tutorFeedback?: string }>;
  qualificationTarget: number;
}
interface CommunityDetail {
  community: Community;
  members: Membership[];
  tutorAssignments: Array<{ assignmentId: string; skillName: string; tutorName: string; schedule: string; startDate: string; status: string }>;
  trainingRecords: Array<{ userId: string; completionStatus: string; attendancePercent: number; assessmentScore: number | null }>;
}

type SubPage = 'overview' | 'create' | 'join' | 'learning' | 'progress' | 'certificates';

function SelectField({
  label, value, onChange, options, className, disabled,
}: {
  label?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  options: Array<{ value: string; label: string }>;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <GlassSelect label={label} value={value} onChange={onChange} className={className} disabled={disabled}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </GlassSelect>
  );
}

function Metric({ label, value, icon: Icon, accent = 'burgundy' }: { label: string; value: string; icon: typeof Award; accent?: 'burgundy' | 'gold' | 'emerald' | 'dustyRose' | 'teal' }) {
  return <StatCard label={label} value={value} icon={<Icon className="h-4 w-4" />} accent={accent} />;
}

const TABS: Array<{ id: SubPage; label: string; icon: typeof BookOpen }> = [
  { id: 'overview', label: 'Community Overview', icon: BookOpen },
  { id: 'create', label: 'Create a Community', icon: GraduationCap },
  { id: 'join', label: 'Join a Community', icon: Link2 },
  { id: 'learning', label: 'My Learning', icon: ClipboardCheck },
  { id: 'progress', label: 'Community Progress', icon: Trophy },
  { id: 'certificates', label: 'Certificates', icon: Award },
];

export function SkillAcquisitionPage() {
  const { inviteCode } = useParams<{ inviteCode?: string }>();
  const navigate = useNavigate();
  const { profile } = useAuth();
  const [tab, setTab] = useState<SubPage>('overview');
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState<CommunityDetail | null>(null);
  const [selectedCommunityId, setSelectedCommunityId] = useState<string>('');
  const [joinCode, setJoinCode] = useState(inviteCode ?? '');
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [skillSearch, setSkillSearch] = useState('');
  const [selectedSkillId, setSelectedSkillId] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', location: '', preferredLearningMethod: 'Physical Classes' as LearningMethod, coverImageUrl: '' });

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiRequest<{ dashboard: Dashboard }>('/skill-acquisition/dashboard');
      setDashboard(res.dashboard);
      if (!selectedCommunityId) {
        const first = res.dashboard.myCommunities[0]?.community?.communityId ?? res.dashboard.ledCommunities[0]?.communityId;
        if (first) setSelectedCommunityId(first);
      }
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load Skill Acquisition.');
    } finally {
      setLoading(false);
    }
  }, [selectedCommunityId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (inviteCode) {
      setJoinCode(inviteCode);
      setTab('join');
      loadPreview(inviteCode);
    }
  }, [inviteCode]);

  useEffect(() => {
    if (!selectedCommunityId) return;
    apiRequest<CommunityDetail>(`/communities/${selectedCommunityId}`)
      .then(setDetail)
      .catch(() => setDetail(null));
  }, [selectedCommunityId, dashboard?.myCommunities.length, dashboard?.ledCommunities.length]);

  async function loadPreview(code: string) {
    const clean = code.trim();
    if (!clean) return;
    try {
      const res = await apiRequest<{ preview: Record<string, unknown> }>(`/communities/preview/${encodeURIComponent(clean)}`, { requireAuth: false });
      setPreview(res.preview);
      setError('');
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : 'Invitation not found.');
    }
  }

  const activeCommunities = useMemo(() => {
    const map = new Map<string, Community>();
    dashboard?.ledCommunities.forEach((c) => map.set(c.communityId, c));
    dashboard?.myCommunities.forEach((m) => m.community && map.set(m.community.communityId, m.community));
    return [...map.values()];
  }, [dashboard]);

  const myMembership = dashboard?.myCommunities.find((m) => m.community?.communityId === selectedCommunityId)?.membership;
  const displayedCommunity = detail?.community ?? activeCommunities.find((c) => c.communityId === selectedCommunityId) ?? null;
  const progressPercent = displayedCommunity
    ? Math.min(100, (displayedCommunity.totalQualifyingPoints / displayedCommunity.qualificationTarget) * 100)
    : 0;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest<{ community: Community }>('/communities', { method: 'POST', body: form });
      setNotice(`${res.community.name} is ready! Share your invitation link below.`);
      setForm({ name: '', description: '', location: '', preferredLearningMethod: 'Physical Classes', coverImageUrl: '' });
      setSelectedCommunityId(res.community.communityId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create community.');
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin() {
    if (!selectedSkillId) {
      setError('Please choose one skill before joining.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest<{ membership: Membership }>('/communities/join', {
        method: 'POST',
        body: { inviteCode: joinCode, skillId: selectedSkillId },
      });
      setNotice(`You joined successfully and selected ${res.membership.selectedSkillName}.`);
      setSelectedCommunityId(res.membership.communityId);
      setPreview(null);
      setJoinCode('');
      setSelectedSkillId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join community.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLearningMethod(method: LearningMethod) {
    if (!displayedCommunity) return;
    setBusy(true);
    try {
      await apiRequest(`/communities/${displayedCommunity.communityId}/learning-method`, {
        method: 'PATCH',
        body: { preferredLearningMethod: method },
      });
      setNotice('Preferred teaching arrangement updated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update learning method.');
    } finally {
      setBusy(false);
    }
  }

  const copyLink = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setNotice('Invitation link copied.'); } catch { setNotice('Copy the link shown below.'); }
  };

  const shareWhatsApp = (url: string, name: string) => {
    window.open(`https://wa.me/?text=${encodeURIComponent(`Join the ${name} learning community on ENA: ${url}`)}`, '_blank', 'noopener,noreferrer');
  };

  const filteredSkills = (dashboard?.skills ?? []).filter((s) => {
    const q = skillSearch.toLowerCase();
    return !q || s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q);
  });
  const groupedSkills = useMemo(() => {
    const groups = new Map<string, Skill[]>();
    filteredSkills.forEach((s) => groups.set(s.category, [...(groups.get(s.category) ?? []), s]));
    return [...groups.entries()];
  }, [filteredSkills]);

  if (loading) return <LoadingSpinner label="Loading Skill Acquisition..." />;

  return (
    <div className="space-y-6">
      {/* Header */}
      <GlassCard strong className="p-5 sm:p-6 relative overflow-hidden">
        <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-burgundy/10 blur-3xl pointer-events-none" />
        <div className="flex flex-wrap items-start justify-between gap-4 relative">
          <div className="flex items-start gap-3">
            <div className="h-12 w-12 rounded-2xl bg-burgundy/15 dark:bg-gold/15 border border-gold/40 flex items-center justify-center text-burgundy dark:text-gold">
              <GraduationCap className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-burgundy dark:text-dusty-rose">Skill Acquisition</h1>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 max-w-2xl">
                Learn a practical skill with your community. Your existing $20 membership keeps earning referral bonuses while your community builds 300 verified qualifying points for professional tutors.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs px-3 py-2 rounded-xl glass-panel-subtle border border-gold/30">
            <Award className="h-4 w-4 text-burgundy dark:text-gold" />
            <span>Verified referral points: <strong>{dashboard?.lifetimePoints ?? 0}</strong></span>
          </div>
        </div>
        <div className="mt-4 rounded-xl bg-burgundy/5 dark:bg-white/5 border border-burgundy/10 dark:border-white/10 p-3 text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <strong>How points work:</strong> Referral earnings are your existing cash rewards. Community qualifying points are a separate, non-withdrawable measure used only to unlock tutors. Only verified referral points earned <em>after</em> you join a community count. Paying $20 never grants community points automatically.
        </div>
      </GlassCard>

      {/* Sub-navigation */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => { setTab(id); setError(''); setNotice(''); }}
            className={cx(
              'shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border transition cursor-pointer',
              tab === id
                ? 'bg-burgundy text-pearl border-gold/50 shadow-md shadow-burgundy/20'
                : 'glass-panel-subtle text-slate-600 dark:text-slate-300 border-burgundy/10 dark:border-white/10 hover:bg-white/60 dark:hover:bg-white/10'
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {error && <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 px-4 py-3 text-xs">{error}</div>}
      {notice && <div className="rounded-xl bg-emerald-teal/10 border border-emerald-teal/30 text-emerald-800 dark:text-emerald-200 px-4 py-3 text-xs flex items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0" />{notice}</div>}

      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Metric label="My Verified Points" value={String(dashboard?.lifetimePoints ?? 0)} icon={Award} />
            <Metric label="My Communities" value={String(activeCommunities.length)} icon={Users} accent="dustyRose" />
            <Metric label="Qualifying Target" value="300 pts" icon={Trophy} accent="gold" />
            <Metric label="Certificates" value={String(dashboard?.certificates.length ?? 0)} icon={Award} accent="teal" />
          </div>

          {activeCommunities.length === 0 ? (
            <GlassCard className="p-8 text-center space-y-3">
              <GraduationCap className="h-10 w-10 mx-auto text-burgundy/40 dark:text-gold/40" />
              <h2 className="font-semibold text-burgundy dark:text-dusty-rose">No community yet</h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">Activate your account with $20, then create a community or join one with an invitation link to choose your skill.</p>
              <div className="flex justify-center gap-2 pt-2">
                <GlassButton onClick={() => setTab('create')}>Create a Community</GlassButton>
                <GlassButton variant="secondary" onClick={() => setTab('join')}>Join a Community</GlassButton>
              </div>
            </GlassCard>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {activeCommunities.map((c) => (
                <GlassCard key={c.communityId} className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold text-burgundy dark:text-dusty-rose">{c.name}</h3>
                      <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-1"><MapPin className="h-3 w-3" />{c.location} · {c.preferredLearningMethod}</div>
                    </div>
                    <StatusBadge status={c.qualificationStatus} />
                  </div>
                  <div className="flex justify-between text-xs font-medium"><span>{c.totalQualifyingPoints} / 300 points</span><span>{Math.min(100, (c.totalQualifyingPoints / 300) * 100).toFixed(2)}%</span></div>
                  <div className="h-2.5 rounded-full bg-slate-200/70 dark:bg-white/10 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-burgundy to-gold transition-all duration-700" style={{ width: `${Math.min(100, (c.totalQualifyingPoints / 300) * 100)}%` }} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span><Users className="h-3 w-3 inline mr-1" />{c.totalMembers} members</span>
                    <button onClick={() => { setSelectedCommunityId(c.communityId); setTab('progress'); }} className="text-burgundy dark:text-gold font-semibold hover:underline cursor-pointer">View progress →</button>
                  </div>
                </GlassCard>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'create' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <GlassCard className="p-5">
            <h2 className="font-semibold text-burgundy dark:text-dusty-rose mb-1">Create a learning community</h2>
            <p className="text-xs text-slate-500 mb-4">Activated members can lead one community and invite others to learn together.</p>
            {dashboard?.ledCommunities.length ? (
              <div className="space-y-3">
                <div className="rounded-xl bg-burgundy/10 border border-gold/30 p-4 text-xs">
                  You already lead <strong>{dashboard.ledCommunities[0].name}</strong>.
                </div>
                <div className="flex flex-wrap gap-2">
                  <GlassButton size="sm" onClick={() => copyLink(dashboard.ledCommunities[0].inviteUrl)}><Link2 className="h-3.5 w-3.5" />Copy invite link</GlassButton>
                  <GlassButton size="sm" variant="secondary" onClick={() => shareWhatsApp(dashboard.ledCommunities[0].inviteUrl, dashboard.ledCommunities[0].name)}><Share2 className="h-3.5 w-3.5" />Share on WhatsApp</GlassButton>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreate} className="space-y-3">
                <GlassInput label="Community Name" required placeholder="e.g. Shomolu" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                <GlassTextarea label="Description (optional)" rows={3} placeholder="What is your community about?" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                <GlassInput label="Community Location" required placeholder="e.g. Lagos, Nigeria" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
                <SelectField
                  label="Preferred Learning Method"
                  value={form.preferredLearningMethod}
                  onChange={(e) => setForm({ ...form, preferredLearningMethod: e.target.value as LearningMethod })}
                  options={[
                    { value: 'Physical Classes', label: 'Physical Classes' },
                    { value: 'Online Classes', label: 'Online Classes' },
                    { value: 'Both', label: 'Both (subject to admin approval)' },
                  ]}
                />
                <GlassInput label="Cover Image URL (optional)" placeholder="https://..." value={form.coverImageUrl} onChange={(e) => setForm({ ...form, coverImageUrl: e.target.value })} />
                <GlassButton type="submit" loading={busy} className="w-full">Create Community & Get Invite Link</GlassButton>
              </form>
            )}
          </GlassCard>
          <GlassCard subtle className="p-5 space-y-3">
            <h3 className="font-semibold text-burgundy dark:text-dusty-rose">What happens next?</h3>
            <ul className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 list-disc pl-4">
              <li>Your unique community ID and invitation link are generated instantly.</li>
              <li>You become the Community Leader and coordinate members and learning preferences.</li>
              <li>Members choose exactly one skill when joining; only administrators can change it.</li>
              <li>Verified referral points earned after joining count toward the 300-point tutor target.</li>
              <li>Once 300 points are reached, qualification is recorded permanently and your community enters the tutor allocation queue.</li>
            </ul>
          </GlassCard>
        </div>
      )}

      {tab === 'join' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <GlassCard className="p-5 space-y-4">
            <h2 className="font-semibold text-burgundy dark:text-dusty-rose">Join with an invitation code</h2>
            <div className="flex gap-2">
              <GlassInput placeholder="Enter invite code or paste link" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} className="flex-1" />
              <GlassButton variant="secondary" onClick={() => loadPreview(joinCode)}>Preview</GlassButton>
            </div>
            <p className="text-[11px] text-slate-500">You will see the community details and available skills before confirming. Your $20 membership already covers participation — no extra fee.</p>
          </GlassCard>

          {preview && (
            <GlassCard strong className="p-5 space-y-4">
              {(() => {
                const c = preview.community as Community;
                return (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-lg font-bold text-burgundy dark:text-dusty-rose">{c.name}</h3>
                        <div className="text-xs text-slate-500 mt-0.5"><MapPin className="h-3 w-3 inline mr-1" />{c.location} · Led by @{c.leaderUsername}</div>
                      </div>
                      <StatusBadge status={c.qualificationStatus} />
                    </div>
                    {c.description && <p className="text-xs text-slate-600 dark:text-slate-300">{c.description}</p>}
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl glass-panel-subtle p-2"><div className="text-sm font-bold">{String(preview.memberCount)}</div><div className="text-[10px] text-slate-500">Members</div></div>
                      <div className="rounded-xl glass-panel-subtle p-2"><div className="text-sm font-bold">{String(preview.totalCommunityPoints)}/300</div><div className="text-[10px] text-slate-500">Points</div></div>
                      <div className="rounded-xl glass-panel-subtle p-2"><div className="text-sm font-bold">{c.preferredLearningMethod}</div><div className="text-[10px] text-slate-500">Method</div></div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-semibold">Choose ONE skill</span>
                        <div className="relative"><Search className="h-3.5 w-3.5 absolute left-2 top-2.5 text-slate-400" /><input value={skillSearch} onChange={(e) => setSkillSearch(e.target.value)} placeholder="Search skills" className="pl-7 pr-2 py-1.5 text-xs rounded-lg glass-panel-subtle w-40 outline-none" /></div>
                      </div>
                      <div className="max-h-56 overflow-y-auto space-y-3 pr-1">
                        {groupedSkills.map(([category, items]) => (
                          <div key={category}>
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-burgundy/70 dark:text-gold/70 mb-1">{category}</div>
                            <div className="grid sm:grid-cols-2 gap-1.5">
                              {items.map((s) => (
                                <button key={s.skillId} onClick={() => setSelectedSkillId(s.skillId)} className={cx('text-left px-3 py-2 rounded-xl text-xs border transition cursor-pointer', selectedSkillId === s.skillId ? 'bg-burgundy/15 border-gold text-burgundy dark:text-dusty-rose font-semibold' : 'glass-panel-subtle border-transparent hover:border-gold/40')}>
                                  {s.name}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <GlassButton onClick={handleJoin} loading={busy} className="w-full">Confirm Membership & Skill</GlassButton>
                    <p className="text-[10px] text-slate-500 text-center">Your selected skill is saved permanently. Only an administrator can change it with an audit record.</p>
                  </>
                );
              })()}
            </GlassCard>
          )}
        </div>
      )}

      {tab === 'learning' && (
        <div className="space-y-4">
          {dashboard?.myCommunities.length === 0 ? <GlassCard className="p-8 text-center text-xs text-slate-500">Join a community to see your learning path.</GlassCard> : (
            dashboard?.myCommunities.map(({ membership: m, community: c }) => (
              <GlassCard key={m.membershipId} className="p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500">{c?.name ?? m.communityId}</div>
                    <h3 className="font-semibold text-burgundy dark:text-dusty-rose flex items-center gap-2"><BookOpen className="h-4 w-4" />{m.selectedSkillName}</h3>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <StatusBadge status={m.tutorAssignmentStatus} />
                    <StatusBadge status={m.trainingStatus} />
                    <StatusBadge status={m.certificateStatus} />
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-xl glass-panel-subtle p-2.5"><div className="text-[10px] text-slate-500">Points at Join</div><div className="font-semibold">{m.pointsBaselineAtJoin}</div></div>
                  <div className="rounded-xl glass-panel-subtle p-2.5"><div className="text-[10px] text-slate-500">My Contribution</div><div className="font-semibold text-emerald-teal">{m.qualifyingPoints}</div></div>
                  <div className="rounded-xl glass-panel-subtle p-2.5"><div className="text-[10px] text-slate-500">Joined</div><div className="font-semibold">{formatDate(m.joinedAt)}</div></div>
                  <div className="rounded-xl glass-panel-subtle p-2.5"><div className="text-[10px] text-slate-500">Learning Mode</div><div className="font-semibold">{m.learningMethod}</div></div>
                </div>
                {dashboard.training.filter((t) => t.communityId === m.communityId && t.skillId === m.selectedSkillId).map((t) => (
                  <div key={t.recordId} className="rounded-xl bg-burgundy/5 dark:bg-white/5 p-3 text-xs space-y-1">
                    <div className="flex justify-between"><span>Attendance: {t.attendancePercent}%</span><span>Score: {t.assessmentScore ?? '—'}</span><strong>{t.completionStatus}</strong></div>
                    {t.tutorFeedback && <div className="text-slate-500">Tutor feedback: {t.tutorFeedback}</div>}
                  </div>
                ))}
              </GlassCard>
            ))
          )}
        </div>
      )}

      {tab === 'progress' && (
        <div className="space-y-4">
          {activeCommunities.length > 0 && (
            <GlassCard subtle className="p-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-500">Community:</span>
              <SelectField value={selectedCommunityId} onChange={(e) => setSelectedCommunityId(e.target.value)} options={activeCommunities.map((c) => ({ value: c.communityId, label: c.name }))} className="min-w-[180px]" />
            </GlassCard>
          )}
          {displayedCommunity ? (
            <GlassCard strong className="p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-burgundy dark:text-dusty-rose">{displayedCommunity.name}</h2>
                  <div className="text-xs text-slate-500"><MapPin className="h-3 w-3 inline mr-1" />{displayedCommunity.location} · Led by @{displayedCommunity.leaderUsername}</div>
                </div>
                <StatusBadge status={displayedCommunity.qualificationStatus} />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Metric label="Qualifying Points" value={`${displayedCommunity.totalQualifyingPoints} / ${displayedCommunity.qualificationTarget}`} icon={Trophy} accent="gold" />
                <Metric label="Progress" value={`${progressPercent.toFixed(2)}%`} icon={Trophy} accent="burgundy" />
                <Metric label="Members" value={String(displayedCommunity.totalMembers)} icon={Users} accent="dustyRose" />
                <Metric label="Points Remaining" value={String(Math.max(0, displayedCommunity.qualificationTarget - displayedCommunity.totalQualifyingPoints))} icon={ClipboardCheck} accent="teal" />
              </div>
              <div>
                <div className="h-3.5 rounded-full bg-slate-200/70 dark:bg-white/10 overflow-hidden">
                  <div className="h-full rounded-full bg-gradient-to-r from-burgundy via-dusty-rose to-gold transition-all duration-1000" style={{ width: `${progressPercent}%` }} />
                </div>
                <div className="text-right text-xs font-semibold text-burgundy dark:text-gold mt-1.5">{displayedCommunity.totalQualifyingPoints} / {displayedCommunity.qualificationTarget} points</div>
              </div>

              {displayedCommunity.leaderId === profile?.uid && (
                <div className="rounded-xl glass-panel-subtle p-3 space-y-2">
                  <div className="text-xs font-semibold">Your invitation link (Leader)</div>
                  <div className="flex flex-wrap gap-2">
                    <code className="text-[11px] flex-1 truncate bg-white/50 dark:bg-black/20 px-2 py-1.5 rounded-lg">{displayedCommunity.inviteUrl}</code>
                    <GlassButton size="sm" onClick={() => copyLink(displayedCommunity.inviteUrl)}><Link2 className="h-3.5 w-3.5" />Copy</GlassButton>
                    <GlassButton size="sm" variant="secondary" onClick={() => shareWhatsApp(displayedCommunity.inviteUrl, displayedCommunity.name)}><Share2 className="h-3.5 w-3.5" />WhatsApp</GlassButton>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] text-slate-500">Preferred teaching arrangement:</span>
                    {(['Physical Classes', 'Online Classes', 'Both'] as LearningMethod[]).map((m) => (
                      <button key={m} disabled={busy} onClick={() => handleLearningMethod(m)} className={cx('px-2.5 py-1 rounded-lg text-[11px] border cursor-pointer', displayedCommunity.preferredLearningMethod === m ? 'bg-burgundy text-pearl border-gold' : 'glass-panel-subtle border-transparent')}>{m}</button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold mb-2">Member contribution leaderboard</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead><tr className="text-left text-slate-500 border-b border-burgundy/10 dark:border-white/10"><th className="py-2 pr-3">Member</th><th className="py-2 pr-3">Selected Skill</th><th className="py-2 text-right">Contribution</th></tr></thead>
                    <tbody>
                      {(detail?.members ?? []).map((m) => (
                        <tr key={m.membershipId} className="border-b border-burgundy/5 dark:border-white/5">
                          <td className="py-2 pr-3 font-medium">{m.userId === profile?.uid ? `${m.fullName} (You)` : m.fullName}</td>
                          <td className="py-2 pr-3 text-slate-500">{m.selectedSkillName}</td>
                          <td className="py-2 text-right font-semibold text-emerald-teal">{m.qualifyingPoints}</td>
                        </tr>
                      ))}
                      {(detail?.members.length ?? 0) === 0 && <tr><td colSpan={3} className="py-4 text-center text-slate-500">No members yet. Share your invite link!</td></tr>}
                    </tbody>
                  </table>
                </div>
                {myMembership && <p className="text-[11px] text-slate-500 mt-2">Your personal contribution: <strong>{myMembership.qualifyingPoints}</strong> points (baseline at join: {myMembership.pointsBaselineAtJoin}).</p>}
              </div>
              {detail?.tutorAssignments.length ? (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">Tutor assignments</h3>
                  {detail.tutorAssignments.map((a) => (
                    <div key={a.assignmentId} className="rounded-xl glass-panel-subtle p-3 text-xs flex flex-wrap justify-between gap-2">
                      <span><strong>{a.skillName}</strong> · {a.tutorName}</span>
                      <span className="text-slate-500">{a.schedule} · starts {formatDate(a.startDate)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </GlassCard>
          ) : <GlassCard className="p-8 text-center text-xs text-slate-500">Create or join a community to track progress.</GlassCard>}
        </div>
      )}

      {tab === 'certificates' && (
        <div className="space-y-4">
          {(dashboard?.certificates.length ?? 0) === 0 ? (
            <GlassCard className="p-8 text-center space-y-2">
              <Award className="h-10 w-10 mx-auto text-burgundy/40 dark:text-gold/40" />
              <h3 className="font-semibold">No certificates yet</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">Certificates are issued only after completing your assigned training, meeting attendance requirements and passing a verified assessment.</p>
            </GlassCard>
          ) : dashboard?.certificates.map((cert) => (
            <GlassCard key={cert.certificateId} className="p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-11 w-11 rounded-xl bg-gold/20 border border-gold/50 flex items-center justify-center text-burgundy dark:text-gold"><Award className="h-5 w-5" /></div>
                <div>
                  <h3 className="font-semibold text-burgundy dark:text-dusty-rose">Certificate in {cert.skillName}</h3>
                  <div className="text-[11px] text-slate-500">{cert.communityName} · {cert.certificateNumber} · Issued {formatDate(cert.issuedAt)}</div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <GlassButton size="sm" variant="secondary" onClick={() => window.open(cert.verificationUrl, '_blank', 'noopener,noreferrer')}>Verify</GlassButton>
                <GlassButton size="sm" onClick={() => window.print()}>Download / Print Certificate</GlassButton>
              </div>
            </GlassCard>
          ))}
        </div>
      )}

      <div className="text-center">
        <button onClick={() => navigate('/')} className="text-xs text-slate-500 hover:text-burgundy dark:hover:text-gold cursor-pointer">← Back to Dashboard</button>
      </div>
    </div>
  );
}
