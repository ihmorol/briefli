// Fail-closed check: only rows explicitly marked is_personalized === false
// are public. Missing or null flags are treated as private.
export function isPublicLink(
  link: { is_personalized?: boolean | null }
): boolean {
  return link.is_personalized === false;
}

// Permission rule: public links may be modified by anyone (signed in or
// anonymous); personalized links may only be modified by their signed-in
// owner. Rejects null/empty userId so null === null can never match.
export function canModify(
  link: { is_personalized?: boolean | null; user_id?: string | null },
  userId: string | null
): boolean {
  if (isPublicLink(link)) {
    return true;
  }
  return typeof userId === 'string' && userId.length > 0 && link.user_id === userId;
}
