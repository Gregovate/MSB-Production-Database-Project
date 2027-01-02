"""GAL 2027-01-02 | Embedded disposable database only. No Production DSN."""
import os
from pathlib import Path
import pytest
import psycopg2
import backend

ROOT = Path(__file__).resolve().parent
MANAGER = {'Cf-Access-Authenticated-User-Email':'manager@example.org','X-MSB-People-Command':'1'}


def test_no_anonymous_badge_access():
    with backend.app.test_client() as c:
        assert c.get('/api/crew-badges').status_code == 401
        assert c.get('/crew-badges').status_code == 401


@pytest.fixture
def db(tmp_path,monkeypatch):
    pg = pytest.importorskip('pgserver')
    import secrets
    import socket
    password=secrets.token_hex(20)
    pwfile=tmp_path/'pw'
    pwfile.write_text(password)
    data=tmp_path/'db'
    pg.initdb(['--auth=scram-sha-256','-U','postgres','--pwfile='+str(pwfile)],pgdata=data)
    pwfile.unlink()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    pg.pg_ctl(['-w','-l',str(tmp_path/'db.log'),'-o',f'-h 127.0.0.1 -p {port} -k ""','start'],pgdata=data)
    try:
        uri=f'postgresql://postgres:{password}@127.0.0.1:{port}/postgres'
        monkeypatch.setenv('PEOPLE_DATABASE_DSN',uri)
        conn = psycopg2.connect(uri)
        conn.autocommit=True
        with conn.cursor() as cur:
            cur.execute("""
            CREATE ROLE people_app;
            CREATE ROLE fieldwiring_app;
            CREATE SCHEMA ref;
            CREATE TABLE ref.person(person_id int primary key, first_name text,last_name text,email text,active_flag boolean,directus_user_id uuid);
            CREATE TABLE public.directus_users(id uuid,email text,status text);
            CREATE TABLE ref.person_setup_role(person_id int,setup_role text,active_flag boolean);
            CREATE FUNCTION ref.people_browser_capabilities(text) RETURNS TABLE(can_manage_people boolean)
                LANGUAGE sql AS $$SELECT $1='manager@example.org'$$;
            CREATE FUNCTION ref.people_management_actor(text) RETURNS TABLE(person_id int)
                LANGUAGE sql AS $$SELECT 1 WHERE $1='manager@example.org'$$;
            CREATE FUNCTION ref.setup_browser_capabilities(text) RETURNS TABLE(role_name text,policy_names text[],can_move_setup_assets boolean)
                LANGUAGE sql AS $$SELECT CASE WHEN $1 LIKE 'crew%' THEN 'Production Crew' ELSE 'Volunteer' END,
                '{}'::text[], $1<>'blocked@example.org'$$;
            INSERT INTO ref.person SELECT n, 'Test',n::text,e,true,gen_random_uuid()
              FROM unnest(ARRAY['manager@example.org','crew@example.org','blocked@example.org','tablet-01@sheboyganlights.org','eligible@example.org']) WITH ORDINALITY AS s(e,n);
            INSERT INTO public.directus_users SELECT directus_user_id,email,'active' FROM ref.person;
            INSERT INTO ref.person_setup_role SELECT n,'CAPTAIN_CANDIDATE',true FROM generate_series(3,5) n;
            """)
            cur.execute((ROOT.parent/'Database/007_people_crew_badges.sql').read_text())
        monkeypatch.setattr(backend,'people_access',lambda email: {'can_manage_people':email=='manager@example.org'})
        yield conn
        conn.close()
    finally:
        pg.pg_ctl(['-w','-m','fast','stop'],pgdata=data)


def test_badge_lifecycle(db):
    c=backend.app.test_client()
    url='/api/crew-badges'
    assert c.get(url,headers={'Cf-Access-Authenticated-User-Email':'crew@example.org'}).status_code==403
    assert c.post(url,headers={'Cf-Access-Authenticated-User-Email':'manager@example.org'},json={}).status_code==403
    def change(pid,action='issue',expected=None):
        return c.post(url,headers=MANAGER,json=dict(action=action,person_id=pid,expected=expected,pin='847203'))
    def badge():
        return next(r['badge_id'] for r in c.get(url,headers=MANAGER).json['roster'] if r['person_id']==2)
    for pid in [1,3,4]:
        assert change(pid).status_code==409
    assert change(5).status_code==200
    assert change(2).status_code==200
    old=badge()
    assert old and change(2).status_code==409
    assert change(2,'revoke',old).status_code==200
    assert change(2).status_code==200
    assert change(2,'revoke',old).status_code==409
    assert badge() and old!=badge()


def test_browser_print(db):
    pw=pytest.importorskip('playwright.sync_api')
    if not os.getenv('MSB_TEST_CHROMIUM'):
        pytest.skip('Set MSB_TEST_CHROMIUM')
    from werkzeug.serving import make_server
    from threading import Thread
    server=make_server('127.0.0.1',0,backend.app)
    thread=Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        with pw.sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.environ['MSB_TEST_CHROMIUM'])
            page=browser.new_page(extra_http_headers={'Cf-Access-Authenticated-User-Email':'manager@example.org'})
            page.set_default_timeout(4000)
            page.on('dialog',lambda d:d.accept())
            page.add_init_script('window.print=()=>window.printed=true')
            page.goto(f'http://127.0.0.1:{server.server_port}/crew-badges')
            for _ in range(2):
                page.get_by_text('Issue badge',exact=True).first.click()
                page.fill('#pin','847203')
                page.fill('#repeat','847203')
                page.locator('#enroll button[value=save]').click()
            page.wait_for_function("document.querySelectorAll('.danger').length===2")
            page.locator('#select').click()
            page.locator('#run').click()
            page.wait_for_function('window.printed')
            page.emulate_media(media='print')
            assert page.locator('#print img').count()==2
            assert page.locator('#print img').first.is_visible()
            assert not page.locator('main').is_visible()
            assert len(page.pdf(format='Letter'))>1000
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(3)


def test_six_devices_and_handoff(db, monkeypatch):
    from flask import Flask, g
    monkeypatch.syspath_prepend(str(ROOT.parents[1]/'Setup/Application'))
    from crew_tablet import install, COOKIE
    from setup_repository import SetupRepository
    people=backend.app.test_client()
    def issue(person):
        result=people.post('/api/crew-badges',headers=MANAGER,json=dict(person_id=person,action='issue',pin='847203'))
        return next(row['badge_id'] for row in result.json['roster'] if row['person_id']==person)
    one,two=issue(2),issue(5)
    app=Flask(__name__)
    install(app,lambda:SetupRepository(os.environ['PEOPLE_DATABASE_DSN']))
    @app.route('/api/test',methods=['GET','POST'])
    def who():
        return g.crew_email
    c=app.test_client()
    def send(device, data=None):
        headers={'Cf-Access-Authenticated-User-Email':f'tablet-{device:02}@sheboyganlights.org','X-MSB-Setup-Command':'1'}
        if data is None:
            return c.get('/api/test',headers=headers)
        return c.post('/api/setup/crew-shift',headers=headers,json=data)
    login=dict(badge='MSB1:'+one,pin='847203')
    assert send(7,login).status_code==403
    for n in range(1,7):
        assert send(n).status_code==401
        assert send(n,login).status_code==200
        cookie=c.get_cookie(COOKIE,path='/setup/')
        assert cookie.secure and cookie.http_only
        c.set_cookie(COOKIE,cookie.value,path='/')
        assert send(n).text=='crew@example.org'
    assert send(6,dict(action='end')).status_code==200
    assert send(6).status_code==401
    assert send(6,dict(badge='MSB1:'+two,pin='847203')).status_code==200
    assert send(6).status_code==401  # previous shift cookie
    c.set_cookie(COOKIE,c.get_cookie(COOKIE,path='/setup/').value,path='/')
    assert send(6).text=='eligible@example.org'
    people.post('/api/crew-badges',headers=MANAGER,json=dict(person_id=5,action='revoke',expected=two))
    assert send(6).status_code==401
    for _ in range(5):
        assert send(1,dict(login,pin='987214')).status_code==401
    assert send(1,login).status_code==401
