/** What one member may see of another. Used by every page that shows members. */
import type { MemberRecord } from './membersStore';

export type VisibleMember = Omit<MemberRecord, 'contributions' | 'lastRenewed' | 'otherEmails' | 'voting' | 'sheetKey'>;

/**
 * Drops the fields a member has chosen to hide. Contributions, renewal date,
 * voting status, extra login emails and the spreadsheet match are never included for anyone.
 * Pass `showHidden` for admins and for members viewing their own record.
 */
export function visibleMember(m: MemberRecord, showHidden = false): VisibleMember {
  const { contributions: _c, lastRenewed: _r, otherEmails: _o, voting: _v, sheetKey: _k, ...view } = m;
  if (showHidden) return view;
  for (const key of m.hidden ?? []) delete (view as Record<string, unknown>)[key === 'photo' ? 'hasPhoto' : key];
  // A ZIP code gives away roughly where someone lives, so it follows these.
  if (m.hidden?.includes('address') || m.hidden?.includes('city')) delete view.zip;
  delete view.hidden;
  return view;
}
