import { supabase } from './_lib/supabase.js';
import { requireUser } from './_lib/auth.js';
import { createLinksHandler } from './_lib/linksHandler.js';
import { withApi } from './_lib/withApi.js';

export default withApi(
  createLinksHandler({ supabase, requireUser }),
  ['GET', 'POST', 'PUT', 'DELETE']
);
