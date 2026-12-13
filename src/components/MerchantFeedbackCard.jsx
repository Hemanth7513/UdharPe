import { useState } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';

export default function MerchantFeedbackCard() {
  const [category, setCategory] = useState('issue');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!message.trim()) {
      toast.error('Please describe the issue or feedback.');
      return;
    }
    setSubmitting(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');
      const { error } = await supabase.from('merchant_feedback').insert([{
        business_id: user.id,
        user_id: user.id,
        category,
        message: message.trim(),
        page_url: window.location.pathname,
      }]);
      if (error) throw error;
      setMessage('');
      toast.success('Thank you! Your feedback has been recorded.');
    } catch (err) {
      toast.error(err.message || 'Could not submit feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="bg-white border border-zinc-300 rounded-lg p-5 sm:p-6">
      <div className="flex items-center gap-2.5 mb-3">
        <MessageSquare size={18} className="text-zinc-700" />
        <h2 className="font-display font-bold text-lg text-zinc-900">
          Report an Issue / Give Feedback
        </h2>
      </div>
      <p className="text-[13px] text-zinc-600 mb-4">
        Spotted a balance mismatch or translation issue? Let us know directly.
      </p>
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label htmlFor="feedbackCategory" className="block text-[13px] font-semibold text-zinc-800 mb-1">
            Category
          </label>
          <select
            id="feedbackCategory"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="input-field"
          >
            <option value="issue">Bug / Balance Issue</option>
            <option value="feature">Feature Request</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label htmlFor="feedbackMessage" className="block text-[13px] font-semibold text-zinc-800 mb-1">
            Details
          </label>
          <textarea
            id="feedbackMessage"
            rows="3"
            required
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Describe what happened or what would help your shop..."
            className="input-field resize-none"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="btn-primary inline-flex items-center gap-2"
        >
          <Send size={15} />
          {submitting ? 'Sending...' : 'Submit Feedback'}
        </button>
      </form>
    </section>
  );
}
