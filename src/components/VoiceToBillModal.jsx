import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Mic, Square, Volume2, VolumeX, RotateCcw, CheckCircle2, AlertCircle, MessageSquare } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from './Modal';
import { supabase } from '../lib/supabase';
import {
  MAX_VOICE_SECONDS,
  MIN_RECORDING_MS,
  checkVoiceSupport,
  pickSupportedAudioMimeType,
  getVoicePrompts,
  matchCustomerCandidates,
  speakVoicePrompt,
} from '../lib/voice';

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read audio recording'));
    reader.readAsDataURL(blob);
  });
}

export default function VoiceToBillModal({ isOpen, onClose, onSuccess }) {
  const navigate = useNavigate();
  const { i18n } = useTranslation();
  const lang = i18n.language || 'en';
  const prompts = getVoicePrompts(lang);

  const [stage, setStage] = useState('idle'); // idle | recording | processing | needs_info | balance | unclear | confirm
  const [secondsLeft, setSecondsLeft] = useState(MAX_VOICE_SECONDS);
  const [voiceReadback, setVoiceReadback] = useState(true);
  const [customers, setCustomers] = useState([]);
  const [unclearMessage, setUnclearMessage] = useState('');
  const [followUpPrompt, setFollowUpPrompt] = useState('');
  const [transcript, setTranscript] = useState('');
  const [balanceResult, setBalanceResult] = useState(null);

  // Editable confirmation draft
  const [action, setAction] = useState('give_udhar');
  const [customerId, setCustomerId] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const partialContextRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const recordStartedAtRef = useRef(0);
  const isMountedRef = useRef(true);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const cleanupRecording = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cleanupRecording();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [cleanupRecording]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden && mediaRecorderRef.current?.state === 'recording') {
        mediaRecorderRef.current.stop();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      cleanupRecording();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      return;
    }

    partialContextRef.current = null;
    setStage('idle');
    setUnclearMessage('');
    setFollowUpPrompt('');
    setTranscript('');
    setBalanceResult(null);
    setCandidates([]);

    supabase.auth.getSession().then(async ({ data: { session } }) => {
      const user = session?.user;
      if (!user || !isMountedRef.current) return;
      const { data } = await supabase
        .from('customers')
        .select('id, name, phone, total_outstanding')
        .eq('business_id', user.id)
        .order('name', { ascending: true });
      if (isMountedRef.current) {
        setCustomers(data || []);
      }
    });
  }, [isOpen, cleanupRecording]);

  const startRecording = useCallback(async ({ keepContext = false } = {}) => {
    if (!keepContext) {
      partialContextRef.current = null;
    }
    const support = checkVoiceSupport();
    if (!support.supported) {
      setUnclearMessage(prompts.unsupported);
      setStage('unclear');
      return;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = pickSupportedAudioMimeType();
      const recorderOptions = mimeType
        ? { mimeType, audioBitsPerSecond: 24000 }
        : { audioBitsPerSecond: 24000 };
      let recorder;
      try {
        recorder = new MediaRecorder(stream, recorderOptions);
      } catch {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      }
      const actualMime = recorder.mimeType || mimeType || 'audio/webm';
      mediaRecorderRef.current = recorder;
      recordStartedAtRef.current = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        const durationMs = Date.now() - recordStartedAtRef.current;
        const blob = new Blob(chunksRef.current, { type: actualMime });
        cleanupRecording();
        if (!isMountedRef.current) return;

        if (durationMs < MIN_RECORDING_MS || blob.size === 0) {
          setUnclearMessage(prompts.tooShort);
          setStage('unclear');
          return;
        }

        setStage('processing');
        try {
          const audioBase64 = await blobToBase64(blob);
          const { data, error } = await supabase.functions.invoke('voice-to-bill', {
            body: {
              audioBase64,
              mimeType: actualMime,
              language: lang,
              customerNames: customers.map((c) => c.name),
              context: partialContextRef.current,
            },
          });

          if (!isMountedRef.current) return;
          if (error) {
            let serverMsg = '';
            try {
              if (error.context) {
                const rawText = await error.context.text();
                try {
                  const errBody = JSON.parse(rawText);
                  serverMsg = errBody?.error || errBody?.message || rawText;
                } catch {
                  serverMsg = rawText;
                }
              }
            } catch {
              // Ignore unreadable error body
            }
            throw new Error(serverMsg || error.message || 'Voice service unavailable');
          }
          if (data?.error) throw new Error(data.error);

          setTranscript(data.transcript || '');
          const activeLang = data.spoken_language || lang;
          const activePrompts = getVoicePrompts(activeLang);

          // 1. Voice Balance Query
          if (data.intent === 'check_balance') {
            partialContextRef.current = null;
            if (data.customer_name) {
              const match = matchCustomerCandidates(customers, data.customer_name);
              const matched = match.exact || (match.candidates.length === 1 ? match.candidates[0] : null);
              if (matched) {
                const amtText = `₹${Number(matched.total_outstanding || 0).toLocaleString('en-IN')}`;
                const spoken = activePrompts.balanceAnswer(matched.name, amtText);
                setBalanceResult({ customer: matched, amountText: amtText, text: spoken });
                setStage('balance');
                if (voiceReadback) speakVoicePrompt(spoken, activeLang);
                return;
              }
            }
            const totalShop = customers.reduce((sum, c) => sum + Number(c.total_outstanding || 0), 0);
            const totalText = `₹${totalShop.toLocaleString('en-IN')}`;
            const spokenTotal = activePrompts.totalBalanceAnswer(totalText);
            setBalanceResult({ customer: null, amountText: totalText, text: spokenTotal });
            setStage('balance');
            if (voiceReadback) speakVoicePrompt(spokenTotal, activeLang);
            return;
          }

          // 2. Guided Multi-Turn Follow-Up when a field is missing
          if (data.status === 'needs_info') {
            partialContextRef.current = {
              action: data.action || null,
              customer_name: data.customer_name || null,
              amount: data.amount || null,
              note: data.note || null,
            };
            const question = data.follow_up_prompt || activePrompts.repeatDefault;
            setFollowUpPrompt(question);
            setStage('needs_info');
            if (voiceReadback) {
              speakVoicePrompt(question, activeLang, () => {
                if (isMountedRef.current && isOpenRef.current) {
                  startRecording({ keepContext: true });
                }
              });
            }
            return;
          }

          // 3. Unclear / silent
          if (data.status !== 'ready' || !data.action || !data.amount) {
            const msg = data.follow_up_prompt || activePrompts.repeatDefault;
            setUnclearMessage(msg);
            setStage('unclear');
            if (voiceReadback) speakVoicePrompt(msg, activeLang);
            return;
          }

          // 4. Ready for Confirmation Card
          partialContextRef.current = null;
          const match = matchCustomerCandidates(customers, data.customer_name);
          const matchedId = match.exact?.id || (match.candidates.length === 1 ? match.candidates[0].id : '');

          setAction(data.action);
          setCustomerId(matchedId);
          setCandidates(match.candidates);
          setAmount(String(data.amount));
          setNote(data.note || '');
          setStage('confirm');

          if (voiceReadback) {
            const spokenCustomer = match.exact?.name || data.customer_name || '';
            const actionLabel = data.action === 'give_udhar' ? activePrompts.giveUdhar : activePrompts.receiveJama;
            speakVoicePrompt(`${spokenCustomer} ${actionLabel} ₹${data.amount}`, activeLang);
          }
        } catch (err) {
          if (!isMountedRef.current) return;
          setUnclearMessage(err.message || prompts.repeatDefault);
          setStage('unclear');
        }
      };

      recorder.start();
      setSecondsLeft(MAX_VOICE_SECONDS);
      setStage('recording');

      timerRef.current = setInterval(() => {
        setSecondsLeft((prev) => {
          if (prev <= 1) {
            if (mediaRecorderRef.current?.state === 'recording') {
              mediaRecorderRef.current.stop();
            }
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err) {
      cleanupRecording();
      const isDenied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      setUnclearMessage(isDenied ? prompts.micDenied : prompts.unsupported);
      setStage('unclear');
    }
  }, [cleanupRecording, customers, lang, prompts, voiceReadback]);

  const stopRecording = () => {
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!customerId) {
      toast.error('Please select a customer.');
      return;
    }
    const numericAmount = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      toast.error('Please enter a valid positive amount.');
      return;
    }

    if (action === 'receive_jama') {
      const selectedCustomer = customers.find((c) => c.id === customerId);
      const maxPayable = Number(selectedCustomer?.total_outstanding || 0);
      if (numericAmount > maxPayable) {
        toast.error(`Amount exceeds customer balance (₹${maxPayable.toLocaleString('en-IN')}).`);
        return;
      }
    }

    setSubmitting(true);
    try {
      if (action === 'give_udhar') {
        const dueDate = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
        const { error } = await supabase.rpc('create_bill', {
          p_customer_id: customerId,
          p_amount: numericAmount,
          p_due_date: dueDate,
          p_note: note.trim() || 'Voice entry',
          p_bill_no: `INV-${Date.now().toString().slice(-6)}`,
        });
        if (error) throw error;
      } else {
        const { error } = await supabase.rpc('record_payment', {
          p_customer_id: customerId,
          p_amount: numericAmount,
          p_note: note.trim() || 'Voice entry',
          p_bill_id: null,
        });
        if (error) throw error;
      }

      toast.success('Transaction saved!');
      onSuccess?.();
      onClose();
    } catch (err) {
      toast.error(err.message || 'Failed to save transaction.');
    } finally {
      if (isMountedRef.current) setSubmitting(false);
    }
  };

  const progressPct = Math.round(((MAX_VOICE_SECONDS - secondsLeft) / MAX_VOICE_SECONDS) * 100);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={prompts.title}>
      <div className="space-y-5">
        <div className="flex items-center justify-between text-xs text-zinc-500">
          <span>EN · తెలుగు · हिन्दी · தமிழ்</span>
          <button
            type="button"
            onClick={() => setVoiceReadback((v) => !v)}
            className="inline-flex items-center gap-1.5 font-semibold text-zinc-700 hover:text-zinc-900"
          >
            {voiceReadback ? <Volume2 size={14} /> : <VolumeX size={14} />}
            {voiceReadback ? 'Voice Readback On' : 'Muted'}
          </button>
        </div>

        {(stage === 'idle' || stage === 'recording') && (
          <div className="flex flex-col items-center text-center py-4 space-y-4">
            <button
              type="button"
              onClick={stage === 'recording' ? stopRecording : () => startRecording({ keepContext: Boolean(partialContextRef.current) })}
              className={`w-24 h-24 rounded-full flex items-center justify-center text-white shadow-md transition-transform active:scale-95 ${
                stage === 'recording' ? 'bg-red-600 animate-pulse' : 'bg-zinc-900 hover:bg-zinc-800'
              }`}
              aria-label={stage === 'recording' ? 'Stop recording' : 'Start recording'}
            >
              {stage === 'recording' ? <Square size={30} /> : <Mic size={34} />}
            </button>

            {stage === 'recording' && (
              <div className="w-full max-w-xs h-1.5 bg-zinc-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-red-600 transition-all duration-1000 linear"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}

            <div>
              <p className="font-display font-bold text-zinc-900 text-base">
                {stage === 'recording' ? `${prompts.listening} (${secondsLeft}s)` : prompts.tapToSpeak}
              </p>
              <p className="text-xs text-zinc-500 mt-1.5">{prompts.example}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate('/billing');
              }}
              className="text-xs font-semibold text-zinc-600 underline"
            >
              {prompts.manualFallback}
            </button>
          </div>
        )}

        {stage === 'processing' && (
          <div className="py-10 text-center space-y-2">
            <div className="animate-pulse font-display font-bold text-zinc-800">{prompts.processing}</div>
          </div>
        )}

        {stage === 'needs_info' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-zinc-300 bg-zinc-50 p-4 flex items-start gap-3 text-sm text-zinc-900">
              <MessageSquare size={18} className="shrink-0 mt-0.5 text-zinc-700" />
              <div className="space-y-1">
                <p className="font-semibold">{followUpPrompt}</p>
                {transcript && <p className="text-xs text-zinc-500">Heard: &ldquo;{transcript}&rdquo;</p>}
              </div>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => startRecording({ keepContext: true })}
                className="btn-primary flex-1 inline-flex items-center justify-center gap-2"
              >
                <Mic size={16} /> Answer Now
              </button>
              <button
                type="button"
                onClick={() => startRecording({ keepContext: false })}
                className="btn-solid flex-1 inline-flex items-center justify-center gap-2"
              >
                <RotateCcw size={15} /> Start Over
              </button>
            </div>
          </div>
        )}

        {stage === 'balance' && balanceResult && (
          <div className="space-y-4">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-5 text-center space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
                {balanceResult.customer ? balanceResult.customer.name : 'All Customers'}
              </p>
              <p className="text-3xl font-display font-bold text-zinc-900 tabular-nums">
                {balanceResult.amountText}
              </p>
              <p className="text-xs text-emerald-900">{balanceResult.text}</p>
            </div>
            <div className="flex gap-2.5">
              {balanceResult.customer && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setAction('give_udhar');
                      setCustomerId(balanceResult.customer.id);
                      setAmount('');
                      setNote('');
                      setStage('confirm');
                    }}
                    className="btn-solid flex-1 text-xs"
                  >
                    + {prompts.giveUdhar}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAction('receive_jama');
                      setCustomerId(balanceResult.customer.id);
                      setAmount('');
                      setNote('');
                      setStage('confirm');
                    }}
                    className="btn-solid flex-1 text-xs"
                  >
                    - {prompts.receiveJama}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => startRecording({ keepContext: false })}
                className="btn-primary flex-1 text-xs inline-flex items-center justify-center gap-1.5"
              >
                <Mic size={14} /> {prompts.askAnotherBtn}
              </button>
            </div>
          </div>
        )}

        {stage === 'unclear' && (
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 flex items-start gap-3 text-sm text-amber-900">
              <AlertCircle size={18} className="shrink-0 mt-0.5 text-amber-700" />
              <div>
                <p className="font-semibold">{unclearMessage}</p>
                {transcript && <p className="text-xs text-amber-800 mt-1">Heard: &ldquo;{transcript}&rdquo;</p>}
              </div>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => startRecording({ keepContext: false })}
                className="btn-primary flex-1 inline-flex items-center justify-center gap-2"
              >
                <RotateCcw size={16} /> {prompts.speakAgainBtn}
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/billing');
                }}
                className="btn-solid flex-1"
              >
                {prompts.manualFallback}
              </button>
            </div>
          </div>
        )}

        {stage === 'confirm' && (
          <form onSubmit={handleConfirm} className="space-y-4">
            {transcript && (
              <p className="text-xs text-zinc-700 bg-zinc-50 border border-zinc-200 rounded px-3 py-2">
                <span className="font-semibold">Understood:</span> &ldquo;{transcript}&rdquo;
              </p>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAction('give_udhar')}
                className={`py-2.5 rounded-md border text-sm font-bold ${
                  action === 'give_udhar'
                    ? 'border-red-600 bg-red-50 text-red-700'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600'
                }`}
              >
                {prompts.giveUdhar}
              </button>
              <button
                type="button"
                onClick={() => setAction('receive_jama')}
                className={`py-2.5 rounded-md border text-sm font-bold ${
                  action === 'receive_jama'
                    ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600'
                }`}
              >
                {prompts.receiveJama}
              </button>
            </div>

            {candidates.length > 1 && !customerId && (
              <div>
                <p className="text-xs font-semibold text-zinc-700 mb-1.5">Multiple customers matched — tap one:</p>
                <div className="flex flex-wrap gap-2">
                  {candidates.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCustomerId(c.id)}
                      className="px-3 py-1.5 rounded-md border border-zinc-300 bg-zinc-50 hover:bg-zinc-100 text-xs font-semibold"
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="voiceCustomer" className="block text-xs font-semibold text-zinc-700 uppercase mb-1">
                Customer *
              </label>
              <select
                id="voiceCustomer"
                required
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                className="input-field"
              >
                <option value="">Select customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (Due: ₹{Number(c.total_outstanding || 0).toLocaleString('en-IN')})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="voiceAmount" className="block text-xs font-semibold text-zinc-700 uppercase mb-1">
                Amount (₹) *
              </label>
              <input
                id="voiceAmount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="input-field font-display font-bold text-lg"
              />
            </div>

            <div>
              <label htmlFor="voiceNote" className="block text-xs font-semibold text-zinc-700 uppercase mb-1">
                Note (Optional)
              </label>
              <input
                id="voiceNote"
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="input-field"
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => startRecording({ keepContext: false })}
                className="btn-solid flex-1 inline-flex items-center justify-center gap-1.5"
              >
                <RotateCcw size={15} /> {prompts.speakAgainBtn}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="btn-primary flex-1 inline-flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 size={16} /> {submitting ? 'Saving...' : prompts.confirmBtn}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
