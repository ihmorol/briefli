import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { canModify, isPublicLink } from './permissions.js';
import { badRequest, conflict, forbidden, notFound } from './apiError.js';
import { LinkSchema, UpdateLinkSchema } from '../schema.js';
import { toDomain, toRowPatch, type LinkRow } from './linkRecord.js';
import { randomSlug } from '../../lib/slug.js';

const MAX_SLUG_ATTEMPTS = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Supabase surfaces Postgres errors with a `code` field; '23505' is
// unique_violation.
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error &&
  (error as { code?: unknown }).code === '23505';

export interface LinksHandlerDeps {
  supabase: Pick<SupabaseClient, 'from'>;
  requireUser: (req: VercelRequest, missingMessage?: string) => Promise<string>;
}

export function createLinksHandler({ supabase, requireUser }: LinksHandlerDeps) {
  return async function linksHandler(req: VercelRequest, res: VercelResponse) {
    switch (req.method) {
      case 'GET': {
        const { trash, type } = req.query;
        const isTrash = trash === 'true';

        let query = supabase
          .from('links')
          .select('*')
          .eq('is_deleted', isTrash);

        if (type === 'personalized') {
          // Personalized links are private: only the signed-in owner sees them.
          const userId = await requireUser(req);
          query = query.eq('user_id', userId).eq('is_personalized', true);
        } else {
          // Public links (default) are readable without signing in.
          query = query.eq('is_personalized', false);
        }

        const { data: links, error } = await query.order('created_at', { ascending: false });

        if (error) throw error;

        const formattedLinks = (links as LinkRow[]).map(toDomain);
        return res.status(200).json(formattedLinks);
      }

      case 'POST': {
        const validation = LinkSchema.safeParse(req.body);
        if (!validation.success) {
          throw badRequest(validation.error.issues[0].message);
        }

        const { originalUrl, description, isPersonalized } = validation.data;
        const requestedSlug = validation.data.slug;

        // Public links can be created without signing in; personalized links
        // require a verified Clerk user and are bound to that user id.
        let userId: string | null = null;
        if (isPersonalized) {
          userId = await requireUser(req);
        }

        const isGeneratedSlug = requestedSlug === undefined;
        const slug = requestedSlug ?? randomSlug();

        const { data: existing } = await supabase
          .from('links')
          .select('slug')
          .eq('slug', slug)
          .maybeSingle();

        if (existing) {
          throw conflict('Slug already exists');
        }

        const insertRow = toRowPatch({
          slug,
          originalUrl,
          description: description || '',
          clicks: 0,
          userId: isPersonalized ? userId : null,
          isPersonalized: !!isPersonalized,
          isDeleted: false
        });

        let inserted: LinkRow | null = null;

        for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
          const { data, error } = await supabase
            .from('links')
            .insert(insertRow)
            .select()
            .single();

          if (!error) {
            inserted = data as LinkRow;
            break;
          }

          if (!isUniqueViolation(error)) throw error;
          if (!isGeneratedSlug || attempt === MAX_SLUG_ATTEMPTS) {
            throw conflict('Slug already exists');
          }
          insertRow.slug = randomSlug();
        }

        if (!inserted) {
          throw conflict('Slug already exists');
        }

        return res.status(201).json(toDomain(inserted));
      }

      case 'PUT': {
        const validation = UpdateLinkSchema.safeParse(req.body);
        if (!validation.success) {
          throw badRequest(validation.error.issues[0].message);
        }

        const { id, slug: requestedSlug, originalUrl, description, isDeleted } = validation.data;

        const { data: existing } = await supabase
          .from('links')
          .select('slug, user_id, is_personalized')
          .eq('id', id)
          .maybeSingle();

        if (!existing) {
          throw notFound('Link not found');
        }

        const isPublic = isPublicLink(existing);
        let userId: string | null = null;

        if (!isPublic) {
          userId = await requireUser(req);
          if (!canModify(existing, userId)) {
            throw forbidden('Forbidden - You do not own this link');
          }
        }

        const slug = requestedSlug ?? existing.slug;

        if (existing.slug !== slug) {
          const { data: duplicate } = await supabase
            .from('links')
            .select('slug')
            .eq('slug', slug)
            .maybeSingle();

          if (duplicate) {
            throw conflict('Slug already exists');
          }
        }

        // SECURITY: clicks, userId, and isPersonalized are never mutable via PUT.
        const updates = toRowPatch({
          slug,
          originalUrl,
          description,
          isDeleted: typeof isDeleted === 'boolean' ? isDeleted : undefined
        });

        const baseUpdate = supabase
          .from('links')
          .update(updates)
          .eq('id', id);

        const { error } = isPublic
          ? await baseUpdate.eq('is_personalized', false)
          : await baseUpdate.eq('user_id', userId!).eq('is_personalized', true);

        if (error) {
          if (isUniqueViolation(error)) {
            throw conflict('Slug already exists');
          }
          throw error;
        }

        return res.status(200).json({ success: true });
      }

      case 'DELETE': {
        const { id } = req.query;
        if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
          throw badRequest('Valid link ID is required');
        }

        const { data: existing } = await supabase
          .from('links')
          .select('user_id, is_personalized')
          .eq('id', id)
          .maybeSingle();

        if (!existing) {
          throw notFound('Link not found');
        }

        const isPublic = isPublicLink(existing);
        let userId: string | null = null;

        if (!isPublic) {
          userId = await requireUser(req);
          if (!canModify(existing, userId)) {
            throw forbidden('Forbidden - You cannot delete this link');
          }
        }

        const baseDelete = supabase
          .from('links')
          .update(toRowPatch({ isDeleted: true }))
          .eq('id', id);

        const { error } = isPublic
          ? await baseDelete.eq('is_personalized', false)
          : await baseDelete.eq('user_id', userId!).eq('is_personalized', true);

        if (error) throw error;

        return res.status(200).json({ success: true });
      }
    }
  };
}
