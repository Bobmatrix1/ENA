import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Award, BadgeCheck, ShieldAlert } from 'lucide-react';
import logo from '../assets/logo.png';
import { apiRequest, formatDate } from '../lib/api';
import { GlassCard, LoadingSpinner } from '../components/ui/Glass';

interface Cert {
  certificateNumber: string;
  memberName: string;
  skillName: string;
  communityName: string;
  issuedAt: string;
  authorizedSignature: string;
  verificationStatus: string;
}

export function VerifyCertificatePage() {
  const { certificateNumber } = useParams<{ certificateNumber: string }>();
  const [state, setState] = useState<'loading' | 'valid' | 'invalid'>('loading');
  const [cert, setCert] = useState<Cert | null>(null);

  useEffect(() => {
    if (!certificateNumber) return;
    apiRequest<{ valid: boolean; certificate: Cert | null }>(
      `/certificates/verify/${encodeURIComponent(certificateNumber)}`,
      { requireAuth: false }
    )
      .then((res) => {
        if (res.valid && res.certificate) {
          setCert(res.certificate);
          setState('valid');
        } else {
          setState('invalid');
        }
      })
      .catch(() => setState('invalid'));
  }, [certificateNumber]);

  return (
    <div className="liquid-canvas min-h-screen flex items-center justify-center p-4">
      <GlassCard strong className="max-w-xl w-full p-6 sm:p-8 space-y-5 text-center">
        <img src={logo} alt="ENA" className="h-12 mx-auto object-contain" />
        {state === 'loading' && <LoadingSpinner label="Verifying certificate..." />}
        {state === 'invalid' && (
          <div className="space-y-3">
            <ShieldAlert className="h-12 w-12 mx-auto text-rose-500" />
            <h1 className="text-xl font-bold text-burgundy dark:text-dusty-rose">Certificate not verified</h1>
            <p className="text-xs text-slate-500">No valid ENA certificate matches this ID. Check the certificate number or QR code and try again.</p>
          </div>
        )}
        {state === 'valid' && cert && (
          <div className="space-y-4">
            <BadgeCheck className="h-12 w-12 mx-auto text-emerald-teal" />
            <div>
              <div className="text-xs font-semibold uppercase tracking-widest text-emerald-teal">Verified ENA Certificate</div>
              <h1 className="text-2xl font-bold text-burgundy dark:text-dusty-rose mt-1">Certificate in {cert.skillName}</h1>
            </div>
            <div className="rounded-2xl border border-gold/50 bg-burgundy/5 dark:bg-white/5 p-5 space-y-2 text-sm">
              <div className="text-xs text-slate-500">Awarded to</div>
              <div className="text-lg font-bold">{cert.memberName}</div>
              <div className="text-xs text-slate-500 pt-2">Community</div>
              <div className="font-medium">{cert.communityName}</div>
              <div className="grid grid-cols-2 gap-3 pt-3 text-xs text-left border-t border-burgundy/10 dark:border-white/10">
                <div><div className="text-slate-500">Certificate ID</div><div className="font-mono font-semibold">{cert.certificateNumber}</div></div>
                <div><div className="text-slate-500">Date of Completion</div><div className="font-semibold">{formatDate(cert.issuedAt)}</div></div>
              </div>
              <div className="pt-3 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Award className="h-4 w-4 text-gold" /> Authorized signature: {cert.authorizedSignature}
              </div>
            </div>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
