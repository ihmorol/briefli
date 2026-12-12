import { verifyToken } from '@clerk/backend';
import type { VercelRequest } from '@vercel/node';
import { ApiError, unauthorized } from './apiError.js';

// Verifies the request's Bearer token and returns the Clerk user id.
// Throws ApiError(401) on a missing or invalid token; response rendering is
// owned by withApi.
export async function requireUser(
  req: VercelRequest,
  missingMessage = 'Sign in required for personalized links'
): Promise<string> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw unauthorized(missingMessage);
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw unauthorized(missingMessage);
  }

  try {
    const { sub: userId } = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY
    });
    if (typeof userId !== 'string' || userId.length === 0) {
      throw unauthorized('Invalid token');
    }
    return userId;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    console.error('Auth Error:', error);
    throw unauthorized('Invalid token');
  }
}
