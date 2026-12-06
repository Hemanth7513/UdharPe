import { describe, it, expect } from 'vitest';
import { getVoicePrompts, matchCustomerCandidates } from './voice';

describe('getVoicePrompts', () => {
  it('supports all 4 languages and falls back to English', () => {
    expect(getVoicePrompts('en').speechLocale).toBe('en-IN');
    expect(getVoicePrompts('te').speechLocale).toBe('te-IN');
    expect(getVoicePrompts('hi').speechLocale).toBe('hi-IN');
    expect(getVoicePrompts('ta').speechLocale).toBe('ta-IN');
    expect(getVoicePrompts('unknown').speechLocale).toBe('en-IN');
  });

  it('formats balance answers in all 4 languages', () => {
    expect(getVoicePrompts('en').balanceAnswer('Jashu', '₹5,000')).toContain('Jashu');
    expect(getVoicePrompts('te').balanceAnswer('Jashu', '₹5,000')).toContain('₹5,000');
    expect(getVoicePrompts('hi').balanceAnswer('Jashu', '₹5,000')).toContain('₹5,000');
    expect(getVoicePrompts('ta').balanceAnswer('Jashu', '₹5,000')).toContain('₹5,000');
  });
});

describe('matchCustomerCandidates', () => {
  const customers = [
    { id: '1', name: 'Ramesh Kirana' },
    { id: '2', name: 'Ramesh Medical' },
    { id: '3', name: 'Jashu' },
  ];

  it('returns exact match when unique', () => {
    const res = matchCustomerCandidates(customers, 'jashu');
    expect(res.exact?.id).toBe('3');
    expect(res.candidates).toHaveLength(1);
  });

  it('returns multiple candidates without auto-picking when ambiguous', () => {
    const res = matchCustomerCandidates(customers, 'Ramesh');
    expect(res.exact).toBeNull();
    expect(res.candidates.map((c) => c.id)).toEqual(['1', '2']);
  });

  it('returns empty when no match found', () => {
    const res = matchCustomerCandidates(customers, 'Venkatesh');
    expect(res.exact).toBeNull();
    expect(res.candidates).toEqual([]);
  });
});
