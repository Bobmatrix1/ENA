import React, { useEffect, useState } from 'react';
import { LifeBuoy, MessageSquare, Send } from 'lucide-react';
import { apiRequest, formatDate } from '../lib/api';
import type { SupportTicket } from '../types';
import {
  AlertBanner,
  EmptyState,
  GlassButton,
  GlassCard,
  GlassInput,
  GlassPicker,
  GlassTextarea,
  StatusBadge,
} from '../components/ui/Glass';

export function SupportPage() {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selected, setSelected] = useState<SupportTicket | null>(null);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('payment');
  const [priority, setPriority] = useState('normal');
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = async () => {
    const res = await apiRequest<{ items: SupportTicket[] }>('/support/tickets');
    setTickets(res.items);
    if (selected) {
      setSelected(res.items.find((t) => t.ticketId === selected.ticketId) ?? null);
    }
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  const createTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setErr(null);
    try {
      const res = await apiRequest<{ ticket: SupportTicket }>('/support/tickets', {
        method: 'POST',
        body: { subject, category, priority, message },
      });
      setSubject('');
      setMessage('');
      setSelected(res.ticket);
      await load();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to create ticket.');
    } finally {
      setCreating(false);
    }
  };

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !reply.trim()) return;
    const res = await apiRequest<{ ticket: SupportTicket }>(
      `/support/tickets/${encodeURIComponent(selected.ticketId)}/reply`,
      { method: 'POST', body: { message: reply.trim() } }
    );
    setSelected(res.ticket);
    setReply('');
    await load();
  };

  return (
    <div className="space-y-6">
      {err && <AlertBanner tone="error" title="Error" message={err} />}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <GlassCard className="p-6 space-y-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <LifeBuoy className="h-5 w-5 text-gold" />
            New Support Ticket
          </h2>
          <form onSubmit={createTicket} className="space-y-3">
            <GlassInput
              label="Subject"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Brief summary"
            />
            <div className="grid grid-cols-2 gap-3">
              <GlassPicker
                label="Category"
                value={category}
                onChange={setCategory}
                options={[
                  { value: 'payment', label: 'Deposit / Payment' },
                  { value: 'withdrawal', label: 'Withdrawal' },
                  { value: 'account', label: 'Account' },
                  { value: 'rewards', label: 'Rewards' },
                  { value: 'security', label: 'Security' },
                  { value: 'other', label: 'Other' },
                ]}
              />
              <GlassPicker
                label="Priority"
                value={priority}
                onChange={setPriority}
                searchable={false}
                options={[
                  { value: 'low', label: 'Low' },
                  { value: 'normal', label: 'Normal' },
                  { value: 'high', label: 'High' },
                ]}
              />
            </div>
            <GlassTextarea
              label="Details"
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Include payment IDs or transaction hashes if relevant. Never share passwords or private keys."
            />
            <GlassButton type="submit" loading={creating} className="w-full">
              Submit ticket
            </GlassButton>
          </form>
        </GlassCard>

        <GlassCard className="lg:col-span-2 p-6 space-y-4">
          <h2 className="text-lg font-semibold">Your Tickets</h2>
          {tickets.length === 0 ? (
            <EmptyState
              icon={<MessageSquare className="h-5 w-5" />}
              title="No support tickets"
              description="Our support team is available to help with deposits, withdrawals, activation, or security inquiries."
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {tickets.map((t) => (
                  <button
                    key={t.ticketId}
                    onClick={() => setSelected(t)}
                    className={`w-full text-left rounded-xl p-3 border transition cursor-pointer ${
                      selected?.ticketId === t.ticketId
                        ? 'border-gold bg-gold/20'
                        : 'glass-panel-subtle border-white/10 hover:bg-white/10'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{t.subject}</span>
                      <StatusBadge status={t.status} />
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {t.category} · {formatDate(t.updatedAt)}
                    </div>
                  </button>
                ))}
              </div>

              <div className="glass-panel-subtle rounded-xl p-4 flex flex-col justify-between gap-3">
                {selected ? (
                  <>
                    <div className="space-y-3 max-h-72 overflow-y-auto">
                      <div>
                        <div className="text-sm font-semibold">{selected.subject}</div>
                        <div className="text-[11px] text-slate-400">{selected.ticketId}</div>
                      </div>
                      <div className="rounded-xl bg-white/10 p-3 text-xs">{selected.message}</div>
                      {selected.replies.map((r) => (
                        <div
                          key={r.replyId}
                          className={`rounded-xl p-3 text-xs ${
                            r.authorRole === 'user' ? 'bg-burgundy/15 ml-4' : 'bg-emerald-teal/15 mr-4'
                          }`}
                        >
                          <div className="font-semibold text-[11px] mb-0.5">
                            {r.authorName} ({r.authorRole})
                          </div>
                          <div>{r.message}</div>
                          <div className="text-[10px] text-slate-400 mt-1">
                            {formatDate(r.createdAt)}
                          </div>
                        </div>
                      ))}
                    </div>
                    <form onSubmit={sendReply} className="flex gap-2">
                      <GlassInput
                        placeholder="Write a reply…"
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                      />
                      <GlassButton type="submit" size="sm">
                        <Send className="h-4 w-4" />
                      </GlassButton>
                    </form>
                  </>
                ) : (
                  <p className="text-xs text-slate-400 text-center py-10">
                    Select a ticket to view conversation.
                  </p>
                )}
              </div>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
