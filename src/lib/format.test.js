import { describe, it, expect } from 'vitest';
import { formatINR, formatDateIN } from './format';

describe('formatINR', () => {
  it('formats Indian rupees with Indian grouping', () => {
    expect(formatINR(150000)).toBe('₹1,50,000');
    expect(formatINR(400.5)).toBe('₹400.5');
    expect(formatINR(400.5, { showDecimals: true })).toBe('₹400.50');
    expect(formatINR(null)).toBe('₹0');
  });
});

describe('formatDateIN', () => {
  it('formats valid dates in IST and returns dash for invalid input', () => {
    expect(formatDateIN('2026-12-06T04:30:00Z')).toContain('2026');
    expect(formatDateIN(null)).toBe('-');
    expect(formatDateIN('invalid')).toBe('-');
  });
});
