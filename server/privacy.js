// The privacy policy and terms page, served at /privacy. It is generated from this server's settings, so it
// describes what this copy actually does: accounts or not, real YouTube data or the demo, whether the YouTube
// Analytics connection and outside generators are configured. YouTube's developer policies (III.A.1, III.A.2)
// set what it must say; with accounts on, people agree to it before using the app (POLICY_VERSION).

export const POLICY_VERSION = '2026-12-24';
const UPDATED = '24 December 2026';

export const LINKS = {
  googlePrivacy: 'https://policies.google.com/privacy',
  googlePermissions: 'https://security.google.com/settings/security/permissions',
  youtubeTerms: 'https://www.youtube.com/t/terms',
  userDataPolicy: 'https://developers.google.com/terms/api-services-user-data-policy',
  openaiPrivacy: 'https://openai.com/policies/privacy-policy',
  wikimediaPrivacy: 'https://foundation.wikimedia.org/wiki/Policy:Privacy_policy',
  pollinations: 'https://pollinations.ai'
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const a = (href, text) => `<a href="${esc(href)}" rel="noopener noreferrer">${esc(text)}</a>`;

/** An email address becomes a mailto link, a web address a link, anything else plain text. */
function contactHtml(contact) {
  if (/^https?:\/\//i.test(contact)) return a(contact, contact);
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) return a(`mailto:${contact}`, contact);
  return esc(contact);
}

/** What this copy does, read from its configuration. */
export function policyFacts(config) {
  return {
    accounts: Boolean(config.auth),
    liveYouTube: config.youtubeProvider === 'youtube',
    analytics: Boolean(config.google?.clientId),
    openai: config.textProvider === 'openai',
    pollinations: config.imageProvider === 'pollinations',
    openaiImages: config.imageProvider === 'openai',
    operator: config.privacy?.operator || '',
    contact: config.privacy?.contact || ''
  };
}

const section = (id, title, body) => `<section id="${id}"><h2>${title}</h2>${body}</section>`;
const list = (items) => `<ul>${items.filter(Boolean).map((i) => `<li>${i}</li>`).join('')}</ul>`;

export function privacyPage(config) {
  const f = policyFacts(config);
  const runBy = f.operator ? esc(f.operator) : 'whoever installed it';
  const contact = f.contact
    ? `Write to ${contactHtml(f.contact)}.`
    : 'Ask the person or organisation that gave you access to this copy of CreateNova.';

  const usesYouTube = f.liveYouTube || f.analytics;
  const summary = list([
    usesYouTube
      ? 'CreateNova uses YouTube API Services. By using its YouTube features you agree to the ' + a(LINKS.youtubeTerms, 'YouTube Terms of Service') + ', and '
        + a(LINKS.googlePrivacy, 'Google\'s Privacy Policy') + ' applies to what Google receives.'
      : 'This copy runs on demo data and does not call YouTube.',
    'Your work is kept on this server and sent elsewhere only as described under "Who else receives information". It is not sold or used for advertising.',
    usesYouTube ? 'Data read from YouTube is kept for 30 days at most unless it is read again.' : null,
    f.analytics ? 'Connecting your YouTube account is optional and read-only. Disconnecting deletes everything that came from it.' : null,
    f.accounts ? 'You can delete your account, and everything in it, at any time.' : null,
    'There are no ads, analytics scripts or tracking cookies.'
  ]);

  const stored = list([
    f.accounts ? '<strong>Your account</strong>: email address, the name you give (optional), your password as a scrypt hash (never the password itself), '
      + 'your sign-in sessions (stored as hashes, for 14 days from your last visit), whether you joined the pilot report, and when you agreed to this policy.' : null,
    '<strong>Your work</strong>: transcripts, briefs, the title and thumbnail options generated for them and every saved version, images you upload, '
      + 'brand settings, exports, upload kits, planned dates, ideas, research notes, lessons, A/B test results, and the performance numbers you import '
      + 'from a YouTube Studio CSV or type in.',
    '<strong>Feedback on the checker</strong>: when you mark a flag fair or wrong, a fingerprint of the flagged words (a SHA-256 hash made in your browser), '
      + 'never the words themselves.',
    '<strong>Server logs</strong>: for each request, the method, route, status and duration. Not your IP address, and not the content of your work.',
    f.accounts ? '<strong>Abuse limits</strong>: to slow down password guessing and runaway generation, the server counts requests per IP address in memory '
      + 'for up to an hour. These counts are never written to disk.' : null
  ]);

  const youtube = f.liveYouTube
    ? `<p>CreateNova uses YouTube API Services. With the YouTube Data API it reads <strong>public</strong> information when you ask for it: a video's title, channel, `
      + `publish date, length, view and like counts and thumbnail; a channel's name and latest uploads; the top public comments under a video (their text and like `
      + `count only, never who wrote them); and the results of a search phrase.</p>`
      + list([
        'Reference videos on your research board are read again every 25 days. If that isn\'t possible, their YouTube details are removed at 30 days, '
          + 'keeping your own notes and the link. A video YouTube no longer has loses its details at once.',
        'Watched channels\' names are updated whenever you open the radar, and removed at 30 days if they couldn\'t be.',
        'Ideas keep the details of the video or question they came from for 29 days, then only your text, the video\'s id and your search phrase.',
        'Generated versions and exports record which reference videos shaped them by id and link, never by copying YouTube\'s titles.',
        'View counts read in a video\'s first three days are deleted after 30 days. Cached YouTube responses are deleted after 30 days.',
        'Numbers CreateNova calculates from YouTube data (views a day, "your usual", verdicts) are labelled as CreateNova\'s, not YouTube\'s.'
      ])
    : '<p>This copy of CreateNova runs on demo data and does not call YouTube. The channels, videos, views and comments it shows are fictional. '
      + 'If its operator adds a YouTube API key, this page will describe what is read from YouTube.</p>';

  const account = f.analytics
    ? section('your-youtube-account', 'If you connect your YouTube account',
      `<p>Connecting is optional and happens on Google's own consent screen. CreateNova asks for read-only access (the <code>yt-analytics.readonly</code> and `
      + `<code>youtube.readonly</code> scopes) and never sees your Google password.</p>`
      + list([
        '<strong>What it reads</strong>: your channel\'s id and name, your recent uploads (id, title, publish time), and for your videos the daily views, '
          + 'watch time, average view duration and average percentage viewed.',
        '<strong>What it keeps</strong>: those numbers, for as long as you stay connected, to show how your videos are doing and what is usual for your channel. '
          + 'The sign-in token Google issues is stored encrypted (AES-256-GCM) and used only for the daily sync, which also confirms the access is still granted.',
        '<strong>What it never does</strong>: post, edit or delete anything on YouTube, share this data with anyone, or use it for anything other than showing it back to you.',
        `<strong>Disconnecting</strong> (on Insights) revokes the access at Google and deletes everything that came from the connection immediately. `
          + `You can also remove access in your ${a(LINKS.googlePermissions, 'Google Account\'s security settings')}: CreateNova notices at its next daily sync `
          + `and deletes the same data then.`
      ])
      + `<p>CreateNova's use and transfer to any other app of information received from Google APIs will adhere to the `
      + `${a(LINKS.userDataPolicy, 'Google API Services User Data Policy')}, including the Limited Use requirements.</p>`)
    : '';

  const sharing = list([
    f.liveYouTube || f.analytics ? `<strong>Google (YouTube)</strong> receives the requests CreateNova makes for you: the video and channel links, search phrases`
      + `${f.analytics ? ' and, if you connect, your account\'s access token' : ''}. ${a(LINKS.googlePrivacy, 'Google\'s Privacy Policy')} applies.` : null,
    f.openai ? `<strong>OpenAI</strong> generates the title and thumbnail options on this copy. To do that it receives the transcript excerpts, the brief, and the `
      + `titles and notes of linked reference videos and lessons. ${a(LINKS.openaiPrivacy, 'OpenAI\'s privacy policy')} applies.` : null,
    f.pollinations ? `<strong>Pollinations</strong> (${a(LINKS.pollinations, 'pollinations.ai')}) draws thumbnail backgrounds on this copy and receives the image description `
      + 'written for each option, or the one you type. Never a photo, a transcript or your email.' : null,
    f.openaiImages ? `<strong>OpenAI</strong> draws thumbnail backgrounds on this copy and receives the image description written for each option, or the one you `
      + `type. Never a photo, a transcript or your email. ${a(LINKS.openaiPrivacy, 'OpenAI\'s privacy policy')} applies.` : null,
    'Thumbnails of YouTube videos are loaded by your browser straight from YouTube\'s image servers, so Google sees those image requests '
      + '(without being told which CreateNova page asked).',
    `The <strong>keyword ideas</strong> tool (Quick tools) sends the phrase you type from your browser to Google's search suggestions service and, if that `
      + `doesn't answer, to Wikipedia's search (${a(LINKS.wikimediaPrivacy, 'Wikimedia\'s privacy policy')} applies there). Nothing is sent until you use it.`,
    'No other third party serves content in CreateNova, and none serves ads.',
    `The operator of this copy (${runBy}) and their hosting provider can access the server, as with any hosted service.`,
    f.accounts ? 'The pilot report, if you opt in on your Account page, gives the operator counts only (how many flags were fixed, which rules fired), '
      + 'never your titles, transcripts, images or email.' : null,
    'Nothing else is shared or sold, unless the law requires it.'
  ]);

  const device = list([
    f.accounts ? '<code>cn_session</code>: a cookie that keeps you signed in for 14 days from your last visit (HttpOnly, SameSite=Lax). It is removed when you sign out.' : null,
    '<code>cn-theme</code> and <code>cn-research-open</code> in your browser\'s local storage: your light or dark theme, and whether the Research board group '
      + 'in the sidebar is expanded.',
    'Nothing else is stored on your device. The only outside script CreateNova runs is Google\'s search suggestions, loaded when you use the keyword ideas tool.'
  ]);

  const deletion = list([
    'Anything you made (a project, reference, idea, lesson or upload) can be deleted from where it appears, and is deleted from the database straight away.',
    f.accounts ? '<strong>Delete your account</strong> on the Account page: everything it owns is deleted immediately, uploaded images and exports included, '
      + (f.analytics ? 'and a connected YouTube account is disconnected first.' : 'and you are signed out.')
      : 'Without accounts, everything lives in this copy\'s data folder; deleting that folder deletes it all.',
    f.analytics ? `<strong>Remove YouTube access</strong> on Insights, or in your ${a(LINKS.googlePermissions, 'Google Account\'s security settings')}.` : null,
    'Backups the operator makes of the server contain copies of the data at the time they were made. They are deleted after 30 days, so anything deleted here is gone from them within 30 days too.',
    'Deleting data from CreateNova does not change anything on YouTube. To change or delete what YouTube holds, use YouTube itself.'
  ]);

  const body = [
    `<p class="lede">This page explains what this copy of CreateNova stores, what it reads from YouTube, who else receives anything, and how to delete it. `
      + `CreateNova is open-source software; this copy is run by ${runBy}.</p>`,
    section('summary', 'In short', summary),
    section('what-is-stored', 'What CreateNova stores', stored),
    section('youtube', 'YouTube API Services', youtube),
    account,
    section('use', 'How it is used', '<p>Only to provide the features you use: generating and checking options, research, planning, and comparing results. '
      + 'Your information is not used for advertising, sold, used to build profiles, or used to train AI models by CreateNova.</p>'),
    section('sharing', 'Who else receives information', sharing),
    section('device', 'Cookies and your device', device),
    section('deleting', 'Deleting your data', deletion),
    section('security', 'Security', `<p>${f.accounts ? 'Passwords are hashed with scrypt and sessions are stored only as hashes. ' : ''}`
      + `${f.analytics ? 'Google sign-in tokens are encrypted with a key kept outside the database. ' : ''}`
      + 'Every request checks that the data belongs to whoever asks. Whether the connection is encrypted (HTTPS) depends on how the operator deployed this copy.</p>'),
    section('terms', 'Terms for YouTube features', `<p>CreateNova's research, radar, search and channel features use YouTube API Services. `
      + `By using them you agree to be bound by the ${a(LINKS.youtubeTerms, 'YouTube Terms of Service')}.</p>`),
    section('children', 'Children', '<p>CreateNova is meant for creators who are old enough to have their own YouTube channel under YouTube\'s rules, and not for children.</p>'),
    section('changes', 'Changes', `<p>Last updated ${UPDATED}. ${f.accounts ? 'If this policy changes, you will be asked to agree to the new version before continuing.' : 'Changes are listed by date here.'}</p>`),
    section('contact', 'Questions or complaints', `<p>About this policy or how your data is handled: ${contact}</p>`)
  ].join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy and terms · CreateNova</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/privacy.css">
</head>
<body>
<main class="policy">
<p class="back"><a href="/">← Back to CreateNova</a></p>
<h1>Privacy policy and terms</h1>
<p class="updated">Last updated ${UPDATED}</p>
${body}
</main>
</body>
</html>`;
}
