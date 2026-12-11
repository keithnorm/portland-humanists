import type { APIRoute } from 'astro';
import { getVideos, setVideos, diffRecords, logChanges, type VideoRecord } from '../../../../lib/membersStore';

export const prerender = false;

const LOGGED: (keyof VideoRecord)[] = ['title', 'date', 'presenter', 'description', 'youtubeId', 'vimeoId', 'vimeoHash'];

/** Accepts a YouTube or Vimeo link (including private Vimeo links with a hash). */
export function parseVideoUrl(raw: string): Pick<VideoRecord, 'youtubeId' | 'vimeoId' | 'vimeoHash'> | null {
  const s = raw.trim();
  let m = s.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  if (m) return { youtubeId: m[1] };
  // vimeo.com/123456789/abcdef1234, player.vimeo.com/video/123456789?h=abcdef1234
  m = s.match(/vimeo\.com\/(?:video\/)?(\d+)(?:\/([0-9a-f]{6,}))?/);
  if (m) {
    const hash = m[2] ?? s.match(/[?&]h=([0-9a-f]{6,})/)?.[1];
    return { vimeoId: m[1], ...(hash ? { vimeoHash: hash } : {}) };
  }
  return null;
}

// Admin add / edit / remove of library videos (RFP #2: "This info can only be
// added/deleted/edited by someone with admin credentials").
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const op = String(form.get('op') ?? 'save');
  const videos = await getVideos();
  const now = new Date().toISOString();
  const by = { byEmail: admin.email, byName: admin.name };

  if (op === 'remove') {
    const idx = videos.findIndex(v => v.id === id);
    if (idx === -1) return redirect('/members/admin/videos?msg=' + encodeURIComponent('Video not found.'), 303);
    const [gone] = videos.splice(idx, 1);
    await setVideos(videos);
    await logChanges([{ at: now, ...by, memberId: gone.id, memberName: gone.title, action: 'video-remove', changes: [] }]);
    return redirect('/members/admin/videos?msg=' + encodeURIComponent(`Removed "${gone.title}".`), 303);
  }

  const isNew = !id;
  const back = (msg: string) =>
    redirect(`/members/admin/video?${isNew ? '' : `id=${encodeURIComponent(id)}&`}msg=${encodeURIComponent(msg)}`, 303);

  let rec = isNew ? undefined : videos.find(v => v.id === id);
  if (!isNew && !rec) return back('Video not found.');

  const title = String(form.get('title') ?? '').trim().slice(0, 200);
  const date = String(form.get('date') ?? '').trim();
  const link = parseVideoUrl(String(form.get('url') ?? ''));
  if (!title) return back('A title is required.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return back('A recording date is required.');
  if (!link) return back('Paste a YouTube or Vimeo link.');

  if (!rec) {
    rec = { id: `v-${crypto.randomUUID().slice(0, 8)}`, title, uploadDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date()), addedBy: admin.name };
    videos.push(rec);
  }
  const before: Partial<VideoRecord> = isNew ? {} : structuredClone(rec);

  rec.title = title;
  rec.date = date;
  delete rec.youtubeId; delete rec.vimeoId; delete rec.vimeoHash;
  Object.assign(rec, link);
  for (const key of ['presenter', 'description'] as const) {
    const value = String(form.get(key) ?? '').trim().slice(0, key === 'description' ? 5000 : 200);
    if (value) rec[key] = value;
    else delete rec[key];
  }

  await setVideos(videos);
  await logChanges([{
    at: now, ...by, memberId: rec.id, memberName: rec.title,
    action: isNew ? 'video-add' : 'video-edit',
    changes: diffRecords(before, rec, LOGGED),
  }]);
  return redirect(`/members/admin/video?id=${encodeURIComponent(rec.id)}&msg=${encodeURIComponent(isNew ? 'Video added.' : 'Saved.')}`, 303);
};
