import test from 'node:test';
import assert from 'node:assert/strict';
import type { VercelRequest } from '@vercel/node';
import { ApiError } from '../api/_lib/apiError.js';
import { requireUser } from '../api/_lib/auth.js';

function makeReq(authorization?: string): VercelRequest {
  return {
    headers: authorization !== undefined ? { authorization } : {}
  } as unknown as VercelRequest;
}

test('requireUser rejects missing, non-Bearer, and empty Bearer headers with 401', async () => {
  for (const header of [undefined, '', 'Basic abc', 'Bearer ', 'Bearer    ']) {
    await assert.rejects(
      () => requireUser(makeReq(header), 'Custom auth message'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 401 &&
        err.message === 'Custom auth message'
    );
  }
});

test('requireUser rejects invalid JWT tokens with 401', async () => {
  await assert.rejects(
    () => requireUser(makeReq('Bearer not.a.valid.jwt')),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 401 &&
      err.message === 'Invalid token'
  );
});
