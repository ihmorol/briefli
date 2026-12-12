import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { unauthorized } from '../api/_lib/apiError.js';
import { createLinksHandler } from '../api/_lib/linksHandler.js';
import type { LinkRow } from '../api/_lib/linkRecord.js';
import { withApi } from '../api/_lib/withApi.js';

const PUBLIC_ID = '11111111-1111-4111-8111-111111111111';
const USER_A_ID = '22222222-2222-4222-8222-222222222222';
const MALFORMED_ID = '33333333-3333-4333-8333-333333333333';

function makeSeedRows(): LinkRow[] {
  return [
    {
      id: PUBLIC_ID,
      created_at: '2026-01-01T00:00:00.000Z',
      slug: 'public-demo',
      original_url: 'https://example.com/public',
      description: 'Public link',
      clicks: 3,
      user_id: null,
      is_personalized: false,
      is_deleted: false
    },
    {
      id: USER_A_ID,
      created_at: '2026-01-02T00:00:00.000Z',
      slug: 'private-a',
      original_url: 'https://example.com/private-a',
      description: 'Private link A',
      clicks: 7,
      user_id: 'user_a',
      is_personalized: true,
      is_deleted: false
    },
    {
      id: MALFORMED_ID,
      created_at: '2026-01-03T00:00:00.000Z',
      slug: 'legacy-null',
      original_url: 'https://example.com/legacy',
      description: 'Null visibility flag',
      clicks: 0,
      user_id: null,
      is_personalized: null,
      is_deleted: false
    }
  ];
}

// In-memory mock implementing the Supabase query builder chain used by
// createLinksHandler (select/insert/update + eq/order/maybeSingle/single).
function createMockSupabase(
  initialRows: LinkRow[],
  options: { failFirstInsertWith23505?: boolean } = {}
) {
  const rows: LinkRow[] = initialRows.map((row) => ({ ...row }));
  let insertAttempts = 0;

  class LinksQuery implements PromiseLike<{ data: LinkRow[] | null; error: unknown }> {
    private filters: Array<{ column: keyof LinkRow; value: unknown }> = [];
    private orderDirection: { column: keyof LinkRow; ascending: boolean } | null = null;
    private op: 'select' | 'insert' | 'update' = 'select';
    private patch: Partial<LinkRow> = {};

    select(_columns?: string) {
      return this;
    }

    insert(row: Partial<LinkRow>) {
      this.op = 'insert';
      this.patch = { ...row };
      return this;
    }

    update(patch: Partial<LinkRow>) {
      this.op = 'update';
      this.patch = { ...patch };
      return this;
    }

    eq(column: keyof LinkRow, value: unknown) {
      this.filters.push({ column, value });
      return this;
    }

    order(column: keyof LinkRow, opts: { ascending: boolean }) {
      this.orderDirection = { column, ascending: opts.ascending };
      return this;
    }

    private matchingRows(): LinkRow[] {
      return rows.filter((row) =>
        this.filters.every((filter) =>
          // Match Postgres `= value` semantics: NULL never equals anything via `=`.
          row[filter.column] !== null && row[filter.column] === filter.value
        )
      );
    }

    private execute(): { data: LinkRow[] | null; error: unknown } {
      if (this.op === 'insert') {
        insertAttempts += 1;
        if (options.failFirstInsertWith23505 && insertAttempts === 1) {
          return { data: null, error: { code: '23505', message: 'duplicate key value' } };
        }
        const slugTaken = rows.some((row) => row.slug === this.patch.slug);
        if (slugTaken) {
          return { data: null, error: { code: '23505', message: 'duplicate key value' } };
        }
        const created: LinkRow = {
          id: crypto.randomUUID(),
          created_at: new Date().toISOString(),
          slug: this.patch.slug ?? '',
          original_url: this.patch.original_url ?? '',
          description: this.patch.description ?? null,
          clicks: this.patch.clicks ?? 0,
          user_id: this.patch.user_id ?? null,
          is_personalized: this.patch.is_personalized ?? false,
          is_deleted: this.patch.is_deleted ?? false
        };
        rows.push(created);
        return { data: [created], error: null };
      }

      if (this.op === 'update') {
        const matches = this.matchingRows();
        if (matches.length > 0 && this.patch.slug !== undefined) {
          const matchIds = new Set(matches.map((m) => m.id));
          const conflictRow = rows.find(
            (row) => row.slug === this.patch.slug && !matchIds.has(row.id)
          );
          if (conflictRow) {
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
        }
        for (const row of matches) {
          Object.assign(row, this.patch);
        }
        return { data: matches, error: null };
      }

      const result = [...this.matchingRows()];
      if (this.orderDirection) {
        const { column, ascending } = this.orderDirection;
        result.sort((a, b) => {
          const cmp = String(a[column] ?? '').localeCompare(String(b[column] ?? ''));
          return ascending ? cmp : -cmp;
        });
      }
      return { data: result, error: null };
    }

    async maybeSingle(): Promise<{ data: LinkRow | null; error: unknown }> {
      const { data, error } = this.execute();
      return { data: data?.[0] ?? null, error };
    }

    async single(): Promise<{ data: LinkRow | null; error: unknown }> {
      const { data, error } = this.execute();
      return { data: data?.[0] ?? null, error };
    }

    then<TResult1 = { data: LinkRow[] | null; error: unknown }, TResult2 = never>(
      onfulfilled?: ((value: { data: LinkRow[] | null; error: unknown }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  return {
    rows,
    getInsertAttempts: () => insertAttempts,
    client: {
      from(table: string) {
        assert.equal(table, 'links');
        return new LinksQuery();
      }
    } as unknown as Pick<SupabaseClient, 'from'>
  };
}

async function fakeRequireUser(req: VercelRequest, missingMessage = 'Sign in required for personalized links'): Promise<string> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw unauthorized(missingMessage);
  }
  const token = header.slice('Bearer '.length).trim();
  if (token === 'token-a') return 'user_a';
  if (token === 'token-b') return 'user_b';
  throw unauthorized('Invalid token');
}

interface InvokeOptions {
  method: string;
  query?: Record<string, string>;
  body?: unknown;
  token?: string;
}

async function invokeLinks(
  handler: (req: VercelRequest, res: VercelResponse) => Promise<unknown>,
  opts: InvokeOptions
): Promise<{ status: number; body: unknown }> {
  let statusCode = 200;
  let responseBody: unknown = undefined;

  const req = {
    method: opts.method,
    query: opts.query ?? {},
    body: opts.body,
    headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {}
  } as unknown as VercelRequest;

  const res = {
    setHeader() {
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      responseBody = payload;
      return this;
    },
    end() {
      return this;
    }
  } as unknown as VercelResponse;

  await handler(req, res);
  return { status: statusCode, body: responseBody };
}

function buildTestApp() {
  const db = createMockSupabase(makeSeedRows());
  const handler = withApi(
    createLinksHandler({ supabase: db.client, requireUser: fakeRequireUser }),
    ['GET', 'POST', 'PUT', 'DELETE']
  );
  return { db, handler };
}

test('GET allows public feed without login and requires login only for personalized', async () => {
  const { handler } = buildTestApp();

  const publicRes = await invokeLinks(handler, { method: 'GET', query: { type: 'public' } });
  assert.equal(publicRes.status, 200);
  const publicLinks = publicRes.body as Array<{ slug: string }>;
  assert.deepEqual(publicLinks.map((l) => l.slug), ['public-demo']);

  const unauthPersonalized = await invokeLinks(handler, {
    method: 'GET',
    query: { type: 'personalized' }
  });
  assert.equal(unauthPersonalized.status, 401);

  const authPersonalized = await invokeLinks(handler, {
    method: 'GET',
    query: { type: 'personalized' },
    token: 'token-a'
  });
  assert.equal(authPersonalized.status, 200);
  const privateLinks = authPersonalized.body as Array<{ slug: string }>;
  assert.deepEqual(privateLinks.map((l) => l.slug), ['private-a']);

  const otherPersonalized = await invokeLinks(handler, {
    method: 'GET',
    query: { type: 'personalized' },
    token: 'token-b'
  });
  assert.equal(otherPersonalized.status, 200);
  assert.deepEqual(otherPersonalized.body, []);
});

test('POST allows anonymous public creation (with or without slug) and requires login for personalized', async () => {
  const { db, handler } = buildTestApp();

  const anonPublic = await invokeLinks(handler, {
    method: 'POST',
    body: {
      slug: 'anon-link',
      originalUrl: 'https://example.com/anon',
      description: 'Created anonymously',
      userId: 'spoofed-user',
      isPersonalized: false
    }
  });
  assert.equal(anonPublic.status, 201);
  const createdPublic = anonPublic.body as { slug: string; userId?: string; isPersonalized?: boolean };
  assert.equal(createdPublic.slug, 'anon-link');
  assert.equal(createdPublic.userId, undefined);
  assert.equal(createdPublic.isPersonalized, false);

  const anonAutoSlug = await invokeLinks(handler, {
    method: 'POST',
    body: {
      slug: '',
      originalUrl: 'https://example.com/auto'
    }
  });
  assert.equal(anonAutoSlug.status, 201);
  assert.match((anonAutoSlug.body as { slug: string }).slug, /^[A-Za-z0-9]{6}$/);

  const anonPersonalized = await invokeLinks(handler, {
    method: 'POST',
    body: {
      slug: 'secret-one',
      originalUrl: 'https://example.com/secret',
      isPersonalized: true
    }
  });
  assert.equal(anonPersonalized.status, 401);

  const authPersonalized = await invokeLinks(handler, {
    method: 'POST',
    token: 'token-a',
    body: {
      slug: 'secret-one',
      originalUrl: 'https://example.com/secret',
      userId: 'user_b',
      isPersonalized: true
    }
  });
  assert.equal(authPersonalized.status, 201);
  const createdPrivate = authPersonalized.body as { userId?: string; isPersonalized?: boolean };
  assert.equal(createdPrivate.userId, 'user_a');
  assert.equal(createdPrivate.isPersonalized, true);
  assert.equal(db.rows.some((r) => r.slug === 'secret-one' && r.user_id === 'user_a'), true);
});

test('POST rejects unsafe URLs and reserved slugs even for authenticated users', async () => {
  const { handler } = buildTestApp();

  const xssRes = await invokeLinks(handler, {
    method: 'POST',
    body: { slug: 'bad-url', originalUrl: 'javascript:alert(1)' }
  });
  assert.equal(xssRes.status, 400);

  const reservedRes = await invokeLinks(handler, {
    method: 'POST',
    token: 'token-a',
    body: { slug: 'api', originalUrl: 'https://example.com' }
  });
  assert.equal(reservedRes.status, 400);
});

test('PUT allows anonymous edit and restore of public links, while protecting personalized links by owner', async () => {
  const { db, handler } = buildTestApp();

  // Anonymous update of public link succeeds and ignores spoofed clicks/userId
  const publicEdit = await invokeLinks(handler, {
    method: 'PUT',
    body: {
      id: PUBLIC_ID,
      slug: 'public-renamed',
      originalUrl: 'https://example.com/public-v2',
      description: 'Updated',
      clicks: 9999,
      isDeleted: true
    }
  });
  assert.equal(publicEdit.status, 200);
  const publicRow = db.rows.find((r) => r.id === PUBLIC_ID)!;
  assert.equal(publicRow.slug, 'public-renamed');
  assert.equal(publicRow.clicks, 3);
  assert.equal(publicRow.is_deleted, true);

  // Anonymous restore from public trash succeeds
  const publicRestore = await invokeLinks(handler, {
    method: 'PUT',
    body: {
      id: PUBLIC_ID,
      slug: 'public-renamed',
      originalUrl: 'https://example.com/public-v2',
      isDeleted: false
    }
  });
  assert.equal(publicRestore.status, 200);
  assert.equal(publicRow.is_deleted, false);

  // Duplicate slug returns 409
  const dupSlug = await invokeLinks(handler, {
    method: 'PUT',
    body: {
      id: PUBLIC_ID,
      slug: 'private-a',
      originalUrl: 'https://example.com/public-v2'
    }
  });
  assert.equal(dupSlug.status, 409);

  // Non-UUID id returns 400
  const badId = await invokeLinks(handler, {
    method: 'PUT',
    body: {
      id: 'not-a-uuid',
      originalUrl: 'https://example.com'
    }
  });
  assert.equal(badId.status, 400);

  // Personalized link requires owner auth
  const anonPrivateEdit = await invokeLinks(handler, {
    method: 'PUT',
    body: { id: USER_A_ID, originalUrl: 'https://example.com/hijack' }
  });
  assert.equal(anonPrivateEdit.status, 401);

  const otherUserEdit = await invokeLinks(handler, {
    method: 'PUT',
    token: 'token-b',
    body: { id: USER_A_ID, originalUrl: 'https://example.com/hijack' }
  });
  assert.equal(otherUserEdit.status, 403);

  const ownerEdit = await invokeLinks(handler, {
    method: 'PUT',
    token: 'token-a',
    body: { id: USER_A_ID, originalUrl: 'https://example.com/private-v2' }
  });
  assert.equal(ownerEdit.status, 200);
  assert.equal(db.rows.find((r) => r.id === USER_A_ID)!.original_url, 'https://example.com/private-v2');
});

test('DELETE allows anonymous soft-delete on public links and fails closed on personalized and null-flag rows', async () => {
  const { db, handler } = buildTestApp();

  const badId = await invokeLinks(handler, { method: 'DELETE', query: { id: 'bad' } });
  assert.equal(badId.status, 400);

  const anonPublicDelete = await invokeLinks(handler, {
    method: 'DELETE',
    query: { id: PUBLIC_ID }
  });
  assert.equal(anonPublicDelete.status, 200);
  assert.equal(db.rows.find((r) => r.id === PUBLIC_ID)!.is_deleted, true);

  const anonPrivateDelete = await invokeLinks(handler, {
    method: 'DELETE',
    query: { id: USER_A_ID }
  });
  assert.equal(anonPrivateDelete.status, 401);

  const otherUserDelete = await invokeLinks(handler, {
    method: 'DELETE',
    token: 'token-b',
    query: { id: USER_A_ID }
  });
  assert.equal(otherUserDelete.status, 403);

  const ownerDelete = await invokeLinks(handler, {
    method: 'DELETE',
    token: 'token-a',
    query: { id: USER_A_ID }
  });
  assert.equal(ownerDelete.status, 200);
  assert.equal(db.rows.find((r) => r.id === USER_A_ID)!.is_deleted, true);

  // Malformed row with is_personalized: null fails closed for anonymous users
  const malformedPut = await invokeLinks(handler, {
    method: 'PUT',
    body: { id: MALFORMED_ID, originalUrl: 'https://example.com/x' }
  });
  assert.equal(malformedPut.status, 401);

  const malformedDelete = await invokeLinks(handler, {
    method: 'DELETE',
    query: { id: MALFORMED_ID }
  });
  assert.equal(malformedDelete.status, 401);
});

test('PUT preserves is_deleted when omitted and returns 404 if row cannot match scoped WHERE', async () => {
  const { db, handler } = buildTestApp();
  db.rows.push({
    id: '44444444-4444-4444-8444-444444444444',
    created_at: '2026-01-04T00:00:00.000Z',
    slug: 'trashed-public',
    original_url: 'https://example.com/trashed',
    description: 'In trash',
    clicks: 1,
    user_id: null,
    is_personalized: false,
    is_deleted: true
  });
  db.rows.push({
    id: '55555555-5555-4555-8555-555555555555',
    created_at: '2026-01-05T00:00:00.000Z',
    slug: 'legacy-owned-null-flag',
    original_url: 'https://example.com/legacy-owned',
    description: 'Null is_personalized with owner',
    clicks: 0,
    user_id: 'user_a',
    is_personalized: null,
    is_deleted: false
  });

  // Omitting isDeleted must NOT silently restore a trashed link
  const editWithoutFlag = await invokeLinks(handler, {
    method: 'PUT',
    body: {
      id: '44444444-4444-4444-8444-444444444444',
      originalUrl: 'https://example.com/trashed-v2'
    }
  });
  assert.equal(editWithoutFlag.status, 200);
  const trashedRow = db.rows.find((r) => r.id === '44444444-4444-4444-8444-444444444444')!;
  assert.equal(trashedRow.is_deleted, true);
  assert.equal(trashedRow.original_url, 'https://example.com/trashed-v2');

  // If scoped UPDATE matches 0 rows (e.g. legacy null is_personalized), return 404 not 200
  const zeroRowUpdate = await invokeLinks(handler, {
    method: 'PUT',
    token: 'token-a',
    body: {
      id: '55555555-5555-4555-8555-555555555555',
      originalUrl: 'https://example.com/x'
    }
  });
  assert.equal(zeroRowUpdate.status, 404);
});

test('POST with omitted slug retries on insert 23505 collision and DB select errors surface as 500', async () => {
  const db = createMockSupabase(makeSeedRows(), { failFirstInsertWith23505: true });
  const retryingHandler = withApi(
    createLinksHandler({ supabase: db.client, requireUser: fakeRequireUser }),
    ['GET', 'POST', 'PUT', 'DELETE']
  );

  const retryRes = await invokeLinks(retryingHandler, {
    method: 'POST',
    body: { originalUrl: 'https://example.com/retry-me' }
  });
  assert.equal(retryRes.status, 201);
  assert.equal(db.getInsertAttempts(), 2);

  // Supabase lookup failure should surface 500 instead of masked 404
  const failingClient = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return { data: null, error: { code: 'PGRST000', message: 'db down' } };
        }
      };
    }
  } as unknown as Pick<SupabaseClient, 'from'>;

  const failingHandler = withApi(
    createLinksHandler({ supabase: failingClient, requireUser: fakeRequireUser }),
    ['GET', 'POST', 'PUT', 'DELETE']
  );

  const putErr = await invokeLinks(failingHandler, {
    method: 'PUT',
    body: { id: PUBLIC_ID, originalUrl: 'https://example.com' }
  });
  assert.equal(putErr.status, 500);

  const delErr = await invokeLinks(failingHandler, {
    method: 'DELETE',
    query: { id: PUBLIC_ID }
  });
  assert.equal(delErr.status, 500);
});
