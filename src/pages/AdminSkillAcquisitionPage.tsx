import { useCallback, useEffect, useMemo, useState } from 'react';
import { Award, Download, GraduationCap, Search, Users } from 'lucide-react';
import { apiRequest, downloadAuthorizedCsv, formatDate } from '../lib/api';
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

interface CommunityRow {
  communityId: string;
  name: string;
  location: string;
  leaderUsername: string;
  totalMembers: number;
  totalQualifyingPoints: number;
  qualificationTarget: number;
  qualificationStatus: string;
  preferredLearningMethod: string;
  distinctSkills: number;
  createdAt: string;
  inviteUrl: string;
  qualificationMilestoneLocked?: boolean;
}
interface Skill {
  skillId: string;
  name: string;
  category: string;
  description?: string;
  isActive: boolean;
}
interface MemberRow {
  membershipId: string;
  userId: string;
  fullName: string;
  email: string;
  phone?: string | null;
  selectedSkillId: string;
  selectedSkillName: string;
  pointsBaselineAtJoin: number;
  qualifyingPoints: number;
  joinedAt: string;
  tutorAssignmentStatus: string;
  trainingStatus: string;
  certificateStatus: string;
}
interface Details {
  community: CommunityRow & { description: string; qualificationMilestoneLocked: boolean; qualifiedAt: string | null };
  members: MemberRow[];
  contributions: Array<{ contributionId: string; userId: string; originalPointsTransactionId: string; pointsAmount: number; contributionStatus: string; reversedAt?: string | null; createdAt: string }>;
  tutorAssignments: Array<{ assignmentId: string; skillName: string; tutorName: string; learningMethod: string; schedule: string; startDate: string; completionDate?: string | null; status: string }>;
  trainingRecords: Array<{ userId: string; attendancePercent: number; assessmentScore: number | null; completionStatus: string }>;
  certificates: Array<{ userId: string; certificateNumber: string; skillName: string; issuedAt: string }>;
}

const STATUSES = [
  'Awaiting Qualification', 'Qualified – Awaiting Tutor Assignment', 'Tutor Assigned',
  'Training Scheduled', 'Training in Progress', 'Assessment Pending', 'Training Completed', 'Archived',
];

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

export function AdminSkillAcquisitionPage() {
  const [tab, setTab] = useState<'communities' | 'skills'>('communities');
  const [communities, setCommunities] = useState<CommunityRow[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [details, setDetails] = useState<Details | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [skillFilter, setSkillFilter] = useState('all');
  const [skillForm, setSkillForm] = useState({ name: '', category: 'Technology', description: '' });
  const [tutorForm, setTutorForm] = useState({ skillId: '', tutorName: '', learningMethod: 'Online Classes', schedule: '', startDate: '' });
  const [trainingForm, setTrainingForm] = useState({ userId: '', attendancePercent: 90, assessmentScore: 80, passed: true, tutorVerified: true, tutorFeedback: '' });

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const [c, s] = await Promise.all([
        apiRequest<{ items: CommunityRow[] }>('/admin/skill-acquisition/communities'),
        apiRequest<{ skills: Skill[] }>('/admin/skill-acquisition/skills'),
      ]);
      setCommunities(c.items);
      setSkills(s.skills);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load Skill Acquisition data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const loadDetails = useCallback(async (id: string) => {
    if (!id) return;
    try {
      setDetails(await apiRequest<Details>(`/admin/skill-acquisition/communities/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load community details.');
    }
  }, []);

  useEffect(() => { if (selectedId) loadDetails(selectedId); }, [selectedId, loadDetails]);

  const filtered = useMemo(() => communities.filter((c) => {
    const q = search.toLowerCase();
    return (!q || c.name.toLowerCase().includes(q) || c.location.toLowerCase().includes(q) || c.leaderUsername.toLowerCase().includes(q)) &&
      (statusFilter === 'all' || c.qualificationStatus === statusFilter);
  }), [communities, search, statusFilter]);

  async function act(fn: () => Promise<unknown>, success: string) {
    try {
      setBusy(true); setError(''); setNotice('');
      await fn();
      setNotice(success);
      await load();
      if (selectedId) await loadDetails(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed.');
    } finally { setBusy(false); }
  }

  async function exportCsv(query: string) {
    await act(() => downloadAuthorizedCsv(`/admin/skill-acquisition/export.csv${query}`, 'ena-skill-acquisition.csv'), 'CSV exported and logged.');
  }

  if (loading) return <LoadingSpinner label="Loading Skill Acquisition Management..." />;

  return (
    <div className="space-y-6">
      <GlassCard strong className="p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-2xl bg-burgundy/15 dark:bg-gold/15 border border-gold/40 flex items-center justify-center text-burgundy dark:text-gold"><GraduationCap className="h-5 w-5" /></div>
          <div>
            <h1 className="text-xl font-bold text-burgundy dark:text-dusty-rose">Skill Acquisition Management</h1>
            <p className="text-xs text-slate-500">Communities, qualifying points, tutor allocation, training and certificates.</p>
          </div>
        </div>
        <div className="flex gap-2">
          <GlassButton size="sm" variant={tab === 'communities' ? 'primary' : 'secondary'} onClick={() => setTab('communities')}>Communities</GlassButton>
          <GlassButton size="sm" variant={tab === 'skills' ? 'primary' : 'secondary'} onClick={() => setTab('skills')}>Skill Catalogue</GlassButton>
        </div>
      </GlassCard>

      {error && <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 px-4 py-3 text-xs">{error}</div>}
      {notice && <div className="rounded-xl bg-emerald-teal/10 border border-emerald-teal/30 text-emerald-800 dark:text-emerald-200 px-4 py-3 text-xs">{notice}</div>}

      {tab === 'communities' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Metric label="Communities" value={String(communities.length)} icon={GraduationCap} />
            <Metric label="Qualified" value={String(communities.filter((c) => c.qualificationMilestoneLocked || c.totalQualifyingPoints >= 300).length)} icon={Award} accent="gold" />
            <Metric label="Total Members" value={String(communities.reduce((s, c) => s + c.totalMembers, 0))} icon={Users} accent="dustyRose" />
            <Metric label="Total Qualifying Points" value={String(communities.reduce((s, c) => s + c.totalQualifyingPoints, 0))} icon={Award} accent="teal" />
          </div>

          <GlassCard className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative"><Search className="h-3.5 w-3.5 absolute left-2.5 top-3 text-slate-400" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search communities" className="pl-8 pr-3 py-2 text-xs rounded-xl glass-panel-subtle outline-none w-52" /></div>
                <SelectField value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} options={[{ value: 'all', label: 'All statuses' }, ...STATUSES.map((s) => ({ value: s, label: s }))]} className="text-xs" />
              </div>
              <div className="flex flex-wrap gap-2">
                <GlassButton size="sm" variant="secondary" onClick={() => exportCsv(`?status=${encodeURIComponent(statusFilter === 'all' ? '' : statusFilter)}`)}><Download className="h-3.5 w-3.5" />Download All CSV</GlassButton>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-burgundy/10 dark:border-white/10">
                    <th className="py-2 pr-3">ID</th><th className="py-2 pr-3">Name</th><th className="py-2 pr-3">Location</th>
                    <th className="py-2 pr-3">Leader</th><th className="py-2 pr-3">Members</th><th className="py-2 pr-3">Points</th>
                    <th className="py-2 pr-3">Remaining</th><th className="py-2 pr-3">%</th><th className="py-2 pr-3">Method</th>
                    <th className="py-2 pr-3">Skills</th><th className="py-2 pr-3">Status</th><th className="py-2">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((c) => {
                    const pct = Math.min(100, (c.totalQualifyingPoints / 300) * 100);
                    return (
                      <tr key={c.communityId} className={cx('border-b border-burgundy/5 dark:border-white/5 hover:bg-burgundy/5 cursor-pointer', selectedId === c.communityId && 'bg-burgundy/10')} onClick={() => setSelectedId(c.communityId)}>
                        <td className="py-2 pr-3 font-mono text-[10px]">{c.communityId}</td>
                        <td className="py-2 pr-3 font-semibold text-burgundy dark:text-dusty-rose">{c.name}</td>
                        <td className="py-2 pr-3">{c.location}</td>
                        <td className="py-2 pr-3">@{c.leaderUsername}</td>
                        <td className="py-2 pr-3">{c.totalMembers}</td>
                        <td className="py-2 pr-3 font-semibold">{c.totalQualifyingPoints}/300</td>
                        <td className="py-2 pr-3">{Math.max(0, 300 - c.totalQualifyingPoints)}</td>
                        <td className="py-2 pr-3">{pct.toFixed(2)}%</td>
                        <td className="py-2 pr-3">{c.preferredLearningMethod}</td>
                        <td className="py-2 pr-3">{c.distinctSkills}</td>
                        <td className="py-2 pr-3"><StatusBadge status={c.qualificationStatus} /></td>
                        <td className="py-2 text-[10px] text-slate-500">{formatDate(c.createdAt)}</td>
                      </tr>
                    );
                  })}
                  {filtered.length === 0 && <tr><td colSpan={12} className="py-8 text-center text-slate-500">No communities yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </GlassCard>

          {details && (
            <div className="space-y-4">
              <GlassCard strong className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-burgundy dark:text-dusty-rose">{details.community.name}</h2>
                    <div className="text-xs text-slate-500">{details.community.communityId} · {details.community.location} · Led by @{details.community.leaderUsername} · Created {formatDate(details.community.createdAt)}</div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <GlassButton size="sm" onClick={() => exportCsv(`?communityId=${encodeURIComponent(details.community.communityId)}`)}><Download className="h-3.5 w-3.5" />Download Community CSV</GlassButton>
                  </div>
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <Metric label="Qualifying Points" value={`${details.community.totalQualifyingPoints}/300`} icon={Award} accent="gold" />
                  <Metric label="Members" value={String(details.members.length)} icon={Users} accent="dustyRose" />
                  <Metric label="Distinct Skills" value={String(new Set(details.members.map((m) => m.selectedSkillId)).size)} icon={GraduationCap} accent="teal" />
                  <Metric label="Method" value={details.community.preferredLearningMethod} icon={GraduationCap} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold">Training stage:</span>
                  <SelectField
                    value={details.community.qualificationStatus}
                    disabled={busy}
                    onChange={(e) => act(() => apiRequest(`/admin/skill-acquisition/communities/${details.community.communityId}/status`, { method: 'PATCH', body: { qualificationStatus: e.target.value } }), 'Status updated.')}
                    options={STATUSES.map((s) => ({ value: s, label: s }))}
                    className="min-w-[240px] text-xs"
                  />
                  <code className="text-[10px] text-slate-500 truncate max-w-full">{details.community.inviteUrl}</code>
                </div>
              </GlassCard>

              {/* Tutor allocation */}
              <GlassCard className="p-5 space-y-3">
                <h3 className="font-semibold text-burgundy dark:text-dusty-rose">Tutor allocation (per skill group)</h3>
                <div className="grid sm:grid-cols-5 gap-2">
                  <SelectField label="Skill" value={tutorForm.skillId} onChange={(e) => setTutorForm({ ...tutorForm, skillId: e.target.value })} options={[{ value: '', label: 'Select skill' }, ...[...new Map(details.members.map((m) => [m.selectedSkillId, m])).values()].map((m) => ({ value: m.selectedSkillId, label: `${m.selectedSkillName} (${details.members.filter((x) => x.selectedSkillId === m.selectedSkillId).length} students)` }))]} />
                  <GlassInput label="Tutor Name" value={tutorForm.tutorName} onChange={(e) => setTutorForm({ ...tutorForm, tutorName: e.target.value })} />
                  <SelectField label="Method" value={tutorForm.learningMethod} onChange={(e) => setTutorForm({ ...tutorForm, learningMethod: e.target.value })} options={['Online Classes', 'Physical Classes', 'Both'].map((v) => ({ value: v, label: v }))} />
                  <GlassInput label="Schedule" placeholder="Sat 10am-12pm" value={tutorForm.schedule} onChange={(e) => setTutorForm({ ...tutorForm, schedule: e.target.value })} />
                  <GlassInput label="Start Date" type="date" value={tutorForm.startDate} onChange={(e) => setTutorForm({ ...tutorForm, startDate: e.target.value })} />
                </div>
                <GlassButton size="sm" loading={busy} onClick={() => act(() => apiRequest('/admin/skill-acquisition/tutors', { method: 'POST', body: { ...tutorForm, communityId: details.community.communityId } }), 'Tutor assigned and members notified.')}>Assign Tutor</GlassButton>
                {details.tutorAssignments.map((a) => (
                  <div key={a.assignmentId} className="rounded-xl glass-panel-subtle p-3 text-xs flex flex-wrap justify-between gap-2">
                    <span><strong>{a.skillName}</strong> → {a.tutorName} ({a.learningMethod})</span>
                    <span className="text-slate-500">{a.schedule} · {formatDate(a.startDate)} · {a.status}</span>
                  </div>
                ))}
              </GlassCard>

              {/* Member breakdown */}
              <GlassCard className="p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-burgundy dark:text-dusty-rose flex items-center gap-2"><Users className="h-4 w-4" />Member breakdown ({details.members.length})</h3>
                  <div className="flex items-center gap-2">
                    <SelectField value={skillFilter} onChange={(e) => setSkillFilter(e.target.value)} options={[{ value: 'all', label: 'All skills' }, ...skills.map((s) => ({ value: s.skillId, label: s.name }))]} className="text-xs" />
                    <GlassButton size="sm" variant="secondary" onClick={() => exportCsv(`?communityId=${encodeURIComponent(details.community.communityId)}${skillFilter !== 'all' ? `&skillId=${encodeURIComponent(skillFilter)}` : ''}`)}><Download className="h-3.5 w-3.5" />Filtered CSV</GlassButton>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead><tr className="text-left text-slate-500 border-b border-burgundy/10 dark:border-white/10">
                      <th className="py-2 pr-2">Member</th><th className="py-2 pr-2">Email / Phone</th><th className="py-2 pr-2">Skill</th>
                      <th className="py-2 pr-2">Baseline</th><th className="py-2 pr-2">Contribution</th><th className="py-2 pr-2">Joined</th>
                      <th className="py-2 pr-2">Tutor</th><th className="py-2 pr-2">Training</th><th className="py-2 pr-2">Certificate</th><th className="py-2">Actions</th>
                    </tr></thead>
                    <tbody>
                      {details.members.filter((m) => skillFilter === 'all' || m.selectedSkillId === skillFilter).map((m) => {
                        const tr = details.trainingRecords.find((t) => t.userId === m.userId);
                        const cert = details.certificates.find((c) => c.userId === m.userId);
                        return (
                          <tr key={m.membershipId} className="border-b border-burgundy/5 dark:border-white/5">
                            <td className="py-2 pr-2"><div className="font-semibold">{m.fullName}</div><div className="text-[10px] font-mono text-slate-400">{m.userId}</div></td>
                            <td className="py-2 pr-2 text-[10px] text-slate-500">{m.email}{m.phone ? ` · ${m.phone}` : ''}</td>
                            <td className="py-2 pr-2">{m.selectedSkillName}</td>
                            <td className="py-2 pr-2">{m.pointsBaselineAtJoin}</td>
                            <td className="py-2 pr-2 font-semibold text-emerald-teal">{m.qualifyingPoints}</td>
                            <td className="py-2 pr-2 text-[10px]">{formatDate(m.joinedAt)}</td>
                            <td className="py-2 pr-2">{m.tutorAssignmentStatus}</td>
                            <td className="py-2 pr-2">{tr ? `${tr.completionStatus} (${tr.attendancePercent}%, ${tr.assessmentScore ?? '—'})` : m.trainingStatus}</td>
                            <td className="py-2 pr-2">{cert ? cert.certificateNumber : m.certificateStatus}</td>
                            <td className="py-2 flex flex-wrap gap-1">
                              <button className="text-[10px] text-burgundy dark:text-gold font-semibold hover:underline cursor-pointer" onClick={() => setTrainingForm({ ...trainingForm, userId: m.userId })}>Result</button>
                              {tr?.completionStatus === 'Passed' && !cert && (
                                <button disabled={busy} className="text-[10px] text-emerald-teal font-semibold hover:underline cursor-pointer" onClick={() => act(() => apiRequest('/admin/skill-acquisition/certificates', { method: 'POST', body: { communityId: details.community.communityId, userId: m.userId } }), 'Certificate issued.')}>Issue Cert</button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Training / assessment recording */}
                <div className="rounded-xl glass-panel-subtle p-4 space-y-3">
                  <h4 className="text-xs font-semibold">Record training & assessment result</h4>
                  <div className="grid sm:grid-cols-6 gap-2">
                    <SelectField label="Member" value={trainingForm.userId} onChange={(e) => setTrainingForm({ ...trainingForm, userId: e.target.value })} options={[{ value: '', label: 'Select member' }, ...details.members.map((m) => ({ value: m.userId, label: m.fullName }))]} />
                    <GlassInput label="Attendance %" type="number" min={0} max={100} value={trainingForm.attendancePercent} onChange={(e) => setTrainingForm({ ...trainingForm, attendancePercent: Number(e.target.value) })} />
                    <GlassInput label="Score" type="number" min={0} max={100} value={trainingForm.assessmentScore} onChange={(e) => setTrainingForm({ ...trainingForm, assessmentScore: Number(e.target.value) })} />
                    <SelectField label="Passed" value={String(trainingForm.passed)} onChange={(e) => setTrainingForm({ ...trainingForm, passed: e.target.value === 'true' })} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
                    <SelectField label="Tutor Verified" value={String(trainingForm.tutorVerified)} onChange={(e) => setTrainingForm({ ...trainingForm, tutorVerified: e.target.value === 'true' })} options={[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} />
                    <GlassInput label="Feedback" value={trainingForm.tutorFeedback} onChange={(e) => setTrainingForm({ ...trainingForm, tutorFeedback: e.target.value })} />
                  </div>
                  <GlassButton size="sm" loading={busy} onClick={() => act(() => apiRequest('/admin/skill-acquisition/training', { method: 'POST', body: { ...trainingForm, communityId: details.community.communityId } }), 'Assessment result recorded.')}>Save Assessment</GlassButton>
                </div>

                {/* Contribution audit trail */}
                <details className="rounded-xl glass-panel-subtle p-3 text-xs">
                  <summary className="font-semibold cursor-pointer">Contribution history & original ledger references ({details.contributions.length})</summary>
                  <div className="mt-2 max-h-56 overflow-y-auto space-y-1">
                    {details.contributions.map((c) => (
                      <div key={c.contributionId} className="flex flex-wrap justify-between gap-2 border-b border-burgundy/5 py-1">
                        <span>{c.userId} · {c.pointsAmount} pts · {c.contributionStatus}</span>
                        <code className="text-[10px] text-slate-500">{c.originalPointsTransactionId}</code>
                      </div>
                    ))}
                  </div>
                </details>
              </GlassCard>
            </div>
          )}
        </div>
      )}

      {tab === 'skills' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <GlassCard className="p-5 space-y-3">
            <h2 className="font-semibold text-burgundy dark:text-dusty-rose">Add a skill</h2>
            <GlassInput label="Skill Name" value={skillForm.name} onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })} />
            <SelectField label="Category" value={skillForm.category} onChange={(e) => setSkillForm({ ...skillForm, category: e.target.value })} options={['Technology', 'Business & Entrepreneurship', 'Creative Skills', 'Practical Skills'].map((v) => ({ value: v, label: v }))} />
            <GlassTextarea label="Description (optional)" rows={2} value={skillForm.description} onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })} />
            <GlassButton loading={busy} onClick={() => act(() => apiRequest('/admin/skill-acquisition/skills', { method: 'POST', body: skillForm }), 'Skill added.').then(() => setSkillForm({ name: '', category: 'Technology', description: '' }))}><Award className="h-4 w-4" />Add Skill</GlassButton>
          </GlassCard>
          <GlassCard className="p-5 space-y-2">
            <h2 className="font-semibold text-burgundy dark:text-dusty-rose mb-2">Catalogue ({skills.length})</h2>
            <div className="max-h-[520px] overflow-y-auto space-y-1.5">
              {skills.map((s) => (
                <div key={s.skillId} className="rounded-xl glass-panel-subtle p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div><div className="font-semibold">{s.name}</div><div className="text-[10px] text-slate-500">{s.category} {!s.isActive && '· Inactive'}</div></div>
                  <div className="flex gap-2">
                    <button className="text-[11px] text-burgundy dark:text-gold font-medium cursor-pointer" onClick={() => act(() => apiRequest(`/admin/skill-acquisition/skills/${s.skillId}`, { method: 'PATCH', body: { isActive: !s.isActive } }), 'Skill updated.')}>{s.isActive ? 'Deactivate' : 'Activate'}</button>
                    <button className="text-[11px] text-rose-500 font-medium cursor-pointer" onClick={() => act(() => apiRequest(`/admin/skill-acquisition/skills/${s.skillId}`, { method: 'DELETE' }), 'Skill removed.')}>Remove</button>
                  </div>
                </div>
              ))}
            </div>
          </GlassCard>
        </div>
      )}
    </div>
  );
}
