/* ---------- Reddit API (uses the browser's existing reddit.com login) ---------- */

class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function jsonPath(path) {
  if (/\.json$/.test(path)) return path;
  const p = path.replace(/\/+$/, '');
  return p ? p + '.json' : '/.json';
}

function textSnippet(text) {
  return String(text || '')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function buildGetUrl(path, params, simple) {
  const p = simple ? path.replace(/\/hot\/?$/, '') || '/' : path;
  const url = new URL(jsonPath(p), location.origin);
  if (params) {
    for (const k in params) {
      let val = params[k];
      if (val == null || val === '') continue;
      if (simple && k === 'limit' && Number(val) > 25) val = 25;
      url.searchParams.set(k, val);
    }
  }
  url.searchParams.set('raw_json', '1');
  return url.href;
}

/** Reddit's JSON API. Throws ApiError (code 403 / 'blocked' when Reddit refuses it). */
async function jsonGet(path, params) {
  const tried = [];
  let lastErr = null;
  for (const simple of [false, true]) {
    const url = buildGetUrl(path, params, simple);
    let res;
    try {
      const opts = { credentials: 'include' };
      if (!simple) opts.headers = { Accept: 'application/json' };
      res = await fetch(url, opts);
    } catch (e) {
      throw new ApiError('Network error. Check your connection and try again.', 'network');
    }
    if (/\/over18/.test(res.url)) throw new ApiError('This community is marked as 18+.', 'over18');
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not json */ }
    if (res.ok && json) return json;
    const reason = json && json.reason;
    if (reason === 'private') throw new ApiError('This community is private.', 'private');
    if (reason === 'quarantined') throw new ApiError('This community is quarantined. Open it on reddit.com to opt in.', 'quarantined');
    if (reason === 'banned') throw new ApiError('This community has been banned.', 'banned');
    if (reason === 'gated') throw new ApiError('This community requires opting in on reddit.com.', 'gated');
    if (res.status === 404) throw new ApiError('Not found.', 404);
    if (res.status === 429) throw new ApiError('Reddit is rate-limiting requests. Wait a moment and retry.', 429);
    tried.push('json' + (simple ? ' (simple)' : '') + ': ' + url + ' → ' + res.status + ' "' + textSnippet(text) + '"');
    lastErr = new ApiError(res.status === 403 ? 'Reddit refused the request (403).' : 'Unexpected response from Reddit (' + res.status + ').',
      res.status === 403 || (res.ok && !json) ? 'blocked' : res.status);
    if (lastErr.code !== 'blocked') break;
  }
  lastErr.details = tried.join('\n');
  throw lastErr;
}

// Reddit blocks the JSON feed for posts/comments for some accounts. When that happens we read
// the same data from old.reddit.com's regular pages instead (see 02b-html.js).
let htmlMode = false;
try { htmlMode = sessionStorage.getItem('br:html') === '1'; } catch (e) { /* ignore */ }

async function apiGet(path, params) {
  const convertible = htmlConvertible(path);
  if (convertible && htmlMode) return htmlGet(path, params);
  try {
    return await jsonGet(path, params);
  } catch (e) {
    if (!convertible || e.code !== 'blocked') throw e;
    htmlMode = true;
    try { sessionStorage.setItem('br:html', '1'); } catch (err) { /* ignore */ }
    try {
      return await htmlGet(path, params);
    } catch (e2) {
      e2.details = (e.details ? e.details + '\n' : '') + (e2.details || '');
      throw e2;
    }
  }
}

let mePromise = null;
function getMe(force) {
  if (!mePromise || force) {
    mePromise = jsonGet('/api/me')
      .then((j) => (j && j.data && j.data.name ? j.data : null))
      .catch(() => htmlDoc('/message/unread/').then(meFromDoc).catch(() => null))
      .then((me) => {
        meSync = me;
        return me;
      });
  }
  return mePromise;
}
let meSync = null; // resolved copy for synchronous checks
function myName() {
  return meSync ? meSync.name : null;
}

async function apiPost(path, data, retried) {
  const me = await getMe();
  if (!me) throw new ApiError('Log in to Reddit to do that.', 'login');
  const body = new URLSearchParams();
  for (const k in data) if (data[k] != null) body.set(k, data[k]);
  body.set('api_type', 'json');
  body.set('uh', me.modhash);
  let res;
  try {
    res = await fetch(location.origin + path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Modhash': me.modhash },
      body: body.toString(),
    });
  } catch (e) {
    throw new ApiError('Network error. Check your connection and try again.', 'network');
  }
  if (res.status === 403 && !retried) {
    // modhash may be stale (e.g. logged in again in another tab)
    await getMe(true);
    return apiPost(path, data, true);
  }
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* empty body */ }
  if (!res.ok) {
    if (res.status === 429) throw new ApiError('Reddit is rate-limiting you. Try again in a bit.', 429);
    throw new ApiError('Reddit returned an error (' + res.status + ').', res.status);
  }
  const errs = json && json.json && json.json.errors;
  if (errs && errs.length) throw new ApiError(errs.map((e) => e[1] || e[0]).join(' '), 'api');
  return json;
}

const api = {
  vote: (fullname, dir) => apiPost('/api/vote', { id: fullname, dir }),
  save: (fullname, on) => apiPost(on ? '/api/save' : '/api/unsave', { id: fullname }),
  hide: (fullname, on) => apiPost(on ? '/api/hide' : '/api/unhide', { id: fullname }),
  del: (fullname) => apiPost('/api/del', { id: fullname }),
  subscribe: (srName, on) => apiPost('/api/subscribe', { action: on ? 'sub' : 'unsub', sr_name: srName }),
  readMessage: (fullname) => apiPost('/api/read_message', { id: fullname }),
  readAll: () => apiPost('/api/read_all_messages', {}),
  async comment(parentFullname, text) {
    const j = await apiPost('/api/comment', { thing_id: parentFullname, text });
    const t = j.json && j.json.data && j.json.data.things && j.json.data.things[0];
    if (!t) throw new ApiError('Reddit did not return the new comment.', 'api');
    return t.data;
  },
  async edit(fullname, text) {
    const j = await apiPost('/api/editusertext', { thing_id: fullname, text });
    const t = j.json && j.json.data && j.json.data.things && j.json.data.things[0];
    return t ? t.data : null;
  },
  async moreChildren(linkFullname, ids, sort) {
    const data = { api_type: 'json', link_id: linkFullname, children: ids.join(','), sort, limit_children: 'false' };
    let j;
    try {
      j = await jsonGet('/api/morechildren', data);
    } catch (e) {
      if (e.code !== 'blocked') throw e;
      j = await apiPost('/api/morechildren', data); // old.reddit's own pages use POST
    }
    return (j.json && j.json.data && j.json.data.things) || [];
  },
};

/* subscriptions, cached for an hour */
async function getSubscriptions(force) {
  const cached = readJSON('br:subs', null);
  const me = await getMe();
  if (!me) return [];
  if (!force && cached && cached.user === me.name && Date.now() - cached.t < 3600e3) return cached.list;
  const list = [];
  let after = null;
  for (let i = 0; i < 10; i++) {
    const j = await apiGet('/subreddits/mine/subscriber', { limit: 100, after });
    for (const c of j.data.children) {
      const d = c.data;
      list.push({ name: d.display_name, icon: (d.community_icon || d.icon_img || '').split('?')[0] || null, user: d.subreddit_type === 'user' });
    }
    after = j.data.after;
    if (!after) break;
  }
  list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  writeJSON('br:subs', { user: me.name, t: Date.now(), list });
  return list;
}

function requireLogin(e) {
  if (e && e.code === 'login') {
    toast('Log in to Reddit to do that', 'Log in', () => goLogin());
    return true;
  }
  return false;
}

function goLogin() {
  location.href = 'https://www.reddit.com/login/?dest=' + encodeURIComponent(location.href);
}
