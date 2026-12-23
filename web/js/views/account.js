// Sign-in, sign-up and the account page. Only shown when the server runs with AUTH=on; in the default
// single-person local mode there are no accounts and none of this appears.
import { api } from '../api.js';
import { h, mount, toast, choose } from '../dom.js';

const MIN_PASSWORD = 10;

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

/** Full-page sign-in. Resolves nothing; calls onSignedIn(user) once a session exists. */
export function renderSignIn(ctx, { signup = 'closed', onSignedIn }) {
  let mode = 'in';
  const email = h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'email', required: true, maxlength: 254 });
  const password = h('input', { class: 'input', type: 'password', name: 'password', required: true, maxlength: 200 });
  const name = h('input', { class: 'input', name: 'name', autocomplete: 'name', maxlength: 80 });
  const invite = h('input', { class: 'input', name: 'invite', autocomplete: 'off', maxlength: 200 });
  const error = h('div', { role: 'alert' });
  const submit = h('button', { class: 'btn primary', type: 'submit' });
  const heading = h('h1', { id: 'signin-title' });
  const extra = h('div', { class: 'stack' });
  const switcher = h('p', { class: 'small muted' });

  const show = () => {
    const up = mode === 'up';
    heading.textContent = up ? 'Create your account' : 'Sign in to CreateNova';
    submit.textContent = up ? 'Create account' : 'Sign in';
    password.autocomplete = up ? 'new-password' : 'current-password';
    password.minLength = up ? MIN_PASSWORD : 0;
    mount(extra, up ? [
      field('Name (optional)', name),
      signup === 'invite' ? field('Invite code', invite, 'Ask whoever runs this server.') : null
    ] : null);
    mount(switcher, signup === 'closed' ? 'New accounts are closed on this server.'
      : [up ? 'Already have an account? ' : 'New here? ',
        h('button', { class: 'linklike', type: 'button', onclick: () => { mode = up ? 'in' : 'up'; mount(error); show(); email.focus(); } },
          up ? 'Sign in' : 'Create an account')]);
    passwordHint.textContent = up ? `At least ${MIN_PASSWORD} characters. A few unrelated words is easy to remember.` : '';
  };
  const passwordHint = h('small');

  const form = h('form', { class: 'card card-pad stack signin-card', 'aria-labelledby': 'signin-title', novalidate: true },
    heading,
    error,
    field('Email', email),
    h('label', { class: 'field' }, h('span', null, 'Password'), password, passwordHint),
    extra,
    submit,
    switcher);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    mount(error);
    if (!email.value.trim() || !password.value) {
      mount(error, h('div', { class: 'notice err' }, 'Enter your email and password.'));
      return;
    }
    submit.disabled = true;
    try {
      const body = { email: email.value, password: password.value };
      const res = mode === 'up'
        ? await api.signUp({ ...body, name: name.value.trim() || undefined, invite: invite.value.trim() || undefined })
        : await api.signIn(body);
      password.value = '';
      if (res.claimed) toast(`Your account now holds the ${res.claimed} item${res.claimed === 1 ? '' : 's'} made before accounts were on.`, { ms: 6000 });
      await onSignedIn(res.user);
    } catch (err) {
      mount(error, h('div', { class: 'notice err' }, err.message));
      const target = err.code === 'invite_required' ? invite : err.status === 401 || /password/i.test(err.message) ? password : email;
      (target.isConnected ? target : email).focus();
    } finally {
      submit.disabled = false;
    }
  });

  show();
  mount(ctx.main, h('div', { class: 'main-inner signin' },
    h('div', { class: 'signin-brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'N'), 'CreateNova'),
    form,
    h('p', { class: 'faint small signin-note' }, 'Your projects, references and lessons are visible only to you.')));
  email.focus();
}

/** #/account: who you are, change password, sign out, delete the account. */
export async function render(ctx) {
  const user = ctx.user;
  const current = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', maxlength: 200 });
  const next = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: MIN_PASSWORD, maxlength: 200 });
  const pwStatus = h('div', { role: 'status', 'aria-live': 'polite' });
  const pwButton = h('button', { class: 'btn primary', type: 'submit' }, 'Change password');
  const pwForm = h('form', { class: 'card card-pad stack', 'aria-labelledby': 'pw-title', novalidate: true },
    h('h2', { id: 'pw-title' }, 'Password'),
    // A hidden username helps password managers file the new password under the right login.
    h('input', { type: 'email', autocomplete: 'username', value: user.email, hidden: true, readonly: true }),
    field('Current password', current),
    field('New password', next, `At least ${MIN_PASSWORD} characters. Changing it signs out your other devices.`),
    pwButton, pwStatus);
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    pwButton.disabled = true;
    mount(pwStatus);
    try {
      const res = await api.changePassword(current.value, next.value);
      current.value = next.value = '';
      mount(pwStatus, h('div', { class: 'notice ok' }, res.signedOutElsewhere
        ? `Password changed. ${res.signedOutElsewhere} other session${res.signedOutElsewhere === 1 ? ' was' : 's were'} signed out.`
        : 'Password changed.'));
    } catch (err) {
      mount(pwStatus, h('div', { class: 'notice err' }, err.message));
    } finally {
      pwButton.disabled = false;
    }
  });

  const signOut = async () => {
    try { await api.signOut(); } catch { /* the session is gone either way */ }
    ctx.signedOut();
  };

  const deleteAccount = async () => {
    const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
    const choice = await choose({
      title: 'Delete your account?',
      body: [
        h('p', null, 'This permanently deletes every project, generated option, export, uploaded image, reference, test result and lesson in this account. It cannot be undone.'),
        h('p', { class: 'muted small' }, 'Exports you already downloaded are yours to keep.'),
        field('Type your password to confirm', pw)
      ],
      actions: [{ key: 'cancel', label: 'Keep my account' }, { key: 'delete', label: 'Delete everything', primary: true }]
    });
    if (choice !== 'delete') return;
    try {
      await api.deleteAccount(pw.value);
      toast('Your account and everything in it were deleted.');
      ctx.signedOut();
    } catch (err) {
      toast(err.message, { error: true });
    }
  };

  const pilotBox = h('input', { type: 'checkbox', id: 'pilot-opt-in', checked: Boolean(user.pilotOptIn) });
  const pilotStatus = h('span', { class: 'small muted', role: 'status', 'aria-live': 'polite' });
  pilotBox.addEventListener('change', async () => {
    pilotBox.disabled = true;
    try {
      ctx.user = (await api.setPilotOptIn(pilotBox.checked)).user;
      pilotStatus.textContent = pilotBox.checked ? 'Thank you. You can untick this at any time.' : 'You are out of the pilot report.';
    } catch (err) {
      pilotBox.checked = !pilotBox.checked;
      pilotStatus.textContent = err.message;
    } finally {
      pilotBox.disabled = false;
    }
  });
  const pilot = h('section', { class: 'card card-pad stack', 'aria-labelledby': 'pilot-title' },
    h('h2', { id: 'pilot-title' }, 'Help improve the checker'),
    h('p', { class: 'muted small' },
      'Include this account in the pilot report that whoever runs this server can generate. It counts how far projects get and, for each kind of promise flag, how often you fixed it or exported it anyway. ',
      h('strong', null, 'It never includes your titles, transcripts, images or email.'), ' Demo projects are left out.'),
    h('label', { class: 'check-line', for: 'pilot-opt-in' }, pilotBox, ' Include my usage counts in the pilot report'),
    pilotStatus);

  mount(ctx.main, h('div', { class: 'main-inner stack account' },
    h('div', null, h('h1', null, 'Account'),
      h('p', { class: 'muted' }, user.name ? `${user.name} · ${user.email}` : user.email,
        ` · since ${new Date(user.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`)),
    h('div', { class: 'grid-2' },
      pwForm,
      h('section', { class: 'card card-pad stack', 'aria-labelledby': 'session-title' },
        h('h2', { id: 'session-title' }, 'This device'),
        h('p', { class: 'muted small' }, 'Signing out ends this session on the server, not just in this browser.'),
        h('div', null, h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out')),
        h('h2', { style: { marginTop: '20px' } }, 'Delete account'),
        h('p', { class: 'muted small' }, 'Removes your data and files from this server.'),
        h('div', null, h('button', { class: 'btn danger', type: 'button', onclick: deleteAccount }, 'Delete account…')))),
    pilot));
}
