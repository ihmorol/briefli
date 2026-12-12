import test from 'node:test';
import assert from 'node:assert/strict';
import { isSafeHttpUrl } from '../lib/url.js';
import { isReservedSlug, isSlugValid, randomSlug, sanitizeSlug } from '../lib/slug.js';
import { LinkSchema, SuggestSlugSchema, UpdateLinkSchema } from '../api/schema.js';

test('isSafeHttpUrl allows only http and https protocols', () => {
  assert.equal(isSafeHttpUrl('https://example.com/path?a=1'), true);
  assert.equal(isSafeHttpUrl('http://localhost:3000/test'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('vbscript:msgbox(1)'), false);
  assert.equal(isSafeHttpUrl('not-a-url'), false);
});

test('slug helpers enforce charset, length, and reserved names', () => {
  assert.equal(isReservedSlug('api'), true);
  assert.equal(isReservedSlug('API'), true);
  assert.equal(isReservedSlug('assets'), true);
  assert.equal(isReservedSlug('portfolio'), false);

  assert.equal(isSlugValid('api'), false);
  assert.equal(isSlugValid('assets'), false);
  assert.equal(isSlugValid('ab'), false);
  assert.equal(isSlugValid('my-link_1'), true);
  assert.equal(sanitizeSlug('my link!@#123'), 'mylink123');
  assert.match(randomSlug(6), /^[A-Za-z0-9]{6}$/);
});

test('LinkSchema accepts valid public and personalized links and normalizes blank slug', () => {
  const blankSlug = LinkSchema.safeParse({
    slug: '',
    originalUrl: 'https://example.com',
    isPersonalized: false
  });
  assert.equal(blankSlug.success, true);
  if (blankSlug.success) {
    assert.equal(blankSlug.data.slug, undefined);
    assert.equal(blankSlug.data.isPersonalized, false);
  }

  const customSlug = LinkSchema.safeParse({
    slug: 'docs_2026',
    originalUrl: 'http://example.org/docs',
    isPersonalized: true
  });
  assert.equal(customSlug.success, true);
});

test('LinkSchema rejects unsafe URLs, long URLs, redirect loops, and reserved slugs', () => {
  const cases = [
    { slug: 'xss', originalUrl: 'javascript:alert(1)' },
    { slug: 'data-uri', originalUrl: 'data:text/html,hello' },
    { slug: 'too-long', originalUrl: `https://example.com/${'a'.repeat(2048)}` },
    { slug: 'loop', originalUrl: 'https://s.ihmorol.cv/abc' },
    { slug: 'api', originalUrl: 'https://example.com' },
    { slug: 'assets', originalUrl: 'https://example.com' },
    { slug: 'ab', originalUrl: 'https://example.com' },
    { slug: 'bad slug!', originalUrl: 'https://example.com' }
  ];

  for (const payload of cases) {
    const result = LinkSchema.safeParse(payload);
    assert.equal(result.success, false, `Expected failure for ${JSON.stringify(payload)}`);
  }
});

test('UpdateLinkSchema enforces UUID format and omits default isDeleted/isPersonalized', () => {
  const valid = UpdateLinkSchema.safeParse({
    id: '11111111-1111-4111-8111-111111111111',
    originalUrl: 'https://example.com',
    slug: 'updated'
  });
  assert.equal(valid.success, true);
  if (valid.success) {
    assert.equal(valid.data.isDeleted, undefined);
    assert.equal('isPersonalized' in valid.data, false);
  }

  const invalid = UpdateLinkSchema.safeParse({
    id: 'not-a-uuid',
    originalUrl: 'https://example.com',
    slug: 'updated'
  });
  assert.equal(invalid.success, false);
});

test('SuggestSlugSchema validates URL protocol and non-empty input', () => {
  assert.equal(SuggestSlugSchema.safeParse({}).success, false);
  assert.equal(SuggestSlugSchema.safeParse({ description: '   ' }).success, false);
  assert.equal(
    SuggestSlugSchema.safeParse({ originalUrl: 'javascript:alert(1)' }).success,
    false
  );
  assert.equal(
    SuggestSlugSchema.safeParse({ description: 'Personal portfolio' }).success,
    true
  );
  assert.equal(
    SuggestSlugSchema.safeParse({ originalUrl: 'https://example.com' }).success,
    true
  );
});
