"""Headless check of the gated escrow UI with the local mock node."""
import json, os, subprocess, time, urllib.request, sys
import websocket

BASE = "http://127.0.0.1:8788"
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", "/run/user/1000")
TMP = os.path.join(RUNTIME, "chrome-tlc-escrow")
os.makedirs(TMP, exist_ok=True)
proc = subprocess.Popen([
    "/usr/bin/chromium", "--headless=new", "--no-sandbox", "--disable-gpu",
    "--remote-debugging-port=9224", "--user-data-dir=" + os.path.join(TMP, "profile"),
    "about:blank",
], env=dict(os.environ, TMPDIR=TMP), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
errors, msg_id, ws = [], 0, None
try:
    for _ in range(40):
        try:
            targets = json.load(urllib.request.urlopen("http://127.0.0.1:9224/json/list"))
            ws = websocket.create_connection(next(t for t in targets if t["type"] == "page")["webSocketDebuggerUrl"], timeout=10)
            break
        except Exception:
            time.sleep(0.5)
    if ws is None: raise RuntimeError("no CDP target")

    def cdp(method, params=None):
        global msg_id
        msg_id += 1
        ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("method") == "Runtime.exceptionThrown": errors.append(str(msg["params"]["exceptionDetails"].get("text")))
            if msg.get("method") == "Runtime.consoleAPICalled" and msg["params"].get("type") == "error": errors.append(str(msg["params"].get("args")))
            if msg.get("id") == msg_id: return msg

    def ev(expr):
        return cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True}).get("result", {}).get("result", {}).get("value")

    cdp("Runtime.enable"); cdp("Page.enable")
    cdp("Page.navigate", {"url": BASE + "/"})
    time.sleep(4)
    out = {}
    out["mountText"] = ev("document.getElementById('escrowLiveMount').textContent.slice(0,90)")
    out["livePanelInjected"] = ev("document.getElementById('escrowLiveMount').textContent.indexOf('BTC escrow') > -1")
    out["checkboxEnabled"] = ev("document.getElementById('fEscrow').disabled === false")
    ev("document.getElementById('escrowSats').value='160000'; document.getElementById('escrowCreate').click(); true")
    time.sleep(2)
    out["holdCreated"] = ev("document.getElementById('escrowState').textContent")
    ev("document.getElementById('escrowSecret').value='local-test-secret'; document.getElementById('escrowApprover').value='the operator'; document.getElementById('auditRelease').click(); true")
    time.sleep(1)
    out["auditMsg"] = ev("document.getElementById('escrowAdminMsg').textContent")
    ev("document.getElementById('execRelease').click(); true")
    time.sleep(2)
    out["finalState"] = ev("document.getElementById('escrowState').textContent")
    out["finalMsg"] = ev("document.getElementById('escrowAdminMsg').textContent")
    out["consoleErrors"] = list(errors)
    print(json.dumps(out, indent=2))
    good = (out["livePanelInjected"] and out["checkboxEnabled"] and "created" in str(out["holdCreated"])
            and "Recorded release" in str(out["auditMsg"]) and "released" in str(out["finalState"]) and not errors)
    print("ESCROW_HEADLESS:", "PASS" if good else "FAIL")
    sys.exit(0 if good else 1)
finally:
    if ws: ws.close()
    proc.terminate()
