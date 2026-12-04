"""Headless Chromium check: console errors + shared board + in-page BTC demo.
Launches with TMPDIR under XDG_RUNTIME_DIR (profile scratch path aborts chromium).
"""
import json, os, subprocess, time, urllib.request, sys
import websocket

BASE = "http://127.0.0.1:8788"
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", "/run/user/1000")
TMP = os.path.join(RUNTIME, "chrome-tlc-loads")
os.makedirs(TMP, exist_ok=True)
env = dict(os.environ, TMPDIR=TMP)
proc = subprocess.Popen([
    "/usr/bin/chromium", "--headless=new", "--no-sandbox", "--disable-gpu",
    "--remote-debugging-port=9223", "--user-data-dir=" + os.path.join(TMP, "profile"),
    "about:blank",
], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

errors = []
msg_id = 0
ws = None
try:
    for _ in range(40):
        try:
            targets = json.load(urllib.request.urlopen("http://127.0.0.1:9223/json/list"))
            page = next(t for t in targets if t["type"] == "page")
            ws = websocket.create_connection(page["webSocketDebuggerUrl"], timeout=10)
            break
        except Exception:
            time.sleep(0.5)
    if ws is None: raise RuntimeError("no CDP page target")

    def cdp(method, params=None):
        global msg_id
        msg_id += 1
        ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            m = msg.get("method")
            if m == "Runtime.exceptionThrown":
                errors.append("exception: " + str(msg["params"]["exceptionDetails"].get("text")))
            if m == "Runtime.consoleAPICalled" and msg["params"].get("type") == "error":
                errors.append("console.error: " + str(msg["params"].get("args")))
            if m == "Log.entryAdded" and msg["params"]["entry"].get("level") == "error":
                errors.append("log.error: " + msg["params"]["entry"].get("text", ""))
            if msg.get("id") == msg_id:
                return msg

    def ev(expr):
        r = cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        return r.get("result", {}).get("result", {}).get("value")

    cdp("Runtime.enable"); cdp("Log.enable"); cdp("Page.enable")
    cdp("Page.navigate", {"url": BASE + "/"})
    time.sleep(4)

    checks = {}
    checks["title"] = ev("document.title")
    checks["cards"] = ev("document.querySelectorAll('#loads article.load').length")
    checks["sharedPostVisible"] = ev("document.body.innerText.indexOf('Nashville, TN') > -1")
    checks["btcPanel"] = ev("!!document.getElementById('btcCreate')")
    checks["demoNoteVisible"] = ev("getComputedStyle(document.getElementById('btcDemoNote')).display !== 'none'")
    checks["qrLocalLib"] = ev("typeof window.qrcode === 'function'")
    checks["noExternalFont"] = ev("document.querySelectorAll('link[href*=\"fonts.googleapis\"],link[href*=\"fonts.gstatic\"]').length === 0")
    checks["callthe operator"] = ev("Array.from(document.querySelectorAll('a')).filter(a=>a.textContent.trim()==='Call the operator').map(a=>a.getAttribute('href')).join(',')")
    checks["escrowLiveCopy"] = ev("document.body.textContent.indexOf('BTC escrow is live') > -1")

    # In-page BTC demo flow: fill amount, create invoice, read QR and BOLT11.
    ev("document.getElementById('btcUsd').value='10'; document.getElementById('btcCreate').click(); true")
    time.sleep(3)
    checks["invoiceCreated"] = ev("document.getElementById('btcResult').style.display === 'block'")
    checks["qrRendered"] = ev("document.querySelectorAll('#btcQr svg, #btcQr img').length > 0")
    checks["invoiceText"] = ev("document.getElementById('btcInvoice').value.slice(0,80)")
    checks["statusPending"] = ev("document.getElementById('btcStatus').textContent")
    checks["demoConfirmed"] = ev("(async()=>{const j=await (await fetch('/api/config')).json();return !!j.btcDemo;})()")
    ev("(async()=>{const t=document.getElementById('btcInvoice').value;const r=await fetch('/api/btc/invoice',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({amountUsd:10,memo:'headless'})});const j=await r.json();window.__testInvoice=j.id;return true})()")
    ev("(async()=>{await fetch('/api/btc/demo-settle',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:window.__testInvoice})});return true})()")
    time.sleep(1)
    checks["statusAfterSettle"] = ev("(async()=>{const j=await (await fetch('/api/btc/status/'+window.__testInvoice)).json();return j.status})()")

    checks["consoleErrors"] = list(errors)
    print(json.dumps(checks, indent=2))
    good = (checks["cards"] > 0 and checks["sharedPostVisible"] and checks["btcPanel"]
            and checks["qrLocalLib"] and checks["noExternalFont"] and checks["qrRendered"]
            and "DEMONSTRATION" in str(checks["invoiceText"]) and checks["statusPending"].startswith("Status: pending")
            and checks["statusAfterSettle"] == "paid" and not errors)
    print("HEADLESS_RESULT:", "PASS" if good else "FAIL")
    sys.exit(0 if good else 1)
finally:
    if ws: ws.close()
    proc.terminate()
