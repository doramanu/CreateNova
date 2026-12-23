import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privacyPage, POLICY_VERSION, LINKS } from '../server/privacy.js';
import { loadConfig } from '../server/config.js';
import { startTestServer } from './helpers.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the policy says what YouTube\'s developer policies require, for a fully configured copy', () => {
  const html = privacyPage(loadConfig({ AUTH: 'on', YOUTUBE_API_KEY: 'k', YOUTUBE_PROVIDER: 'youtube', OPENAI_API_KEY: 'sk', IMAGE_PROVIDER: 'pollinations',
    GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_TOKEN_KEY: KEY, OPERATOR_NAME: 'Studio <North>', PRIVACY_CONTACT: 'privacy@example.test' }));
  const t = text(html);
  assert.match(t, /uses YouTube API Services/, 'III.A.2.b');
  assert.ok(html.includes(`href="${LINKS.googlePrivacy}"`), 'III.A.2.c: links Google\'s Privacy Policy');
  assert.ok(html.includes(`href="${LINKS.googlePermissions}"`), 'III.A.2.h: revoking through Google\'s security settings');
  assert.ok(html.includes(`href="${LINKS.youtubeTerms}"`) && /agree to be bound by the YouTube Terms of Service/.test(t), 'III.A.1');
  assert.match(t, /Limited Use requirements/);
  assert.ok(html.includes('href="mailto:privacy@example.test"'), 'III.A.2.i: a contact');
  assert.match(t, /Studio &lt;North&gt;/, 'the operator\'s name is escaped');
  for (const disclosed of [/OpenAI/, /Pollinations/, /cn_session/, /cn-theme/, /keyword ideas/, /Wikipedia/, /30 days/, /Delete your account/,
    /does not change anything on YouTube/, /yt-analytics\.readonly/]) assert.match(t, disclosed);
});

test('the policy describes only what this copy does', () => {
  const t = text(privacyPage(loadConfig({})));
  assert.match(t, /runs on demo data and does not call YouTube/);
  assert.doesNotMatch(t, /CreateNova uses YouTube API Services/, 'a demo copy doesn\'t claim to call YouTube');
  assert.doesNotMatch(t, /CreateNova uses YouTube API Services/, 'a demo copy doesn\'t claim to call YouTube');
  for (const absent of [/OpenAI/, /Pollinations/, /cn_session/, /If you connect your YouTube account/, /Delete your account/]) assert.doesNotMatch(t, absent);
  assert.match(t, /Ask the person or organisation that gave you access/, 'no contact configured');
  assert.match(t, /this copy is run by whoever installed it/);
});

test('/privacy is public, and with accounts on nobody uses the app before agreeing to it', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const page = await fetch(`${srv.base}/privacy`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /Privacy policy and terms/);

    const a = srv.client();
    const refused = await a.call('POST', '/api/auth/signup', { email: 'a@example.test', password: 'correct horse battery' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error.message, /Agree to the privacy policy/);
    const created = await a.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.test', password: 'correct horse battery' });
    assert.equal(created.status, 201);
    assert.equal(created.body.user.policyAccepted, true);
    assert.equal((await a.call('GET', '/api/projects')).status, 200);

    // An account from before the policy (or before a new version of it) has to agree first; it can still sign out.
    srv.db.prepare('UPDATE users SET policy_version = NULL').run();
    const blocked = await a.call('GET', '/api/projects');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'policy_required');
    assert.equal((await a.call('GET', '/api/auth/me')).body.user.policyAccepted, false);
    assert.equal((await a.call('POST', '/api/auth/agree', { version: '2000-01-01' })).status, 400, 'agreeing to a version you never saw');
    const agreed = await a.call('POST', '/api/auth/agree', { version: POLICY_VERSION });
    assert.equal(agreed.status, 200);
    assert.equal(agreed.body.user.policyAccepted, true);
    assert.ok(srv.db.prepare('SELECT policy_accepted_at FROM users WHERE email = ?').get('a@example.test').policy_accepted_at);
    assert.equal((await a.call('GET', '/api/projects')).status, 200);
  } finally { await srv.close(); }
});

test('without accounts the local app needs no agreement step', async () => {
  const srv = await startTestServer();
  try {
    assert.equal((await srv.call('GET', '/api/projects')).status, 200);
    assert.equal((await fetch(`${srv.base}/privacy`)).status, 200);
  } finally { await srv.close(); }
});
