import { describe, expect, it } from 'vitest';
import { escapeHtml, sanitizeEmailLink, secureCompare } from '../worker/services/security';

describe('worker security helpers', () => {
  it('escapes risky HTML characters for templates', () => {
    expect(escapeHtml(`<script>alert("x")</script>`)).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  });

  it('accepts only http/https links for emails', () => {
    expect(sanitizeEmailLink('https://example.com/path')).toBe('https://example.com/path');
    expect(sanitizeEmailLink('javascript:alert(1)')).toBe('');
  });

  it('compares secrets in constant-time style flow', () => {
    expect(secureCompare('abc123', 'abc123')).toBe(true);
    expect(secureCompare('abc123', 'abc124')).toBe(false);
  });
});
