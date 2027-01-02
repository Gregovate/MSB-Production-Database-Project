"""Shared devices use Cloudflare identity. No live credentials or data."""
from pathlib import Path
import os
import pytest

ROOT = Path(__file__).parent


def test_changed_cookie_stops_command_before_dispatch():
    from production_backend import app
    client = app.test_client()
    for email in ('', 'other@example.org'):
        result = client.post('/api/setup/movements', json={}, headers={
            'Cf-Access-Authenticated-User-Email': email,
            'X-MSB-Expected-Operator': 'first@example.org'})
        assert result.status_code == 409 and result.headers['X-MSB-Operator-Changed'] == '1'
    for path in ('/', '/pick-list/', '/record-location/', '/operator'):
        assert b'setup_operator.js' in client.get(path).data
    for path in ('/', '/pick-list/assets/', '/record-location/assets/'):
        assert client.get(path+'setup_operator.js').status_code == 200


def test_cloudflare_switch_and_stale_tab():
    pw = pytest.importorskip('playwright.sync_api')
    from production_backend import app
    from urllib.parse import urlparse, parse_qs
    with pw.sync_playwright() as p:
        exe = os.getenv('MSB_TEST_CHROMIUM') or p.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('No browser installed')
        browser = p.chromium.launch(executable_path=exe)
        context = browser.new_context()
        calls = []
        def serve(route):
            req = route.request
            path = urlparse(req.url).path
            if path.endswith('/access'):
                return route.fulfill(json={'access':dict(authenticated_email='tom@example.org',can_read_setup=True)})
            if path.endswith('/logout'):
                return route.fulfill(content_type='text/html',body='Access signed out')
            if path.endswith('/operator'):
                return route.fulfill(content_type='text/html',body=app.test_client().get('/operator').data)
            if path.endswith('.js'):
                return route.fulfill(path=ROOT/'setup_operator.js')
            if req.method=='POST':
                calls.append(req.headers.get('x-msb-expected-operator'))
                return route.fulfill(json={})
            return route.fulfill(content_type='text/html',body='<body><script src="../setup_operator.js" data-root="../"></script>')
        context.route('**/*',serve)
        a,b = context.new_page(),context.new_page()
        for tab in (a,b):
            tab.set_default_timeout(4000)
            tab.goto('https://msb.invalid/setup/record-location/')
            tab.evaluate("fetch('../api/setup/access').then(r=>r.json())")
        post = "fetch('../api/setup/movements',{method:'POST'}).then(r=>r.status)"
        assert b.evaluate(post)==200
        a.on('dialog',lambda d:d.accept())
        a.get_by_text('Switch operator').click()
        a.wait_for_url('**/cdn-cgi/access/logout?*')
        target = parse_qs(urlparse(a.url).query)['returnTo'][0]
        assert target == 'https://msb.invalid/setup/operator?screen=record-location'
        a.goto(target)
        a.get_by_text('Continue as tom@example.org').wait_for()
        b.get_by_text('Reload',exact=True).wait_for()
        assert b.evaluate(post)==409 and calls==['tom@example.org']
        a.get_by_text('Continue as tom@example.org').click()
        a.wait_for_url('**/setup/record-location/')
        browser.close()


def test_tablet04_badge_to_scanner_and_back():
    """Browser only. The disposable PostgreSQL test covers credential checks."""
    pw = pytest.importorskip('playwright.sync_api')
    from production_backend import app
    from urllib.parse import urlparse
    import json
    with pw.sync_playwright() as p:
        exe=os.getenv('MSB_TEST_CHROMIUM') or p.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('No browser installed')
        browser=p.chromium.launch(executable_path=exe)
        tab=browser.new_page()
        tab.set_default_timeout(4500)
        logged_in=False
        def serve(route):
            nonlocal logged_in
            req=route.request
            path=urlparse(req.url).path.removeprefix('/setup')
            headers={'X-MSB-Tablet':'1'}
            if path=='/api/setup/crew-shift':
                data=json.loads(req.post_data)
                logged_in=data.get('action')!='end'
                return route.fulfill(json={'ok':True},headers=headers)
            if path=='/api/setup/access':
                if not logged_in:
                    return route.fulfill(status=401,headers=headers,json={})
                return route.fulfill(headers=headers,json={'access':dict(authenticated_email='crew@example.org',display_name='Crew Test',can_read_setup=True)})
            if path=='/record-location/':
                return route.fulfill(content_type='text/html',body='<body><script src="assets/setup_operator.js" data-root="../" data-verify></script>')
            res=app.test_client().get(path)
            return route.fulfill(status=res.status_code,content_type=res.content_type,body=res.data)
        tab.route('**/*',serve)
        tab.goto('https://test.invalid/setup/operator?screen=record-location')
        tab.wait_for_url('**/crew?screen=record-location')
        tab.fill('#badge','MSB1:00000000-0000-4000-8000-000000000001')
        tab.press('#badge','Enter')
        assert tab.evaluate('document.activeElement.id')=='pin'
        tab.fill('#pin','847203')
        tab.press('#pin','Enter')
        tab.get_by_text('Continue as Crew Test').click()
        tab.wait_for_url('**/record-location/')
        tab.on('dialog',lambda d:d.accept())
        tab.get_by_text('Switch captain').click()
        tab.wait_for_url('**/crew?screen=record-location')
        assert not logged_in
        browser.close()
