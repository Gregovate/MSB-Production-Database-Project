// GAL 2027-01-02 | Cloudflare identifies the operator. Never grant access from
// the device name, a saved badge, a captain filter or a client-provided email.
(() => {
  'use strict';
  const source = document.currentScript;
  const root = new URL(source.dataset.root || './', location.href);
  const landing = document.getElementById('operator-confirm');
  const access = new URL('api/setup/access', root);
  const original = window.fetch.bind(window);
  const key = 'msb.setup.operator.switch';
  const clean = value => String(value || '').trim().toLowerCase();
  let operator = '', locked = false, pending = 0;
  const bar = document.createElement('div');
  bar.className = 'no-print';
  bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;background:#12344c;color:white;padding:6px 14px;font:600 16px system-ui;overflow-wrap:anywhere';
  const label = document.createElement('span');
  label.textContent = 'Checking MSB sign-in…';
  bar.append(label);
  function button(name, click) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    b.style.cssText = 'background:white;color:#12344c;border:0;border-radius:6px;padding:10px 14px;font:700 16px system-ui;min-height:44px';
    b.onclick = click;
    bar.append(b);
    return b;
  }
  function lock(reason) {
    locked = true;
    bar.querySelector('[data-continue]')?.remove();
    label.textContent = reason;
    bar.style.background = '#94251b';
    reload.hidden = false;
  }
  const reload = button('Reload', () => location.reload());
  reload.hidden = true;
  button('Switch operator', () => {
    if (!navigator.onLine) return alert('Reconnect before switching operators.');
    if (pending) return alert('Wait for saving to finish before switching.');
    if (!confirm('Switch operator? Save unfinished work in all tabs first. Queued scans stay on this tablet. Cloudflare signs you out of all Access applications. Choose your own MSB email on return.')) return;
    // Clear only the cached scanner identity. Leave both IndexedDB queues intact.
    localStorage.removeItem('msb.setup.movement.access');
    localStorage.setItem(key, String(Date.now()));
    lock('Signing out…');
    const next = new URL('operator', root);
    const path = location.pathname.slice(root.pathname.length).split('/')[0];
    if (['record-location','pick-list'].includes(path)) next.searchParams.set('screen',path);
    const logout = new URL('/cdn-cgi/access/logout', location.origin);
    logout.searchParams.set('returnTo', next.href);
    location.assign(logout.href);
  });
  document.body.prepend(bar);
  window.addEventListener('storage', event => {
    if (event.key === key) lock('Operator switched in another tab. Reload before working.');
  });
  // A fresh identity check never takes its answer from a worker's offline cache.
  async function verify() {
    if (locked || !navigator.onLine) return;
    try {
      const result = await original(access, {cache:'no-store', headers:{'X-Requested-With':'XMLHttpRequest','X-MSB-Identity-Check':'1'}});
      if (result.redirected || [401,403].includes(result.status)) return lock('Sign in again.');
      if (!result.ok) return;
      const account = (await result.json()).access;
      if (locked) return;
      if (operator && operator !== clean(account.authenticated_email)) return lock('MSB account changed. Reload before working.');
      bind(account);
      if (landing && account.can_read_setup && operator && !locked && !bar.querySelector('[data-continue]')) {
        const screen = new URLSearchParams(location.search).get('screen');
        const dest = ['record-location','pick-list'].includes(screen) ? screen+'/' : './';
        landing.textContent = 'Check the email above before continuing. If it is incorrect, tap Switch operator.';
        button('Continue as ' + (account.display_name || operator), () => { if (!locked) location.replace(new URL(dest,root)); }).dataset.continue = 'yes';
      }
    } catch (_) { if (landing) lock('Reconnect and reload to check sign-in.'); }
  }
  function bind(account) {
    const email = clean(account?.authenticated_email);
    if (locked || !email) return;
    if (operator && operator !== email) return lock('Operator changed. Reload before working.');
    operator = email;
    label.textContent = email + (account.can_read_setup ? '' : ' · No Setup access');
  }
  window.msbBindOperator = bind;
  window.addEventListener('pageshow', event => { if (event.persisted) verify(); });
  window.addEventListener('online', verify);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) verify(); });
  // Compare the operator the page actually loaded with Cloudflare on each
  // write. A changed cookie cannot silently reattribute a scan or edit.
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input,location.href);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname+'api/')) return original(input,options);
    const write = !['GET','HEAD'].includes((options.method || input.method || 'GET').toUpperCase());
    if (write && (locked || !operator)) {
      lock('Confirm your MSB account before saving.');
      return Response.json({error:label.textContent},{status:409});
    }
    const headers = new Headers(options.headers || input.headers);
    headers.set('X-Requested-With','XMLHttpRequest');
    if (write) {
      headers.set('X-MSB-Expected-Operator',operator);
      pending++;
    }
    try {
      const res = await original(input,{...options,headers,cache:'no-store'});
      if (res.status === 401 || (res.redirected && res.headers.get('content-type')?.includes('text/html'))) {
        lock('Sign-in expired. Switch operator to sign in again.');
        return Response.json({error:label.textContent},{status:401});
      }
      if (res.headers.get('X-MSB-Operator-Changed')) lock('MSB account changed. Reload before working.');
      if (url.pathname === access.pathname && res.ok) bind((await res.clone().json()).access);
      return res;
    } finally { if (write) pending--; }
  };
  if (landing || source.hasAttribute('data-verify')) verify();
})();
