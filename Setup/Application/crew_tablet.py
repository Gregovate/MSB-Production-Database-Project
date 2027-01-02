"""GAL 2027-01-02 | Distinguish the trusted tablet from its current human."""
import hashlib
import re
import secrets
from uuid import UUID

from flask import g, jsonify, request
from werkzeug.security import check_password_hash

DEVICES = frozenset(f'tablet-{n:02}@sheboyganlights.org' for n in range(1,7))
COOKIE = '__Secure-msb-crew'


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def install(app, repository):
    def device():
        return request.headers.get('Cf-Access-Authenticated-User-Email','').strip().lower()

    def rejected():
        return jsonify(error='Scan your crew badge and enter your PIN.'), 401, {'X-MSB-Tablet':'1','Cache-Control':'no-store'}

    @app.before_request
    def resolve_tablet():
        name = device()
        if not request.path.startswith('/api/') or name not in DEVICES:
            return None
        if request.endpoint == 'crew_shift':
            return None
        token = request.cookies.get(COOKIE)
        if not token:
            return rejected()
        with repository().connect() as conn, conn.cursor() as cur:
            cur.execute('SELECT ref.crew_shift_identity(%s,%s)',(name,digest(token)))
            g.crew_email = cur.fetchone()[0]
        if not g.crew_email:
            return rejected()
        # A pre-upgrade tab must never submit under a new user's cookie.
        if request.method not in ('GET','HEAD','OPTIONS') and not request.headers.get('X-MSB-Expected-Operator'):
            return jsonify(error='Reload before saving.'),409,{'X-MSB-Operator-Changed':'1'}

    @app.after_request
    def tag_tablet(response):
        if device() in DEVICES and request.path.startswith('/api/'):
            response.headers['X-MSB-Tablet']='1'
            response.headers['Cache-Control']='private, no-store'
        return response

    @app.post('/api/setup/crew-shift')
    def crew_shift():
        name=device()
        if name not in DEVICES or not request.is_json or request.headers.get('X-MSB-Setup-Command')!='1':
            return jsonify(error='Shared tablet required.'),403
        data=request.get_json(silent=True)
        if not isinstance(data,dict):
            return rejected()
        ending=data=={'action':'end'}
        if not ending:
            badge=str(data.get('badge','')).strip()
            pin=data.get('pin')
            if not re.fullmatch(r'MSB1:[0-9a-fA-F-]{36}',badge) or not isinstance(pin,str) or not re.fullmatch('[0-9]{6}',pin):
                return rejected()
            try:
                badge=str(UUID(badge[5:]))
            except ValueError:
                return rejected()
        token=request.cookies.get(COOKIE,'') if ending else secrets.token_urlsafe(32)
        with repository().write_connect() as conn, conn.cursor() as cur:
            if not ending:
                cur.execute('SELECT ref.crew_attempt(%s,%s::uuid)',(name,badge))
                stored=cur.fetchone()[0]
                if not stored or not check_password_hash(stored,pin):
                    conn.commit()
                    return rejected()
            cur.execute('SELECT ref.change_crew_shift(%s,%s::uuid,%s)',(name,None if ending else badge,digest(token)))
            ok=cur.fetchone()[0]
            conn.commit()
        if not ok:
            return rejected()
        response=jsonify(ok=True)
        response.set_cookie(COOKIE,'' if ending else token,max_age=0 if ending else 43200,
                            secure=True,httponly=True,samesite='Strict',path='/setup/')
        return response
