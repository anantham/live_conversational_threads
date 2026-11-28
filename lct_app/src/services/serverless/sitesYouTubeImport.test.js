// @vitest-environment node
// Test intent: tests/intent/youtube-import.md. YouTube is a stubbed fetch; no network, no keys, no spend.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../../sites/worker.js';
import { extractPlaylistPage } from '../../../sites/youtubeImport.js';

const SITE = 'https://fixture-youtube.example.chatgpt.site';
const VIDEO = 'kvL2PFa2fyM', OTHER = '6HmR9IaqM88', THIRD = 'F9egy3kz8-g', LIST = 'PLGtOBavor_HPxWL2SMqaOczXLRZq0Ru7y';
const CAPTIONS = '<timedtext format="3"><body><p t="0" d="3000"><s>hello</s><s t="500"> world</s></p><p t="3100" d="2000"><s>second</s> <s>line</s></p></body></timedtext>';
const get = (path, { headers = { 'x-lct-youtube-import': 'v1' }, signal, method = 'GET' } = {}) => new Request(SITE + '/api/cloud/youtube' + path, { method, headers, signal });
const transcriptUrl = id => `/transcript?v=${id}`;
const resolveUrl = link => `/resolve?url=${encodeURIComponent(link)}`;
const player = (over = {}) => ({ playabilityStatus: { status: 'OK' }, videoDetails: { title: 'A synthetic podcast', lengthSeconds: '6448' },
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=' + VIDEO + '&caps=asr&fmt=srv3' }] } }, ...over });
const lockup = (id, title, badge) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
  metadata: { lockupMetadataViewModel: { title: { content: title } } },
  contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: badge } }] } }] } } } });
const page = (items, token) => ({ metadata: { playlistMetadataRenderer: { title: 'Podcast' } },
  contents: { items, ...(token ? { more: { continuationCommand: { token } } } : {}) } });
let env, calls, routes, unguarded;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  env = { LCT_OPENROUTER_AUDIENCE: 'public' }; calls = []; unguarded = [];
  routes = {
    player: () => json(player()), timedtext: () => new Response(CAPTIONS, { status: 200 }),
    oembed: () => json({ title: 'A synthetic podcast' }),
    browse: body => body.continuation ? json(page([lockup(THIRD, 'Third', '5:00')])) : json(page([lockup(VIDEO, 'First', '1:47:28'), lockup(OTHER, 'Second', '20:01')], 'next-page')),
  };
  // Like the real fetch, this follows a 3xx unless the call says redirect: 'manual', so dropping that option changes what the Worker sees.
  const upstreamFetch = vi.fn(async (url, init = {}) => {
    const target = new URL(url);
    calls.push({ url: target.href, method: init.method || 'GET', redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null });
    if (init.redirect !== 'manual') unguarded.push(target.href);
    const key = target.pathname.includes('/player') ? 'player' : target.pathname.includes('/browse') ? 'browse'
      : target.pathname.includes('timedtext') ? 'timedtext' : target.pathname.includes('oembed') ? 'oembed' : 'unknown';
    const response = await routes[key](init.body ? JSON.parse(init.body) : null, target, init);
    const location = response.headers.get('location');
    if (init.redirect !== 'manual' && response.status >= 300 && response.status < 400 && location) return upstreamFetch(location, init);
    return response;
  });
  vi.stubGlobal('fetch', upstreamFetch);
});
afterEach(() => {
  // Every upstream call refuses redirects itself; a test that checks only the final status would miss a followed one.
  try { expect(unguarded, 'upstream calls made without redirect: manual').toEqual([]); }
  finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});
const body = async response => response.json();

describe('access', () => {
  it('refuses a request that does not carry the Site header, before any upstream call', async () => {
    const response = await worker.fetch(get(transcriptUrl(VIDEO), { headers: {} }), env);
    expect(response.status).toBe(403);
    expect((await body(response)).error).toBe('consent');
    expect(calls).toEqual([]);
  });
  it('requires sign-in unless the Site is configured public, and calls nothing when it refuses', async () => {
    for (const unconfigured of [{}, { LCT_OPENROUTER_AUDIENCE: 'authenticated' }]) {
      const response = await worker.fetch(get(transcriptUrl(VIDEO)), unconfigured);
      expect(response.status).toBe(401);
      expect((await body(response)).error).toBe('sign_in');
    }
    expect(calls).toEqual([]);
  });
  it('accepts a signed-in visitor on a non-public Site', async () => {
    const request = get(transcriptUrl(VIDEO)); request.headers.set('oai-authenticated-user-id', 'synthetic-user');
    expect((await worker.fetch(request, { LCT_OPENROUTER_AUDIENCE: 'authenticated' })).status).toBe(200);
  });
  it('answers only GET, and leaves other paths alone', async () => {
    expect((await worker.fetch(get(transcriptUrl(VIDEO), { method: 'POST', headers: { 'x-lct-youtube-import': 'v1' } }), env)).status).toBe(405);
    const other = await worker.fetch(new Request(SITE + '/api/cloud/youtube/elsewhere', { headers: { 'x-lct-youtube-import': 'v1' } }), env);
    expect(other.status).toBe(404); // falls through to the backend-unavailable answer, not a YouTube one
    expect(calls).toEqual([]);
  });
});

describe('transcript', () => {
  it('returns timed cues, the title, length and which caption track was used', async () => {
    const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await body(response)).toEqual({
      video: { id: VIDEO, title: 'A synthetic podcast', length_seconds: 6448 }, caption: { language: 'en', kind: 'auto' },
      cues: [{ start_ms: 0, end_ms: 3000, text: 'hello world' }, { start_ms: 3100, end_ms: 5100, text: 'second line' }] });
  });
  it('talks only to youtube.com, with the validated id, and never forwards the visitor\'s headers', async () => {
    const request = get(transcriptUrl(VIDEO)); request.headers.set('cookie', 'session=secret'); request.headers.set('authorization', 'Bearer secret');
    await worker.fetch(request, env);
    expect(calls.map(call => new URL(call.url).origin)).toEqual(['https://www.youtube.com', 'https://www.youtube.com']);
    expect(calls[0].body.videoId).toBe(VIDEO);
    expect(calls[1].url).toContain('/api/timedtext');
    expect(calls[1].url).not.toContain('fmt=');
    const sent = JSON.stringify(vi.mocked(fetch).mock.calls);
    expect(sent).not.toContain('secret');
  });
  it('rejects a malformed video id without calling YouTube', async () => {
    for (const id of ['short', 'a'.repeat(12), '../../etc/passwd', 'kvL2PFa2fy!', '']) {
      const response = await worker.fetch(get(transcriptUrl(id)), env);
      expect(response.status, id).toBe(400);
    }
    expect(calls).toEqual([]);
  });
  it('never fetches a caption address that is not a youtube.com timedtext address', async () => {
    for (const baseUrl of ['https://evil.example/api/timedtext?v=x', 'https://www.youtube.com.evil.example/api/timedtext', 'https://www.youtube.com/other/path', 'http://www.youtube.com/api/timedtext', 'https://user:pw@www.youtube.com/api/timedtext?v=x', 'not a url']) {
      routes.player = () => json(player({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl }] } } }));
      calls.length = 0;
      const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
      expect(response.status, baseUrl).toBe(502);
      expect(calls.filter(call => !call.url.includes('/youtubei/v1/player')), baseUrl).toEqual([]);
    }
  });
  it.each([
    ['private or blocked', { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'secret upstream reason' } }, 502, 'youtube_blocked'],
    ['removed', { playabilityStatus: { status: 'ERROR', reason: 'secret upstream reason' } }, 404, 'unavailable'],
    ['no captions', { captions: undefined }, 404, 'no_captions'],
    ['live', { videoDetails: { isLive: true, title: 'x' } }, 422, 'live'],
  ])('says plainly when a video is %s', async (_label, over, status, code) => {
    routes.player = () => json(player(over));
    const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
    expect(response.status).toBe(status);
    const result = await body(response);
    expect(result.error).toBe(code);
    expect(JSON.stringify(result)).not.toContain('secret upstream reason');
  });
  it('reports an upstream failure without relaying upstream text', async () => {
    routes.player = () => new Response('internal detail: token=abc123', { status: 500 });
    const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
    expect(response.status).toBe(502);
    expect(JSON.stringify(await body(response))).not.toContain('abc123');
  });
  it('refuses captions larger than the import accepts', async () => {
    routes.timedtext = () => new Response('x', { status: 200, headers: { 'content-length': String(5 * 1024 * 1024) } });
    expect((await worker.fetch(get(transcriptUrl(VIDEO)), env)).status).toBe(413);
    routes.timedtext = () => new Response('x'.repeat(4 * 1024 * 1024 + 1), { status: 200 });
    expect((await worker.fetch(get(transcriptUrl(VIDEO)), env)).status).toBe(413);
  });
  it('fails loudly on empty captions rather than returning an empty transcript', async () => {
    routes.timedtext = () => new Response('<timedtext><body><p t="0" d="1">\n</p></body></timedtext>', { status: 200 });
    const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
    expect(response.status).toBe(502);
    expect((await body(response)).error).toBe('captions_empty');
  });
  it.each([
    ['captions', 'timedtext', transcriptUrl(VIDEO), 502],
    ['the player', 'player', transcriptUrl(VIDEO), 502],
    ['a playlist page', 'browse', resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`), 502],
    ['oEmbed (the title is only a courtesy)', 'oembed', resolveUrl(`https://youtu.be/${VIDEO}`), 200],
  ])('does not follow a redirect from %s, and releases the redirect\'s body', async (_label, stage, path, status) => {
    let released = false;
    // The other host would answer plausibly, so only refusing the redirect keeps its answer out.
    routes.unknown = routes[stage];
    routes[stage] = () => new Response(new ReadableStream({ cancel() { released = true; } }), { status: 302, headers: { location: 'https://evil.example/' } });
    const response = await worker.fetch(get(path), env);
    expect(response.status).toBe(status);
    expect(calls.some(call => call.url.includes('evil.example'))).toBe(false);
    expect(released).toBe(true);
  });
});

describe('resolve', () => {
  it('names a single video and refuses a bad link without calling YouTube', async () => {
    const ok = await worker.fetch(get(resolveUrl(`https://youtu.be/${VIDEO}`)), env);
    expect(await body(ok)).toEqual({ kind: 'video', playlist_id: null, title: 'A synthetic podcast',
      videos: [{ id: VIDEO, title: 'A synthetic podcast', duration_seconds: null }], truncated: false, selected_video_id: VIDEO });
    calls.length = 0;
    for (const link of ['', 'https://example.com/x', 'https://www.youtube.com/playlist?list=RDabcdefghijklmnop']) {
      expect((await worker.fetch(get(resolveUrl(link)), env)).status, link).toBe(400);
    }
    expect(calls).toEqual([]);
  });
  it('still resolves a video whose owner disabled embedding (oEmbed refuses it); the transcript step decides', async () => {
    for (const status of [400, 401, 403, 404, 500]) {
      routes.oembed = () => new Response('nope', { status });
      const response = await worker.fetch(get(resolveUrl(`https://youtu.be/${VIDEO}`)), env);
      expect(response.status, String(status)).toBe(200);
      expect((await body(response)).videos).toEqual([{ id: VIDEO, title: null, duration_seconds: null }]);
    }
  });
  it('lists a playlist across pages, once each, with durations, title and the linked video', async () => {
    const response = await worker.fetch(get(resolveUrl(`https://www.youtube.com/watch?v=${OTHER}&list=${LIST}`)), env);
    expect(await body(response)).toEqual({ kind: 'playlist', playlist_id: LIST, title: 'Podcast', truncated: false, selected_video_id: OTHER,
      videos: [{ id: VIDEO, title: 'First', duration_seconds: 6448 }, { id: OTHER, title: 'Second', duration_seconds: 1201 }, { id: THIRD, title: 'Third', duration_seconds: 300 }] });
    expect(calls.map(call => call.body?.browseId || call.body?.continuation)).toEqual(['VL' + LIST, 'next-page']);
  });
  it('stops at the page limit and says the list was cut short', async () => {
    let page_n = 0;
    routes.browse = () => json(page([lockup(`${String(page_n).padStart(2, '0')}abcdefghi`.slice(0, 11), 'v' + page_n, '1:00')], 'again' + (page_n += 1)));
    const result = await body(await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env));
    expect(result.truncated).toBe(true);
    expect(result.videos).toHaveLength(4);
    expect(calls).toHaveLength(4);
  });
  it('says a private, empty or missing playlist is unavailable', async () => {
    routes.browse = () => json(page([]));
    const response = await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env);
    expect(response.status).toBe(404);
    expect((await body(response)).error).toBe('unavailable');
  });
});

describe('time and size limits', () => {
  afterEach(() => vi.useRealTimers());
  // Headers arrive at once, then the body never finishes; the stream errors only when the request is aborted.
  const stalled = (init, first = '') => new Response(new ReadableStream({
    start(controller) { if (first) controller.enqueue(new TextEncoder().encode(first)); init.signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError'))); } }), { status: 200 });
  it('answers 504 when captions send headers and then stall', async () => {
    vi.useFakeTimers();
    routes.timedtext = (_body, _target, init) => stalled(init, '<timedtext>');
    const pending = worker.fetch(get(transcriptUrl(VIDEO)), env);
    await vi.advanceTimersByTimeAsync(20_001);
    const response = await pending;
    expect(response.status).toBe(504);
    expect((await body(response)).error).toBe('timeout');
  });
  it('answers 504 when a playlist page sends headers and then stalls', async () => {
    vi.useFakeTimers();
    routes.browse = (_body, _target, init) => stalled(init);
    const pending = worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env);
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await pending).status).toBe(504);
  });
  it('answers 408 and stops reading when the visitor cancels mid-body', async () => {
    const controller = new AbortController();
    routes.timedtext = (_body, _target, init) => { setTimeout(() => controller.abort(), 5); return stalled(init, '<timedtext>'); };
    const response = await worker.fetch(get(transcriptUrl(VIDEO), { signal: controller.signal }), env);
    expect(response.status).toBe(408);
  });
  it('refuses a JSON page larger than the cap', async () => {
    routes.browse = () => new Response('x', { status: 200, headers: { 'content-length': String(7 * 1024 * 1024) } });
    expect((await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env)).status).toBe(413);
  });
  it('refuses a playlist page that passes the 6 MiB cap without declaring its length, and stops reading it', async () => {
    let cancelled = false, sent = 0;
    const megabyte = new Uint8Array(1024 * 1024).fill(120);
    routes.browse = () => new Response(new ReadableStream({
      pull(controller) { if (sent === 12) controller.close(); else { sent += 1; controller.enqueue(megabyte); } },
      cancel() { cancelled = true; } }), { status: 200 });
    const response = await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env);
    expect(response.status).toBe(413);
    expect((await body(response)).error).toBe('captions_too_large');
    expect(cancelled).toBe(true);
  });
  it('answers 504 when the player sends headers and then stalls, and asks for no captions', async () => {
    vi.useFakeTimers();
    routes.player = (_body, _target, init) => stalled(init, '{"playabilityStatus":');
    const pending = worker.fetch(get(transcriptUrl(VIDEO)), env);
    await vi.advanceTimersByTimeAsync(12_001);
    const response = await pending;
    expect(response.status).toBe(504);
    expect((await body(response)).error).toBe('timeout');
    expect(calls.some(call => call.url.includes('timedtext'))).toBe(false);
  });
  it('refuses a player answer larger than the 6 MiB cap', async () => {
    routes.player = () => new Response('x', { status: 200, headers: { 'content-length': String(6 * 1024 * 1024 + 1) } });
    const response = await worker.fetch(get(transcriptUrl(VIDEO)), env);
    expect(response.status).toBe(413);
    expect(calls.some(call => call.url.includes('timedtext'))).toBe(false);
  });
  it('still names the video, without a title, when oEmbed stalls past its 8-second limit', async () => {
    vi.useFakeTimers();
    routes.oembed = (_body, _target, init) => stalled(init, '{"title":');
    const pending = worker.fetch(get(resolveUrl(`https://youtu.be/${VIDEO}`)), env);
    await vi.advanceTimersByTimeAsync(8001);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await body(response)).toEqual({ kind: 'video', playlist_id: null, title: null,
      videos: [{ id: VIDEO, title: null, duration_seconds: null }], truncated: false, selected_video_id: VIDEO });
  });
  it.each([
    ['declares', () => new Response(JSON.stringify({ title: 'Oversized title' }), { status: 200, headers: { 'content-length': String(64 * 1024 + 1) } })],
    ['streams', () => new Response(JSON.stringify({ title: 'Oversized title', padding: 'x'.repeat(64 * 1024) }), { status: 200 })],
  ])('drops the title, and still names the video, when oEmbed %s more than its 64 KiB cap', async (_label, reply) => {
    routes.oembed = reply;
    const response = await worker.fetch(get(resolveUrl(`https://youtu.be/${VIDEO}`)), env);
    expect(response.status).toBe(200);
    expect((await body(response)).title).toBeNull();
  });
});

describe('long playlists', () => {
  const ids = (from, to) => Array.from({ length: to - from }, (_, index) => 'v' + String(from + index).padStart(10, '0'));
  it('says the list was cut when the last page ends with no token but the total passes the cap', async () => {
    routes.browse = body => body.continuation ? json(page(ids(200, 320).map(id => lockup(id, id, '1:00')))) : json(page(ids(0, 200).map(id => lockup(id, id, '1:00')), 'more'));
    const result = await body(await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env));
    expect(result.videos).toHaveLength(300);
    expect(result.truncated).toBe(true);
    expect(result.videos[0].id).toBe('v0000000000');
  });
  it('is not truncated at exactly the cap with nothing left', async () => {
    routes.browse = () => json(page(ids(0, 300).map(id => lockup(id, id, '1:00'))));
    const result = await body(await worker.fetch(get(resolveUrl(`https://www.youtube.com/playlist?list=${LIST}`)), env));
    expect([result.videos.length, result.truncated]).toEqual([300, false]);
  });
});

describe('extractPlaylistPage', () => {
  it('reads only the playlist\'s own list, not a sidebar or recommendations beside it', () => {
    const found = extractPlaylistPage({
      metadata: { playlistMetadataRenderer: { title: 'Mine' } },
      contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { items: [lockup(VIDEO, 'In list', '1:00'), { continuationCommand: { token: 'in-list-token' } }] } } }] } },
      secondaryContents: { items: [lockup(OTHER, 'Recommended', '2:00'), { continuationCommand: { token: 'recommendation-token' } }] } });
    expect(found.videos.map(video => video.id)).toEqual([VIDEO]);
    expect(found.continuation).toBe('in-list-token');
  });
  it('reads a continuation response from its actions, the older token form and the page-header title', () => {
    const found = extractPlaylistPage({ pageHeaderRenderer: { pageTitle: 'Header title' },
      onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: [lockup(THIRD, 'Next', '3:00'), { nextContinuationData: { continuation: 'legacy-token' } }] } }],
      contents: { twoColumnBrowseResultsRenderer: { tabs: [] } }, sidebar: lockup(OTHER, 'Not mine', '1:00') });
    expect(found.videos.map(video => video.id)).toEqual([THIRD]);
    expect(found.continuation).toBe('legacy-token');
    expect(found.title).toBe('Header title');
  });
  it('fails loudly rather than silently dropping the rest when a page is implausibly large', () => {
    const flat = Array.from({ length: 400_001 }, () => ({}));
    expect(() => extractPlaylistPage({ items: flat })).toThrow(expect.objectContaining({ code: 'upstream_failed' }));
  });
  it('reads the older renderer, skips unplayable entries, and ignores non-video lockups', () => {
    const found = extractPlaylistPage({ a: [{ playlistVideoRenderer: { videoId: VIDEO, title: { runs: [{ text: 'Old ' }, { text: 'style' }] }, lengthSeconds: '90' } },
      { playlistVideoRenderer: { videoId: OTHER, isPlayable: false, title: { simpleText: 'Hidden' } } },
      { lockupViewModel: { contentId: THIRD, contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } },
      { lockupViewModel: { contentId: 'not-an-id', contentType: 'LOCKUP_CONTENT_TYPE_VIDEO' } }] });
    expect(found.videos).toEqual([{ id: VIDEO, title: 'Old style', duration_seconds: 90 }]);
    expect(found.continuation).toBeNull();
  });
  it('survives a hostile deeply nested response without recursing without bound', () => {
    let deep = { lockupViewModel: { contentId: VIDEO, contentType: 'VIDEO' } };
    for (let index = 0; index < 100_000; index += 1) deep = { x: deep };
    expect(() => extractPlaylistPage(deep)).not.toThrow();
  });
});
