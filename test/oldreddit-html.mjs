// Minimal imitation of old.reddit.com's server-rendered HTML, built from the JSON fixtures.
import * as fx from './fixtures.mjs';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function chrome(content, title) {
  return `<!DOCTYPE html><html><head><title>${esc(title)}</title>
<script type="text/javascript" id="config">r.setup({"ajax_domain": "old.reddit.com", "modhash": "mh123", "logged": "testuser", "server_time": 1})</script>
<style>.theme-light,:root{--rem360:22.5rem}</style></head><body>
<div id="sr-header-area"><div class="dropdown srdrop"><span class="selected">my subreddits</span></div>
<div class="drop-choices srdrop">${['AskReddit', 'pics', 'technology', 'firefox'].map((n) => `<a href="https://old.reddit.com/r/${n}/" class="choice">${n}</a>`).join('')}</div>
<div class="sr-list"><ul class="flat-list sr-bar hover"><li><a href="https://old.reddit.com/r/popular/" class="choice">popular</a></li></ul></div></div>
<div id="header-bottom-right"><span class="user"><a href="https://old.reddit.com/user/testuser/">testuser</a>&nbsp;(<span class="userkarma" title="link karma">1,200</span>)</span>
<a id="mail" class="havemail" href="/message/unread/">messages</a><a class="message-count" href="/message/unread/">3</a></div>
<div class="content" role="main">${content}</div></body></html>`;
}

function linkThing(p, { expanded } = {}) {
  const cls = ['thing', 'link', p.is_self ? 'self' : '', p.stickied ? 'stickied' : '', p.over_18 ? 'over18' : ''].join(' ');
  let expando = '';
  if (p.is_self && p.selftext_html) {
    const inner = `<form class="usertext"><div class="usertext-body may-blank-within md-container">${p.selftext_html}</div></form>`;
    expando = expanded ? `<div class="expando">${inner}</div>` : `<div class="expando expando-uninitialized" data-cachedhtml="${esc(inner)}"></div>`;
  } else if (p.is_gallery) {
    const inner = `<div class="media-gallery">${Object.keys(p.media_metadata).map((id) => `<div class="gallery-preview"><div class="gallery-preview-caption">${esc(id === 'g1' ? 'Sunrise at the hut' : '')}</div><a href="https://preview.redd.it/${id}.jpg?width=1600&amp;format=pjpg&amp;s=x"><img class="preview" src="https://preview.redd.it/${id}.jpg?width=640&amp;s=y"></a></div>`).join('')}</div>`;
    expando = `<div class="expando expando-uninitialized" data-cachedhtml="${esc(inner)}"></div>`;
  } else if (p.is_video) {
    const vid = /v\.redd\.it\/([a-z0-9]+)/.exec(p.url)[1];
    const inner = `<div class="reddit-video-player-root" data-hls-url="https://v.redd.it/${vid}/HLSPlaylist.m3u8?a=1" data-mpd-url="https://v.redd.it/${vid}/DASHPlaylist.mpd"></div>`;
    expando = `<div class="expando expando-uninitialized" data-cachedhtml="${esc(inner)}"></div>`;
  }
  const thumb = p.preview ? `<a class="thumbnail may-blank" href="${esc(p.url)}"><img src="//b.thumbs.redditmedia.com/${p.id}.jpg" width="70" height="70"></a>` : `<a class="thumbnail self may-blank" href="${p.permalink}"></a>`;
  return `<div class="${cls}" id="thing_${p.name}" data-fullname="${p.name}" data-type="link" data-author="${esc(p.author)}" data-subreddit="${esc(p.subreddit)}" data-url="${esc(p.is_self ? p.permalink : p.url)}" data-domain="${esc(p.domain)}" data-permalink="${p.permalink}" data-timestamp="${p.created_utc * 1000}" data-score="${p.score}" data-comments-count="${p.num_comments}" data-nsfw="${p.over_18}" data-spoiler="${p.spoiler}" data-promoted="false"${p.is_gallery ? ' data-is-gallery="true"' : ''}>
<div class="midcol unvoted"><div class="arrow up"></div><div class="score unvoted" title="${p.score}">${p.score}</div><div class="arrow down"></div></div>
${thumb}<div class="entry unvoted"><div class="top-matter"><p class="title">${p.link_flair_text ? `<span class="linkflairlabel" title="${esc(p.link_flair_text)}">${esc(p.link_flair_text)}</span>` : ''}<a class="title may-blank" href="${esc(p.url || p.permalink)}">${esc(p.title)}</a></p>
<p class="tagline">submitted <time title="" datetime="${new Date(p.created_utc * 1000).toISOString()}" class="live-timestamp">1 hour ago</time> by <a href="https://old.reddit.com/user/${p.author}" class="author">${p.author}</a></p>
<ul class="flat-list buttons"><li class="first"><a href="https://old.reddit.com${p.permalink}" class="bylink comments may-blank">${p.num_comments} comments</a></li></ul></div>${expando}</div></div>`;
}

export function listingPage(page, extra = '') {
  const l = fx.posts(page).data;
  const things = l.children.map((c) => linkThing(c.data)).join('<div class="clearleft"></div>');
  const promo = '<div class="thing link promoted" data-fullname="t3_ad" data-promoted="true"><a class="title">AD</a></div>';
  const next = l.after ? `<div class="nav-buttons"><span class="nextprev">view more: <span class="next-button"><a href="https://old.reddit.com/?count=25&amp;after=${l.after}" rel="nofollow next">next ›</a></span></span></div>` : '';
  return chrome(`<div id="siteTable" class="sitetable linklisting">${promo}${things}${next}</div>${extra}`, 'reddit');
}

function commentThing(c, op) {
  const d = c.data;
  if (c.kind === 'more') {
    if (!d.children.length) return `<div class="deepthread"><a href="https://old.reddit.com/r/pics/comments/p0/post_0/${d.parent_id.slice(3)}/">continue this thread</a></div>`;
    return `<div class="thing morechildren" data-type="morechildren"><div class="entry unvoted"><span class="morecomments"><a style="font-size: smaller; font-weight: bold" class="button" id="more_${d.id}" href="javascript:void(0)" onclick="return morechildren(this, 't3_p0', 'confidence', '${d.children.join(',')}', 'False')">load more comments<span class="gray">&nbsp;(${d.count} replies)</span></a></span></div></div>`;
  }
  const kids = d.replies ? d.replies.data.children.map((k) => commentThing(k, op)).join('') : '';
  const authorCls = 'author' + (d.author === op ? ' submitter' : '') + (d.distinguished === 'moderator' ? ' moderator' : '');
  const edit = d.author === 'testuser' ? `<div class="usertext-edit md-container" style="display: none"><div class="md"><textarea rows="1" cols="1" name="text">${esc(d.body.replace(/<[^>]+>/g, ''))}</textarea></div></div>` : '';
  return `<div class="thing comment${d.stickied ? ' stickied' : ''}" id="thing_${d.name}" data-fullname="${d.name}" data-type="comment" data-author="${d.author}" data-subreddit="pics" data-permalink="${d.permalink}">
<div class="midcol unvoted"></div><div class="entry unvoted"><p class="tagline"><a href="#" class="expand">[–]</a><a href="https://old.reddit.com/user/${d.author}" class="${authorCls}">${d.author}</a><span class="userattrs"></span> <span class="score dislikes" title="${d.score - 1}">${d.score - 1} points</span><span class="score unvoted" title="${d.score}">${d.score} points</span><span class="score likes" title="${d.score + 1}">${d.score + 1} points</span> <time title="" datetime="${new Date(d.created_utc * 1000).toISOString()}" class="live-timestamp">1 hour ago</time></p>
<form class="usertext"><div class="usertext-body may-blank-within md-container">${d.body_html}</div>${edit}</form></div>
<div class="child">${kids ? `<div class="sitetable listing">${kids}</div>` : ''}</div></div>`;
}

export function commentsPage(id) {
  const [postL, comL] = fx.comments(id);
  const post = postL.data.children[0].data;
  const comments = comL.data.children.map((c) => commentThing(c, post.author)).join('');
  return chrome(`<div id="siteTable" class="sitetable linklisting">${linkThing(post, { expanded: true })}</div>
<div class="commentarea"><div class="sitetable nestedlisting">${comments}</div></div>`, post.title);
}

export function inboxPage() {
  const now = new Date().toISOString();
  return chrome(`<div id="siteTable" class="sitetable">
<div class="thing message was-comment new" data-fullname="t1_r1" data-author="friend" data-subreddit="pics" data-type="message">
<p class="subject">comment reply: <a href="https://old.reddit.com/r/pics/comments/p0/post_0/" class="title">My grandfather built this cabin</a></p>
<div class="entry"><p class="tagline">from <a href="#" class="author">friend</a> via <a href="/r/pics/">/r/pics</a> sent <time datetime="${now}">10 minutes ago</time></p>
<form class="usertext"><div class="usertext-body md-container"><div class="md"><p>Nice work on this!</p></div></div></form>
<ul class="flat-list buttons"><li><a href="https://old.reddit.com/r/pics/comments/p0/post_0/c1/?context=3" class="bylink">context</a></li></ul></div></div>
<div class="thing message" data-fullname="t4_m1" data-author="pal" data-type="message">
<p class="subject">Hello there</p><div class="entry"><p class="tagline">from <a href="#" class="author">pal</a> sent <time datetime="${now}">2 hours ago</time></p>
<form class="usertext"><div class="usertext-body md-container"><div class="md"><p>Hey, saw your post.</p></div></div></form></div></div>
</div>`, 'messages');
}

export function blockedPage() {
  return `<!DOCTYPE html><html><head><style>.theme-light,:root{--rem360:22.5rem;--rem320:20rem}</style></head><body><h1>Whoa there, pardner!</h1><p>You've been blocked by network security.</p></body></html>`;
}
