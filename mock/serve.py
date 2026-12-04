#!/usr/bin/env python3
"""Local-only v5 contract mock. Logs request bodies to evidence/requests.jsonl."""
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timezone

BASE = Path(__file__).resolve().parent.parent
ROOT = BASE / 'public'
LOG = BASE / 'evidence' / 'requests.jsonl'
LOG.parent.mkdir(parents=True, exist_ok=True)

def P(i, origin, dest, equip, weight, pickup, rate, phone, email, ref, mins,
      commodity='General freight', length='26 ft', notes='', boosted=False):
    return {
      'id': i, 'origin': origin, 'dest': dest, 'miles': 0,
      'originPoster': email or 'Example poster', 'boardPoster': 'Posted load',
      'rateNote': '' if rate else 'Rate not shown', 'equip': equip,
      'weight': weight, 'rate': rate, 'pickup': pickup,
      'company': 'Posted on TLC Loads', 'escrow': False, 'net30': True,
      'terms': 'net30', 'escrowApproved': False, 'depositState': 'none',
      'commodity': commodity, 'status': 'Open', 'isNew': mins < 1440,
      'postedDays': mins // 1440, 'verified': False, 'daysToPay': None,
      'rating': None, 'reviews': 0, 'authDays': 0,
      'phone': phone or '(555) 010-0100',
      'created_at': datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S'),
      'shared': True, 'boosted': boosted,
      'brokerPhone': phone or '', 'brokerEmail': email or '',
      'notes': notes, 'truckLength': length, 'sourceRef': ref,
      'postedMinutesAgo': mins, 'viewsCount': 7 + i, 'contactClicks': 1,
    }

POSTS = [
 P(1,'Lapeer, MI','West Point, MS','Box Truck','1,000 lbs','Dec 04 2:00 PM',1000,'(555) 010-0101','dispatch1@example.com','SYN-001',35,'General freight','48 ft'),
 P(2,'Granite City, IL','Olyphant, PA','Box Truck','1,000 lbs','Dec 04 2:00 PM',1100,'(555) 010-0102','dispatch2@example.com','SYN-002',70,'General freight','48 ft'),
 P(3,'Hanna City, IL','Hanna City, IL','Box Truck','1,000 lbs','Dec 04 2:00 PM',1200,'(555) 010-0103','dispatch3@example.com','SYN-003',105,'General freight','48 ft'),
 P(4,'Bolingbrook, IL','Kiel, WI','Box Truck','1,000 lbs','Dec 04 2:00 PM',1300,'(555) 010-0104','dispatch4@example.com','SYN-004',140,'General freight','48 ft'),
 P(5,'Akron, OH','Landrum, SC','Box Truck','1,000 lbs','Dec 04 2:00 PM',1400,'(555) 010-0105','dispatch5@example.com','SYN-005',175,'General freight','48 ft'),
 P(6,'Glasgow, KY','Holland, MI','Box Truck','1,000 lbs','Dec 04 2:00 PM',1500,'(555) 010-0106','dispatch6@example.com','SYN-006',210,'General freight','48 ft'),
 P(7,'Roseville, MI','Traverse City, MI','Box Truck','1,000 lbs','Dec 04 2:00 PM',1600,'(555) 010-0107','dispatch7@example.com','SYN-007',245,'General freight','48 ft'),
 P(8,'Itasca, IL','East Hampton, NY','Box Truck','1,000 lbs','Dec 04 2:00 PM',1700,'(555) 010-0108','dispatch8@example.com','SYN-008',280,'General freight','48 ft'),
 P(9,'Memphis, TN','Kearny, NJ','Box Truck','1,000 lbs','Dec 04 2:00 PM',1800,'(555) 010-0109','dispatch9@example.com','SYN-009',315,'General freight','48 ft'),
 P(10,'Antioch, TN','Miami, FL','Box Truck','1,000 lbs','Dec 04 2:00 PM',1900,'(555) 010-0110','dispatch10@example.com','SYN-010',350,'General freight','48 ft'),
 P(11,'Memphis, TN','Irving, TX','Box Truck','1,000 lbs','Dec 04 2:00 PM',2000,'(555) 010-0111','dispatch11@example.com','SYN-011',385,'General freight','48 ft'),
 P(12,'Etna, OH','Plainfield, IN','Box Truck','1,000 lbs','Dec 04 2:00 PM',2100,'(555) 010-0112','dispatch12@example.com','SYN-012',420,'General freight','48 ft'),
 P(13,'West Chester, OH','West Chester, OH','Box Truck','1,000 lbs','Dec 04 2:00 PM',2200,'(555) 010-0113','dispatch13@example.com','SYN-013',455,'General freight','48 ft'),
 P(14,'Macedonia, OH','Dallas, TX','Box Truck','1,000 lbs','Dec 04 2:00 PM',2300,'(555) 010-0114','dispatch14@example.com','SYN-014',490,'General freight','48 ft'),
 P(15,'Wadsworth, OH','Ontario, CA','Box Truck','1,000 lbs','Dec 04 2:00 PM',2400,'(555) 010-0115','dispatch15@example.com','SYN-015',525,'General freight','48 ft'),
]

CONFIG = {
 'ok': True, 'btcProvider': 'demo', 'btcDemo': True,
 'escrowLive': False, 'escrowMock': True, 'escrowCopyState': 'not_live',
 'turnstileSiteKey': None,
 'onchainAddress': None,
 'usdPayLinks': {'banner': None, 'rectangle': None},
 'factoringUrl': None,
 'usdcBase': False,
}

class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw): super().__init__(*a, directory=str(ROOT), **kw)
    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        p = self.path.split('?',1)[0]
        if p == '/api/posts': return self._json({'ok':True,'posts':POSTS})
        if p == '/api/config': return self._json(CONFIG)
        if p == '/api/btc/price': return self._json({'ok':True,'usdPerBtc':61460,'asOf':datetime.now(timezone.utc).isoformat(),'source':'https://price.example/api/v1/prices'})
        return super().do_GET()
    def do_POST(self):
        p = self.path.split('?',1)[0]
        n = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(n).decode('utf-8', 'replace')
        try: body = json.loads(raw or '{}')
        except Exception: body = {'_raw': raw[:500]}
        with LOG.open('a') as f: f.write(json.dumps({'path':p,'body':body})+'\n')
        if p == '/api/posts':
            post = dict(POSTS[0]); post.update({k:v for k,v in body.items() if k in post}); post['id']=901
            return self._json({'ok':True,'id':901,'post':post,'manageToken':'mocktoken','manageUrl':'/#manage=901:mocktoken'},201)
        if p.startswith('/api/posts/') and p.endswith('/event'):
            return self._json({'ok':True,'viewsCount':8,'contactClicks':2})
        if p.startswith('/api/posts/') and p.endswith('/manage'):
            return self._json({'ok':True,'id':901,'status':body.get('action','update')=='cover' and 'covered' or 'open','post':POSTS[0]})
        if p in ('/api/carriers','/api/dispatch-requests'): return self._json({'ok':True,'id':901},201)
        return self._json({'ok':True})

if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', 8898), H).serve_forever()
