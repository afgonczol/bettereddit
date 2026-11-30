/* ---------- Reading data from old.reddit.com's regular HTML pages ----------
 * Used when Reddit refuses the JSON feed. Each parser returns the same shapes as Reddit's
 * JSON API, so the views don't care where the data came from.
 */

function htmlConvertible(path) {
  const p = path.replace(/\.json$/, '').replace(/\/+$/, '') || '/';
  if (/^\/comments\/[a-z0-9]+$/i.test(p)) return true;
  if (/^\/(api|prefs)\b/.test(p)) return false;
  if (/^\/r\/[^/]+\/about/.test(p) || /^\/user\/[^/]+\/about/.test(p)) return false;
  if (p === '/subreddits/search') return false;
  if (p === '/subreddits/mine/subscriber') return true;
  return p === '/' || /^\/(r|user|u|message|search|hot|new|rising|top|controversial|best)\b/.test(p);
}

const absUrl = (u) => {
  if (!u) return '';
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return location.origin + u;
  return u;
};

function relPath(u) {
  try {
    const x = new URL(u, location.origin);
    return x.pathname + x.search;
  } catch (e) {
    return u;
  }
}

/* --- loading pages --- */

const PAGE_MARKERS = '#siteTable, .commentarea, .search-result-listing, #sr-header-area, .content .sitetable';

async function htmlDoc(path, params) {
  const url = new URL(path, location.origin);
  if (params) for (const k in params) if (params[k] != null && params[k] !== '') url.searchParams.set(k, params[k]);
  const tried = [];
  // 1. a normal background request for the page
  try {
    const res = await fetch(url.href, { credentials: 'include', headers: { Accept: 'text/html' } });
    if (/\/over18/.test(res.url)) throw new ApiError('This community is marked as 18+.', 'over18');
    const text = await res.text();
    if (res.ok) {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      if (doc.querySelector(PAGE_MARKERS)) {
        noteMe(doc);
        return doc;
      }
    }
    tried.push('page: ' + url.href + ' → ' + res.status + ' "' + textSnippet(text) + '"');
  } catch (e) {
    if (e.code === 'over18') throw e;
    tried.push('page: ' + url.href + ' → network error');
  }
  // 2. load it like a real page visit, in a hidden frame (scripts disabled)
  try {
    const doc = await frameDoc(url.href);
    if (doc.querySelector(PAGE_MARKERS)) {
      noteMe(doc);
      return doc;
    }
    if (doc.querySelector('form[action*="over18"]') || /\/over18/.test(doc.URL || '')) {
      throw new ApiError('This community is marked as 18+.', 'over18');
    }
    tried.push('frame: ' + url.href + ' → "' + textSnippet(doc.body ? doc.body.innerHTML : '') + '"');
  } catch (e) {
    if (e.code === 'over18') throw e;
    tried.push('frame: ' + url.href + ' → ' + (e.message || 'failed'));
  }
  const err = new ApiError('Reddit refused to load this page.', 'blocked');
  err.details = tried.join('\n');
  throw err;
}

function frameDoc(url) {
  return new Promise((resolve, reject) => {
    const f = document.createElement('iframe');
    f.setAttribute('data-br', '');
    f.setAttribute('sandbox', 'allow-same-origin'); // no scripts, but same-origin so we can read it
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:400px;height:300px;border:0;visibility:hidden';
    const timer = setTimeout(() => {
      f.remove();
      reject(new Error('timed out'));
    }, 25000);
    f.addEventListener('load', () => {
      clearTimeout(timer);
      try {
        const src = f.contentDocument;
        const doc = document.implementation.createHTMLDocument('');
        doc.replaceChild(doc.importNode(src.documentElement, true), doc.documentElement);
        Object.defineProperty(doc, 'URL', { value: f.contentWindow.location.href });
        resolve(doc);
      } catch (e) {
        reject(e);
      } finally {
        setTimeout(() => f.remove(), 0);
      }
    });
    f.src = url;
    document.body.appendChild(f);
  });
}

/* --- logged-in user, from the page config --- */

function meFromDoc(doc) {
  let modhash = null;
  let name = null;
  for (const s of doc.querySelectorAll('script')) {
    const t = s.textContent;
    if (!t.includes('"modhash"')) continue;
    const mh = /"modhash":\s*"([^"]*)"/.exec(t);
    const lg = /"logged":\s*"([^"]+)"/.exec(t);
    modhash = mh ? mh[1] : null;
    name = lg ? lg[1] : null;
    break;
  }
  if (!name) {
    const u = doc.querySelector('#header-bottom-right .user a');
    if (u && !/login|register/i.test(u.getAttribute('href') || '')) name = u.textContent.trim();
  }
  if (!name || !modhash) return null;
  const countEl = doc.querySelector('#header-bottom-right .message-count');
  const karma = doc.querySelector('#header-bottom-right .userkarma');
  return {
    name,
    modhash,
    inbox_count: countEl ? Number(countEl.textContent) || 0 : 0,
    has_mail: !!doc.querySelector('#mail.havemail'),
    link_karma: karma ? Number(karma.textContent.replace(/[^\d]/g, '')) || 0 : 0,
    comment_karma: 0,
  };
}

function noteMe(doc) {
  const me = meFromDoc(doc);
  if (!me) return;
  if (meSync && meSync.name === me.name) meSync.modhash = me.modhash;
  else if (!meSync) {
    meSync = me;
    mePromise = Promise.resolve(me);
    if (typeof updateBadge === 'function') updateBadge();
  }
}

/* --- media found in a post's expando --- */

function expandoDoc(el) {
  const exp = el.querySelector(':scope > .entry .expando, :scope .expando');
  if (!exp) return null;
  const cached = exp.getAttribute('data-cachedhtml');
  if (cached) return new DOMParser().parseFromString(cached, 'text/html').body;
  return exp;
}

function collectImages(root) {
  // group preview.redd.it / i.redd.it URLs by media id, keeping the largest version
  const byId = new Map();
  const consider = (u, node) => {
    if (!u) return;
    const url = absUrl(u);
    let x;
    try { x = new URL(url); } catch (e) { return; }
    if (!/^(preview|i)\.redd\.it$/.test(x.hostname)) return;
    const id = x.pathname.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/^.*-/, '');
    if (!id || /^(award|emoji)/i.test(id)) return;
    const w = x.searchParams.has('width') ? Number(x.searchParams.get('width')) : 99999;
    const cur = byId.get(id);
    const capEl = node.closest && node.closest('[class*="gallery"]');
    const capNode = capEl && capEl.querySelector('[class*="caption"]');
    if (!cur || w > cur.w) byId.set(id, { url, w, caption: (cur && cur.caption) || (capNode ? capNode.textContent.trim() : undefined) });
  };
  root.querySelectorAll('a[href], img[src], [data-src]').forEach((n) => {
    consider(n.getAttribute('href'), n);
    consider(n.getAttribute('src'), n);
    consider(n.getAttribute('data-src'), n);
  });
  return Array.from(byId.values());
}

/* --- posts --- */

function parseLinkThing(el) {
  const d = el.dataset;
  const name = d.fullname;
  const titleA = el.querySelector('a.title');
  const midcol = el.querySelector(':scope > .midcol');
  const likes = midcol ? (midcol.classList.contains('likes') ? true : midcol.classList.contains('dislikes') ? false : null) : null;
  const thumbImg = el.querySelector(':scope > a.thumbnail img');
  const flair = el.querySelector('.linkflairlabel');
  const time = el.querySelector('.tagline time');
  const url = absUrl(d.url || (titleA && titleA.getAttribute('href')) || '');
  const isSelf = el.classList.contains('self') || /^self\./.test(d.domain || '');
  const scoreEl = el.querySelector(':scope > .midcol .score.unvoted') || el.querySelector('.score.unvoted');
  let score = d.score != null && d.score !== '' ? Number(d.score) : NaN;
  if (isNaN(score) && scoreEl) score = Number(scoreEl.getAttribute('title') || scoreEl.textContent) || 0;
  let numComments = Number(d.commentsCount);
  if (isNaN(numComments)) {
    const c = el.querySelector('a.comments');
    numComments = c ? Number((c.textContent.match(/\d[\d,]*/) || ['0'])[0].replace(/,/g, '')) : 0;
  }
  const post = {
    _html: true,
    id: name.slice(3),
    name,
    title: titleA ? titleA.textContent.trim() : '',
    subreddit: d.subreddit || '',
    author: d.author || '[deleted]',
    score: isNaN(score) ? 0 : score,
    num_comments: numComments,
    created_utc: d.timestamp ? Number(d.timestamp) / 1000 : time ? Date.parse(time.getAttribute('datetime')) / 1000 : 0,
    url,
    domain: d.domain || domainOf(url),
    permalink: d.permalink || relPath((el.querySelector('a.comments') || {}).href || ''),
    is_self: isSelf,
    over_18: d.nsfw === 'true' || el.classList.contains('over18'),
    spoiler: d.spoiler === 'true' || el.classList.contains('spoiler'),
    stickied: el.classList.contains('stickied'),
    locked: el.classList.contains('locked'),
    saved: el.classList.contains('saved'),
    hidden: el.classList.contains('hidden'),
    likes,
    link_flair_text: flair ? (flair.getAttribute('title') || flair.textContent).trim() : null,
    thumbnail: thumbImg ? absUrl(thumbImg.getAttribute('src')) : isSelf ? 'self' : 'default',
    is_gallery: d.isGallery === 'true' || /\/gallery\//.test(url),
    distinguished: el.querySelector('.tagline a.author.moderator') ? 'moderator' : null,
  };

  const exp = expandoDoc(el);
  if (exp) {
    const md = exp.querySelector('.usertext-body .md');
    if (md) post.selftext_html = '<div class="md">' + md.innerHTML + '</div>';
    const ta = exp.querySelector('.usertext-edit textarea');
    if (ta) post.selftext = ta.textContent;
    else if (md) post.selftext = md.textContent;
  }

  const vm = /v\.redd\.it\/([a-z0-9]+)/i.exec(url);
  if (vm) {
    const player = exp && exp.querySelector('[data-hls-url]');
    const base = 'https://v.redd.it/' + vm[1] + '/';
    post.secure_media = {
      reddit_video: {
        hls_url: player ? absUrl(player.getAttribute('data-hls-url')) : base + 'HLSPlaylist.m3u8',
        fallback_url: base + 'DASH_720.mp4',
        fallbacks: ['DASH_720.mp4', 'DASH_480.mp4', 'DASH_1080.mp4', 'DASH_360.mp4', 'DASH_240.mp4'].map((f) => base + f),
      },
    };
    post.is_video = true;
  } else if (exp) {
    const imgs = collectImages(exp);
    if (post.is_gallery && imgs.length) {
      post._media = { kind: 'gallery', items: imgs.map((x) => ({ type: 'image', src: x.url, caption: x.caption })) };
    }
    if (imgs.length) post.preview = { images: [{ source: { url: imgs[0].url }, resolutions: [] }] };
  }
  return post;
}

function parseSearchResult(el) {
  const d = el.dataset;
  const titleA = el.querySelector('a.search-title');
  const commentsA = el.querySelector('a.search-comments');
  const linkA = el.querySelector('a.search-link');
  const time = el.querySelector('.search-time time, time');
  const thumbImg = el.querySelector('a.thumbnail img');
  const sub = el.querySelector('.search-subreddit-link');
  const author = el.querySelector('.search-author a.author, a.author');
  const permalink = relPath((commentsA && commentsA.getAttribute('href')) || (titleA && titleA.getAttribute('href')) || '');
  const url = absUrl((linkA && linkA.getAttribute('href')) || (titleA && titleA.getAttribute('href')) || '');
  const isSelf = !linkA;
  return {
    _html: true,
    id: (d.fullname || '').slice(3),
    name: d.fullname,
    title: titleA ? titleA.textContent.trim() : '',
    subreddit: sub ? sub.textContent.trim().replace(/^\/?r\//, '') : '',
    author: author ? author.textContent.trim() : '[deleted]',
    score: Number(((el.querySelector('.search-score') || {}).textContent || '').replace(/[^\d-]/g, '')) || 0,
    num_comments: Number(((commentsA || {}).textContent || '').replace(/[^\d]/g, '')) || 0,
    created_utc: time ? Date.parse(time.getAttribute('datetime')) / 1000 : 0,
    url: isSelf ? location.origin + permalink : url,
    domain: isSelf ? 'self' : domainOf(url),
    permalink,
    is_self: isSelf,
    over_18: !!el.querySelector('.nsfw-stamp'),
    thumbnail: thumbImg ? absUrl(thumbImg.getAttribute('src')) : 'default',
    likes: null,
  };
}

/* --- comments --- */

function scoreOf(tagline) {
  const el = tagline && (tagline.querySelector('.score.unvoted') || tagline.querySelector('.score'));
  if (!el) return 0;
  const t = el.getAttribute('title');
  if (t && /^-?\d+$/.test(t)) return Number(t);
  return Number((el.textContent.match(/-?\d[\d,]*/) || ['0'])[0].replace(/,/g, '')) || 0;
}

function parseCommentThing(el, ctx, depth, parentName) {
  const entry = el.querySelector(':scope > .entry') || el;
  const tag = entry.querySelector('.tagline');
  const authorA = tag && tag.querySelector('a.author');
  const midcol = el.querySelector(':scope > .midcol');
  const md = entry.querySelector('.usertext-body .md');
  const ta = entry.querySelector('.usertext-edit textarea');
  const time = tag && tag.querySelector('time:not(.edited-timestamp)');
  const flair = tag && tag.querySelector('.flair');
  const name = el.dataset.fullname;
  const d = {
    id: name.slice(3),
    name,
    author: el.classList.contains('deleted') ? '[deleted]' : el.dataset.author || (authorA ? authorA.textContent.trim() : '[deleted]'),
    body: ta ? ta.textContent : md ? md.textContent : '',
    body_html: md ? '<div class="md">' + md.innerHTML + '</div>' : '<div class="md"><p>[deleted]</p></div>',
    score: scoreOf(tag),
    score_hidden: !!(tag && tag.querySelector('.score-hidden')),
    created_utc: time ? Date.parse(time.getAttribute('datetime')) / 1000 : 0,
    edited: !!(tag && tag.querySelector('.edited-timestamp')),
    likes: midcol ? (midcol.classList.contains('likes') ? true : midcol.classList.contains('dislikes') ? false : null) : null,
    saved: el.classList.contains('saved'),
    stickied: el.classList.contains('stickied'),
    distinguished: authorA && authorA.classList.contains('moderator') ? 'moderator' : authorA && authorA.classList.contains('admin') ? 'admin' : null,
    author_flair_text: flair ? flair.textContent.trim() : null,
    permalink: el.dataset.permalink || '',
    subreddit: el.dataset.subreddit || '',
    depth,
    parent_id: parentName,
    replies: '',
  };
  const child = el.querySelector(':scope > .child');
  if (child && ctx) {
    const table = child.querySelector(':scope > .sitetable');
    const kids = table ? parseCommentTable(table, ctx, depth + 1, name) : [];
    const deep = child.querySelector(':scope > .deepthread a, :scope > .sitetable > .deepthread a');
    if (deep && !kids.some((k) => k.kind === 'more' && k.data.id === '_')) {
      kids.push({ kind: 'more', data: { count: 0, children: [], id: '_', parent_id: name, depth: depth + 1 } });
    }
    if (kids.length) d.replies = { kind: 'Listing', data: { children: kids } };
  }
  return d;
}

function parseCommentTable(table, ctx, depth, parentName) {
  const out = [];
  for (const el of table.children) {
    if (!el.classList.contains('thing')) {
      if (el.classList.contains('deepthread')) out.push({ kind: 'more', data: { count: 0, children: [], id: '_', parent_id: parentName, depth } });
      continue;
    }
    if (el.classList.contains('morechildren')) {
      const a = el.querySelector('a[onclick*="morechildren"]');
      const m = a && /morechildren\(\s*this\s*,\s*'[^']*'\s*,\s*'[^']*'\s*,\s*'([^']*)'/.exec(a.getAttribute('onclick'));
      const ids = m ? m[1].split(',').filter(Boolean) : [];
      const cm = a && /\((\d+)/.exec(a.textContent);
      if (ids.length) out.push({ kind: 'more', data: { count: cm ? Number(cm[1]) : ids.length, children: ids, id: ids[0], parent_id: parentName, depth } });
      else out.push({ kind: 'more', data: { count: 0, children: [], id: '_', parent_id: parentName, depth } });
      continue;
    }
    if (el.classList.contains('comment')) out.push({ kind: 't1', data: parseCommentThing(el, ctx, depth, parentName) });
  }
  return out;
}

function parseCommentsDoc(doc) {
  const linkEl = doc.querySelector('#siteTable > .thing.link, .thing.link');
  if (!linkEl) {
    const err = new ApiError('Could not read this thread.', 'parse');
    err.details = 'page: "' + textSnippet(doc.body ? doc.body.innerHTML : '') + '"';
    throw err;
  }
  const post = parseLinkThing(linkEl);
  const table = doc.querySelector('.commentarea > .sitetable');
  const children = table ? parseCommentTable(table, { post }, 0, post.name) : [];
  return [
    { kind: 'Listing', data: { children: [{ kind: 't3', data: post }] } },
    { kind: 'Listing', data: { children } },
  ];
}

/* --- listings, inbox, subscriptions --- */

function nextAfter(doc) {
  const a = doc.querySelector('.nav-buttons .next-button a, .nextprev a[rel~="next"]');
  if (!a) return null;
  try { return new URL(a.getAttribute('href'), location.origin).searchParams.get('after'); } catch (e) { return null; }
}

function parseListingDoc(doc) {
  const children = [];
  const things = doc.querySelectorAll('#siteTable > .thing, .search-result-listing .search-result-link');
  for (const el of things) {
    if (el.classList.contains('promoted') || el.dataset.promoted === 'true' || el.classList.contains('promotedlink')) continue;
    if (!el.dataset.fullname) continue;
    if (el.classList.contains('search-result')) children.push({ kind: 't3', data: parseSearchResult(el) });
    else if (el.classList.contains('link')) children.push({ kind: 't3', data: parseLinkThing(el) });
    else if (el.classList.contains('comment')) {
      const c = parseCommentThing(el, null, 0, null);
      const pt = el.querySelector('.parent a.title');
      c.link_title = pt ? pt.textContent.trim() : '';
      if (!c.permalink) {
        const bl = el.querySelector('a.bylink');
        c.permalink = bl ? relPath(bl.getAttribute('href')) : '';
      }
      children.push({ kind: 't1', data: c });
    }
  }
  return { kind: 'Listing', data: { after: nextAfter(doc), children } };
}

function parseInboxDoc(doc) {
  const children = [];
  for (const el of doc.querySelectorAll('#siteTable > .thing')) {
    const name = el.dataset.fullname;
    if (!name) continue;
    const md = el.querySelector('.md');
    const authorA = el.querySelector('.tagline a.author, .sender a.author');
    const time = el.querySelector('time');
    const subj = el.querySelector('.subject');
    const ctxA = el.querySelector('a.bylink[href*="context"], ul.flat-list a[href*="context="]');
    const isComment = name.startsWith('t1_') || el.classList.contains('was-comment');
    const titleA = subj && subj.querySelector('a');
    const d = {
      name,
      author: el.dataset.author || (authorA ? authorA.textContent.trim() : ''),
      subject: subj ? (subj.firstChild && subj.firstChild.nodeType === 3 ? subj.firstChild.textContent.trim() : subj.textContent.trim()) : '',
      body: md ? md.textContent : '',
      body_html: md ? '<div class="md">' + md.innerHTML + '</div>' : '',
      created_utc: time ? Date.parse(time.getAttribute('datetime')) / 1000 : 0,
      new: el.classList.contains('new') || el.classList.contains('unread'),
      subreddit: el.dataset.subreddit || '',
      link_title: titleA ? titleA.textContent.trim() : '',
      context: ctxA ? relPath(ctxA.getAttribute('href')) : el.dataset.permalink || '',
    };
    if (/comment reply/i.test(d.subject)) d.subject = 'comment reply';
    else if (/post reply/i.test(d.subject)) d.subject = 'post reply';
    else if (/mention/i.test(d.subject)) d.subject = 'username mention';
    children.push({ kind: isComment ? 't1' : 't4', data: d });
  }
  return { kind: 'Listing', data: { after: nextAfter(doc), children } };
}

function parseSubscriptionsDoc(doc) {
  const names = new Set();
  const skip = /^(popular|all|random|randnsfw|friends|mod|myrandom|users)$/i;
  doc.querySelectorAll('#sr-header-area .drop-choices a.choice, #sr-header-area .sr-list a').forEach((a) => {
    const m = /\/r\/([^/?#]+)/.exec(a.getAttribute('href') || '');
    if (m && !skip.test(m[1])) names.add(m[1]);
  });
  return {
    kind: 'Listing',
    data: { after: null, children: Array.from(names).map((n) => ({ kind: 't5', data: { display_name: n, subreddit_type: 'public' } })) },
  };
}

async function htmlGet(path, params) {
  params = Object.assign({}, params || {});
  delete params.raw_json;
  delete params.mark;
  delete params.include_over_18;
  if (params.limit && Number(params.limit) > 100) params.limit = 100;
  let p = path.replace(/\.json$/, '').replace(/\/+$/, '');
  const cm = /^\/comments\/([a-z0-9]+)$/i.exec(p);
  if (cm) {
    if (params.comment) {
      p = '/comments/' + cm[1] + '/_/' + params.comment;
      delete params.comment;
    }
    return parseCommentsDoc(await htmlDoc(p + '/', params));
  }
  if (p === '/subreddits/mine/subscriber') return parseSubscriptionsDoc(await htmlDoc('/subreddits/mine/'));
  const doc = await htmlDoc((p || '') + '/', params);
  if (/^\/message\b/.test(p)) return parseInboxDoc(doc);
  return parseListingDoc(doc);
}
