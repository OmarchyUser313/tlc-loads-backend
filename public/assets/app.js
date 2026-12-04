/* TLC Loads v3 client: shared board + BTC checkout. No external runtime assets. */
(function () {
  "use strict";
  var priceInfo = null, currentInvoice = null, pollTimer = null, tickTimer = null, started = false, selectedRail = "onchain";
  function rateText(l){ return l.rateNote ? l.rateNote : ("$" + l.rate); }

  function start() {
    if (started) return;
    started = true;
    loadSharedPosts(); loadConfig(); loadPrice(); setRail("onchain");
    // earlier revision: hook every board re-render so per-load badges survive filters,
    // sort, view toggles and either async resolution order.
    hookBoardRender();
    // earlier revision A1: the "test only on preview" note exists only on preview hosts.
    applyPreviewOnlyNote();
    // earlier revision A2: keep the card button in sync with the placement selector.
    var ps = document.getElementById("adPlacement");
    if (ps) ps.addEventListener("change", updateUsdPayBtn);
  }

  // earlier revision A1. Words are byte-identical to earlier revision; only presence is gated.
  function applyPreviewOnlyNote() {
    var note = document.getElementById("previewOnlyNote");
    if (note && String(location.host).indexOf("preview") === -1 && note.remove) note.remove();
  }

  function currentPlacement() {
    var s = document.getElementById("adPlacement");
    return (s && s.value) ? s.value : "banner";
  }

  // earlier revision A2: show "Pay with card" only for a placement that has a valid link.
  function updateUsdPayBtn() {
    var ub = document.getElementById("usdPayBtn");
    if (!ub) return;
    var links = window.__usdPayLinks || {};
    var url = links[currentPlacement()] || null;
    if (url) {
      ub.href = url; ub.target = "_blank"; ub.rel = "noopener"; ub.style.display = "";
    } else {
      ub.href = "#"; ub.removeAttribute("target"); ub.style.display = "none";
    }
  }

  // earlier revision: small DOM helper keeps offline harnesses (which may stub only
  // getElementById) working while real browsers use native createElement.
  function makeEl(tag) {
    if (document && typeof document.createElement === "function") return document.createElement(tag);
    return {
      tagName: String(tag).toUpperCase(),
      children: [],
      textContent: "",
      value: "",
      appendChild: function (c) { this.children.push(c); return c; },
    };
  }

  // Operator-configured mix, emitted ONLY when both server gates are ON.
  var EXPRESS_COPY = {
    badge: "Express Payout — 2.5% ($2–$50), funded escrow loads only.",
    faqQ: "How is Express Payout different from a factoring option?",
    faqA: "Express Payout applies only to loads with funded escrow and charges 2.5%, with a $2 minimum and a $50 maximum. A separate factoring option may be offered for non-escrowed net-30 loads; the operator is a dispatch agency and never asks for a factoring login or banking details.",
  };
  function expressMoney(cents) {
    var sign = cents < 0 ? "-" : "";
    var abs = Math.abs(Math.floor(cents));
    var whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return sign + "$" + whole + "." + String(abs % 100).padStart(2, "0");
  }
  function expressBreakdown(grossCents) {
    if (!Number.isSafeInteger(grossCents) || grossCents <= 0) return "";
    var N = BigInt(grossCents);
    var raw = Number((2n * N * 25n + 1000n) / 2000n);
    var fee = Math.min(Math.max(raw, 200), 5000);
    return "Express Payout fee: " + expressMoney(fee) + " on " + expressMoney(grossCents) +
      " linehaul. Any operator dispatch fee is billed separately.";
  }
  function clearExpressBadges() {
    var old = document.querySelectorAll('[data-express-badge="load"]');
    for (var i = 0; i < old.length; i++) {
      if (old[i].parentNode && typeof old[i].remove === "function") old[i].remove();
    }
  }
  function hookBoardRender() {
    if (typeof window.render !== "function" || window.__expressRenderHooked) return;
    var base = window.render;
    window.render = function () {
      var result = base.apply(this, arguments);
      applyExpressBadges();
      return result;
    };
    window.__expressRenderHooked = true;
  }
  window.applyExpressBadges = applyExpressBadges;
  function applyExpressBadges() {
    clearExpressBadges();
    if (!window.__EXPRESS_ON) return;
    var rows = document.querySelectorAll("[data-row]");
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var id = row.getAttribute && row.getAttribute("data-row");
      if (!id || row.querySelector && row.querySelector('[data-express-badge="load"]')) continue;
      var source = (window.loads && window.loads.length) ? window.loads : loads;
      var load = (source || []).find(function (l) { return String(l.id) === String(id); });
      if (!load || load.escrowFunded !== true) continue;
      var target = row.tagName === "TR" ? row.querySelector("td:nth-child(2)") : row;
      if (!target) target = row;
      var badge = makeEl("span");
      badge.className = "express-badge";
      badge.setAttribute("data-express-badge", "load");
      badge.textContent = EXPRESS_COPY.badge;
      target.appendChild(badge);
    }
  }
  function mountExpressCopy() {
    hookBoardRender();
    var mount = document.getElementById("expressCopyMount");
    if (!window.__EXPRESS_ON) {
      applyExpressBadges();
      if (mount && typeof mount.remove === "function") mount.remove();
      else if (mount) mount.textContent = "";
      return;
    }
    if (!mount) {
      mount = makeEl("div");
      mount.id = "expressCopyMount";
      document.body.appendChild(mount);
    }
    mount.textContent = "";
    var badge = makeEl("p");
    badge.className = "express-badge";
    badge.textContent = EXPRESS_COPY.badge;
    mount.appendChild(badge);
    var breakdown = makeEl("p");
    breakdown.className = "express-breakdown";
    breakdown.textContent = expressBreakdown(100000);
    mount.appendChild(breakdown);
    var faq = makeEl("details");
    var q = makeEl("summary");
    q.textContent = EXPRESS_COPY.faqQ;
    var a = makeEl("p");
    a.textContent = EXPRESS_COPY.faqA;
    faq.appendChild(q); faq.appendChild(a);
    mount.appendChild(faq);
    applyExpressBadges();
  }

  async function loadSharedPosts() {
    hookBoardRender();
    try {
      var r = await fetch("/api/posts", { cache: "no-store" });
      var j = await r.json();
      if (!j.ok) throw new Error(j.error || "board unavailable");
      loads = j.posts || [];
      render();
      applyExpressBadges();
      fillLoadSelect();
      fillDepositSelect();
    } catch (e) {
      loads = [];
      render();
      applyExpressBadges();
      fillDepositSelect();
      var box = document.getElementById("board");
      if (box) {
        var note = makeEl("p");
        note.className = "hint";
        note.textContent = "Board unavailable — " + (e && e.message ? e.message : "error") + ". No local copy is shown.";
        box.appendChild(note);
      }
    }
  }

  // earlier revision: build <option> nodes with value/textContent. Load fields come
  // from the public board API and are never interpolated into markup.
  function setLoadOptions(sel, firstLabel, list) {
    sel.textContent = "";
    var first = makeEl("option");
    first.value = "";
    first.textContent = firstLabel;
    sel.appendChild(first);
    (list || []).forEach(function (l) {
      var opt = makeEl("option");
      opt.value = String(l && l.id != null ? l.id : "");
      opt.textContent = String(l && l.origin != null ? l.origin : "") + " → " +
        String(l && l.dest != null ? l.dest : "") + " · " + String(rateText(l));
      sel.appendChild(opt);
    });
  }

  function fillLoadSelect() {
    var sel = document.getElementById("btcLoad");
    if (!sel) return;
    var keep = sel.value;
    setLoadOptions(sel, "No load — default amount", loads);
    sel.value = keep;
  }

  function renderQr(text) {
    var el = document.getElementById("btcQr");
    if (!el) return;
    el.innerHTML = "";
    try {
      var qr = window.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      el.innerHTML = qr.createSvgTag ? qr.createSvgTag(4, 4) : qr.createImgTag(4, 8);
    } catch (e) {
      el.textContent = "QR could not be rendered locally: " + e.message;
    }
  }

  function setRail(r) {
    selectedRail = r;
    var ln = document.getElementById("railLightning"), oc = document.getElementById("railOnchain");
    if (ln) { ln.setAttribute("aria-pressed", r === "lightning" ? "true" : "false"); ln.className = "btn btn-sm " + (r === "lightning" ? "btn-btc" : "btn-ghost"); }
    if (oc) { oc.setAttribute("aria-pressed", r === "onchain" ? "true" : "false"); oc.className = "btn btn-sm " + (r === "onchain" ? "btn-btc" : "btn-ghost"); }
    var hint = document.getElementById("btcRailHint");
    if (hint) hint.textContent = r === "onchain" ? "On-chain (L1): pay to a mainchain address; settlement needs confirmations (watch-only)." : "Lightning: instant settlement, best for smaller amounts.";
  }

  // earlier revision: ONE deterministic fail-closed path for every /api/config failure
  // (non-2xx status, parse error, ok:false, network exception). Sets state,
  // disables/relabels the BTC escrow option, empties the live mount, hides escrow
  // mode and re-renders wording. Never returns early leaving static live copy up.
  function failCloseEscrow() {
    window.__ESCROW_COPY_STATE = "not_live";
    window.__EL_ACTIVE = false;
    var pay = document.getElementById("fPay");
    var opt = pay ? pay.querySelector('option[value="btc"]') : null;
    if (pay && pay.value === "btc") pay.value = "net30";
    if (opt) {
      opt.disabled = true;
      opt.textContent = ESCROW_SURFACES["pay-option"].notLive;
    }
    var mount = document.getElementById("escrowLiveMount");
    if (mount) mount.innerHTML = "";
    var escBtn = document.querySelector('[data-mode="escrow"]');
    if (escBtn) escBtn.style.display = "none";
    applyEscrowWording();
  }

  async function loadConfig() {
    var j;
    try {
      var r = await fetch("/api/config");
      if (!r.ok) throw new Error("config HTTP " + r.status);
      j = await r.json();
      if (!j || !j.ok) throw new Error("config not ok");
    } catch (e) {
      // earlier revision/157: a failed /api/config is fail-closed. Covers HTTP 500/502/
      // 503/404, a JSON body with ok:false, a non-JSON body, and a fetch abort.
      try { failCloseEscrow(); } catch (e2) { /* config failure must not break the board */ }
      return;
    }
    try {
      // Hide the Lightning rail until a Lightning-capable provider is configured.
      var lnCapable = j.btcProvider !== "onchain";
      var lnBtn = document.getElementById("railLightning");
      if (lnBtn) lnBtn.style.display = lnCapable ? "" : "none";
      if (lnCapable) setRail("lightning");
      // earlier revision: ONE server-driven, fail-closed copy state. A legacy
      // escrowLive=true alone can never turn on public live wording.
      var copyLive = j.escrowCopyState === "btc_live" && j.escrowLive === true && j.escrowMock !== true;
      window.__ESCROW_COPY_STATE = copyLive ? "btc_live" : "not_live";
      window.__EL_ACTIVE = copyLive;
      mountTurnstile(j.turnstileSiteKey);
      // earlier revision: one link per placement. Unset/invalid => no card button.
      window.__usdPayLinks = j.usdPayLinks || { banner: null, rectangle: null };
      updateUsdPayBtn();
      // earlier revision/36: USDC choice is hidden unless explicitly configured. Flag only.
      window.__USDC_ON = !!j.usdcBase;
      var uc = document.getElementById("usdcPayChoice");
      if (uc) uc.style.display = j.usdcBase ? "" : "none";
      mountAdTurnstile(j.turnstileSiteKey);
      if (j.btcDemo) {
        var note = document.getElementById("btcDemoNote");
        if (note) note.style.display = "block";
      }
      mountEscrowLive(j);
      applyEscrowWording();
      // earlier revision: expose the validated factoring URL to the board's card renderer and
      // re-render once so the per-load net-30 payout option appears (config and
      // posts load concurrently; either order ends with the same DOM).
      window.__FACTORING_URL = (typeof j.factoringUrl === "string" && j.factoringUrl) ? j.factoringUrl : "";
      if (window.__FACTORING_URL && typeof window.render === "function") window.render();
      mountFactoring(j);
      // earlier revision: both server gates must be ON; no Express text exists otherwise.
      window.__EXPRESS_ON = j.escrowCopyState !== "not_live" && j.expressPayoutEnabled === true;
      mountExpressCopy();
    } catch (e) {
      // Any later hydration error also fail-closes rather than leaving live copy.
      try { failCloseEscrow(); } catch (e2) { /* config failure must not break the board */ }
    }
  }

  // earlier revision: prominent, operator-branded factoring card. Rendered ONLY from
  // /api/config's factoringUrl (null unless FACTORING_URL is set to the exact
  // factoring provider URL). Built with DOM APIs (no innerHTML interpolation of the URL),
  // no form field, no storage, no tracking, no invented terms.
  function mountFactoring(cfg) {
    var mount = document.getElementById("factoringMount");
    if (!mount) return;
    mount.textContent = "";
    var url = cfg && cfg.factoringUrl;
    if (typeof url !== "string" || !url) return;

    var card = document.createElement("div");
    card.className = "calo-card";

    var eyebrow = document.createElement("p");
    eyebrow.className = "calo-eyebrow";
    eyebrow.textContent = "Payout option";

    var row = document.createElement("div");
    row.className = "calo-row";

    var link = document.createElement("a");
    link.className = "calo-btn";
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Open factoring application";

    row.appendChild(link);

    var note = document.createElement("p");
    note.className = "calo-note";
    note.textContent = "Opens the operator-configured factoring provider.";

    card.appendChild(eyebrow);
    card.appendChild(row);
    card.appendChild(note);
    mount.appendChild(card);
  }

  // earlier revision: mount the Turnstile human check on the free-post form.
  // Structural only - writes into a dedicated empty node; no ancestor
  // innerHTML is touched, so the startup submit listener stays attached.
  function mountTurnstile(siteKey) {
    var mount = document.getElementById("cfTurnstileMount");
    if (!mount || !siteKey || window.__TURNSTILE_MOUNTED) return;
    function hiddenInput() {
      var hid = document.getElementById("cf-turnstile-response");
      if (!hid) {
        hid = document.createElement("input");
        hid.type = "hidden";
        hid.id = "cf-turnstile-response";
        hid.name = "cf-turnstile-response";
        (mount.parentNode || document.body).appendChild(hid);
      }
      return hid;
    }
    var tries = 0;
    function render() {
      if (!window.turnstile || typeof window.turnstile.render !== "function") {
        if (++tries < 40) setTimeout(render, 150);
        return;
      }
      try {
        window.turnstile.render(mount, {
          sitekey: siteKey,
          callback: function (token) { hiddenInput().value = token || ""; },
          "expired-callback": function () { hiddenInput().value = ""; },
          "error-callback": function () { hiddenInput().value = ""; }
        });
        window.__TURNSTILE_MOUNTED = true;
      } catch (e) { /* widget failure must not break the board */ }
    }
    render();
  }

  // earlier revision — a SECOND Turnstile widget for the ad checkout form. Structural
  // only: writes to its own mount + hidden input, never an ancestor innerHTML.
  function mountAdTurnstile(siteKey) {
    var mount = document.getElementById("adTurnstileMount");
    if (!mount || !siteKey || window.__AD_TURNSTILE_MOUNTED) return;
    function hiddenInput() {
      var hid = document.getElementById("ad-turnstile-response");
      if (!hid) {
        hid = document.createElement("input");
        hid.type = "hidden";
        hid.id = "ad-turnstile-response";
        (mount.parentNode || document.body).appendChild(hid);
      }
      return hid;
    }
    var tries = 0;
    function renderAd() {
      if (!window.turnstile || typeof window.turnstile.render !== "function") {
        if (++tries < 40) setTimeout(renderAd, 150);
        return;
      }
      try {
        window.turnstile.render(mount, {
          sitekey: siteKey,
          callback: function (token) { hiddenInput().value = token || ""; },
          "expired-callback": function () { hiddenInput().value = ""; },
          "error-callback": function () { hiddenInput().value = ""; }
        });
        window.__AD_TURNSTILE_MOUNTED = true;
      } catch (e) { /* widget failure must not break the board */ }
    }
    renderAd();
  }

  // earlier revision/36 — third rail for ad checkout. Default stays BTC.
  function adPayRail() {
    if (!window.__USDC_ON) return "btc";
    var el = document.querySelector('input[name="adPayRail"]:checked');
    return (el && el.value === "usdc") ? "usdc" : "btc";
  }
  function showAdUsdc(j) {
    var det = document.getElementById("usdcPayDetails");
    if (det) det.style.display = "";
    var a = document.getElementById("usdcPayAddress");
    if (a) a.textContent = j.usdcAddress || "";
    var am = document.getElementById("usdcPayAmount");
    if (am) am.textContent = "Amount: " + (j.amountUsdc || "");
    var st = document.getElementById("usdcPayStatus");
    if (st) st.textContent = "Waiting for payment";
  }
  async function pollAdUsdc(quoteId) {
    if (!quoteId) return;
    for (var i = 0; i < 60; i++) {
      await new Promise(function (res) { setTimeout(res, 5000); });
      try {
        var r = await fetch("/api/usdc/status/" + encodeURIComponent(quoteId));
        var j = await r.json();
        var st = document.getElementById("usdcPayStatus");
        if (st && j.ok) {
          st.textContent = j.paid ? "Paid" : (j.status === "expired" ? "Quote expired — contact us" : (j.note || "Waiting for payment"));
          if (j.paid) return;
        }
      } catch (e) { /* keep polling */ }
    }
  }

  // earlier revision — the ad form. Price is fixed server-side; the browser sends no amount.
  async function submitAdOrder() {
    var out = document.getElementById("adCheckout");
    var company = (document.getElementById("adCompany") || {}).value || "";
    var category = (document.getElementById("adCategory") || {}).value || "";
    var email = (document.getElementById("adEmail") || {}).value || "";
    var placement = (document.getElementById("adPlacement") || {}).value || "";
    var pay = adPayRail();
    if (out) out.textContent = "";
    try {
      var r = await fetch("/api/ads/order", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ placement, company, category, email, pay,
          turnstileToken: ((document.getElementById("ad-turnstile-response") || {}).value || "") ||
            ((document.getElementById("cf-turnstile-response") || {}).value || "") }),
      });
      var j = await r.json();
      if (!j.ok) throw new Error(j.error || "Could not start checkout");
      if (!out) return;
      out.textContent = "";
      if (j.pay === "usdc") { showAdUsdc(j); pollAdUsdc(j.quoteId); return; }
      if (j.checkoutLink) {
        var a = document.createElement("a");
        a.href = j.checkoutLink; a.target = "_blank"; a.rel = "noopener";
        a.textContent = "Open checkout"; out.appendChild(a);
      } else { out.textContent = "Checkout link missing"; }
    } catch (e) { if (out) out.textContent = "Could not start checkout"; }
  }

  // Part B: escrow-live wording switch. OFF state is untouched DOM; ON state uses
  // approved PROPOSED text only. Driven ONLY by the server's escrowCopyState.
  // The shipped static HTML is already live-aligned, so these OLD strings do not
  // appear in public/; the pairs stay as a fail-closed safety net for cached HTML.
  var STATIC_RULES = [["Today the operator is the dispatch agency — we never factor, advance, or hold Net-30 funds, and we never decide payment. The broker approves the POD; poster and carrier settle directly. Acting as release agent is planned with escrow, not live.","the operator is a dispatch agency, not a broker. Net-30 funds are never held or advanced by us. With escrow live, the LND node holds the funds and a named person — not an agent — decides release or refund."],["Planned escrow, shown as a demo: the person getting paid would choose. In the planned build, picking BTC splits off the operator's dispatch fee in the same release transaction; picking USD converts at release. None of this is live.","Escrow funding is live. This walk-through is a demonstration only; the live hold-invoice panel is below."],["We stay a dispatch agency, not a broker: we never book freight in our name and never decide payment. We dispatch only when you ask us to; the operator sets any dispatch fee. Escrow release is planned, not live.","We stay a dispatch agency, not a broker: we never book freight in our name. We dispatch only when you ask us to; the operator sets any dispatch fee — never both fees. Escrow release is decided by a named human."],["Today the poster and carrier settle Net-30 USD directly; BTC escrow is planned and not offered yet. The table shows what each path does when it is live.","Posters and carriers can settle Net-30 USD directly or use live BTC escrow. The table shows both paths."],["Planned: money locked before pickup, released the moment the POD is approved. Not offered on this board yet — no fee for it is charged.","Funds are held by the LND node and released only after a named human decision."],["Planned escrow would fund loads before you turn a wheel with your choice of payout — USD, Lightning, or on-chain BTC. Not live yet.","Live escrow holds funds before you roll; a named person decides release or refund. No USD or on-chain payout rail exists on this board."],["BTC escrow and its fee are not offered yet. If escrow launches too, the rule is one operator dispatch fee, never both fees.","Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["BTC escrow — planned, not live — is meant to mean you never prepay a stranger; it is not offered yet.","Escrow is live: funds are held by the LND node, not by the operator, and are released only after a named human decision."],["BTC escrow is coming, not live; when it is, the carrier will choose USD, Lightning, or on-chain BTC.","Escrow is live: funds are held by the LND node, not by the operator, and are released only after a named human decision."],["Escrow is still coming and is not live — this panel does not hold or release freight money.","Escrow is live: funds are held by the LND node, not by the operator, and are released only after a named human decision."],["Net-30 USD is the payment path today. BTC escrow is coming and cannot be selected yet.","Net-30 USD and BTC escrow are both available. Escrow funds are held by the LND node and released only after a named human decision."],["Escrow and its fee are planned, not live; the \"both\" button shows the rule for later.","Escrow is live. Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["BTC escrow is coming — shown in the demo above, not live, and its fee is not charged.","Escrow is live: funds are held by the LND node, not by the operator, and are released only after a named human decision. Escrow carries no separate fee."],["Until escrow launches, that is the payment path on this board. BTC escrow is coming.","Net-30 USD and live BTC escrow are both payment paths on this board."],["Not offered yet — planned: only if we run the escrow, split off inside the release","Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["Net-30 USD today, settled directly. BTC escrow is coming — not live yet.","Net-30 USD settles directly. BTC escrow is live: funds are held by the LND node and released only after a named human decision."],["If both services ever exist, it is still one dispatch fee — never both fees.","With escrow live, it is still one dispatch fee — never both fees."],["Net-30 today, escrow coming — compare in 10 seconds","Net-30 and escrow — compare in 10 seconds"],["Their choice: USD, Lightning, or on-chain BTC","Held by the LND node; a named human decides release or refund"],["On delivery — the moment the POD is approved","After delivery, when a named human approves release"],["BTC escrow and its fee are not offered yet.","Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["BTC escrow is coming and is not live yet.","BTC escrow is live: funds are held by the LND node, not by the operator, and are released only after a named human decision."],["Escrow and its fee are not offered yet.","Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["escrow and its fee are not offered yet;","Escrow carries no separate fee. the operator's only fee is its dispatch fee, charged once when you ask us to dispatch — never both."],["Escrow release is planned, not live.","With escrow live, the LND node holds the funds and a named person — not an agent — decides release or refund."],["⚡ BTC escrow — coming, not live yet","⚡ BTC escrow — live (hold invoice)"],["Planned: fund escrow before pickup","Demo: fund escrow before pickup"],["₿ BTC escrow (coming — not live)","₿ BTC escrow (live)"],["⚡ BTC escrow (coming — not live)","⚡ BTC escrow (live)"],["⚡ BTC escrow (coming)","⚡ BTC escrow (live)"],["See the payment demo","See how escrow works"],["Demonstration only","Walk-through only"],["₿ Escrow (coming)","₿ Escrow (live)"],["⚡ Payment demo","⚡ Escrow"],[" Escrow is not live — that section is a demonstration of how it would work.",""],["DEMONSTRATION, COMING SOON — BTC escrow is not live.","BTC escrow — live (hold invoice): funds are held by the LND node and released only after a named human decision."]];
  var HTML_RULES = [["<strong>BTC escrow — coming, not live:</strong> planned so funds would be locked before pickup and released on POD, with the carrier choosing USD, Lightning, or on-chain BTC. Demonstrated below; not offered yet.","<strong>BTC escrow — live (hold invoice):</strong> funds are held by the LND node and released only after a named human decision."],["<strong>DEMONSTRATION, COMING SOON — BTC escrow is not live.</strong> The four-step walk-through below shows the planned escrow only.","<strong>BTC escrow is live.</strong> The four-step walk-through below is a demonstration; live hold invoices are created in the panel below."]];
  var DATAH_RULES = [["⚡ BTC escrow (coming — not live)","⚡ BTC escrow (live)"]];
  // earlier revision: every static escrow surface has exactly two deterministic
  // renderings. The shipped HTML carries the LIVE rendering (correct for the
  // static page and for btc_live); applyEscrowWording() swaps each surface to
  // its fail-closed rendering whenever the server has not said btc_live, and
  // swaps it back when it has. A failed /api/config is fail-closed too.
  var ESCROW_SURFACES = {
    "pay-option": {
      live: "⚡ BTC escrow — live (hold invoice)",
      notLive: "⚡ BTC escrow — not live (Net-30 USD settles directly)"
    },
    "post-hint": {
      live: "BTC escrow is live: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision. Posting, searching and booking are free; Net-30 USD settles directly between poster and carrier.",
      notLive: "BTC escrow is not live on this board. Posting, searching and booking are free; Net-30 USD settles directly between poster and carrier."
    },
    "how-h2": { live: "BTC escrow — live", notLive: "BTC escrow — not live" },
    "how-lead": {
      html: true,
      live: "<strong>BTC escrow is live.</strong> Funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.",
      notLive: "<strong>BTC escrow is not live.</strong> Net-30 USD settles directly between poster and carrier; the operator holds no freight funds."
    },
    "how-body": {
      live: "Fund a hold invoice from the Ads & Pay panel. The money is locked, not received; after delivery is confirmed, a named person records a release or refund decision before anything can move.",
      notLive: "When escrow is live, a hold invoice is funded from the Ads & Pay panel; the money is locked, not received, and a named person records a release or refund decision before anything can move. It is not available on this board yet."
    },
    "faq-answer": {
      live: "Yes — the board is live and free to post, search and book; paid ads are billed in Bitcoin or Lightning. BTC escrow is live too: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.",
      notLive: "Yes — the board is live and free to post, search and book; paid ads are billed in Bitcoin or Lightning. BTC escrow is not live on this board; Net-30 USD settles directly between poster and carrier."
    },
    "footer": {
      live: "TLC Loads is live: free post/search/book. BTC escrow is live: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision. Today's rules: free to post, search and book; any operator dispatch fee is separate and is not promised here; escrow carries no separate fee; Net-30 USD settles directly between poster and carrier.",
      notLive: "TLC Loads is live: free post/search/book. BTC escrow is not live on this board: Net-30 USD settles directly between poster and carrier. Today's rules: free to post, search and book; any operator dispatch fee is separate and is not promised here; Net-30 USD settles directly between poster and carrier."
    }
  };
  // Fail-closed safety net for any live wording that arrives from cached HTML,
  // a stale snapshot, or a third-party string the surface map does not own.
  // Longest/most specific pairs come first so a short pair cannot pre-empt them.
  var LIVE_TO_SAFE = [
    ["BTC escrow is live: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.", "BTC escrow is not live on this board. Net-30 USD settles directly between poster and carrier."],
    ["BTC escrow is live too: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.", "BTC escrow is not live on this board; Net-30 USD settles directly between poster and carrier."],
    ["Funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.", "Net-30 USD settles directly between poster and carrier."],
    ["funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.", "BTC escrow is not live on this board"],
    ["Funds are held by the LND node and released or refunded only after a named human decision.", "Net-30 USD settles directly between poster and carrier."],
    ["funds are held by the LND node and released or refunded only after a named human decision.", "Net-30 USD settles directly between poster and carrier."],
    ["funds are held by the LND node", "BTC escrow is not live on this board"],
    ["⚡ BTC escrow — live (hold invoice)", "⚡ BTC escrow — not live (Net-30 USD settles directly)"],
    ["BTC escrow — live (hold invoice)", "BTC escrow — not live"],
    ["BTC escrow — live", "BTC escrow — not live"],
    ["₿ Escrow — live", "₿ Escrow — not live"],
    ["BTC escrow is live", "BTC escrow is not live"]
  ];
  function rewriteEscrowTextNodes(pairs) {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
    var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    for (var ni = 0; ni < nodes.length; ni++) {
      var n = nodes[ni];
      if (n.parentNode && (n.parentNode.nodeName === "SCRIPT" || n.parentNode.nodeName === "STYLE")) continue;
      var v = n.nodeValue;
      for (var ri = 0; ri < pairs.length; ri++) {
        if (v.indexOf(pairs[ri][0]) >= 0) v = v.split(pairs[ri][0]).join(pairs[ri][1]);
      }
      if (v !== n.nodeValue) n.nodeValue = v;
    }
  }
  function applyEscrowWording() {
    var liveCopy = window.__ESCROW_COPY_STATE === "btc_live" && window.__EL_ACTIVE === true;
    document.body.dataset.escrow = liveCopy ? "live" : "coming";
    // earlier revision: deterministic two-way swap on every declared static surface.
    var surfaces = document.querySelectorAll("[data-escrow-surface]");
    for (var si = 0; si < surfaces.length; si++) {
      var el = surfaces[si];
      var entry = ESCROW_SURFACES[el.getAttribute("data-escrow-surface")];
      if (!entry) continue;
      var want = liveCopy ? entry.live : entry.notLive;
      if (entry.html) {
        if (el.innerHTML !== want) el.innerHTML = want;
      } else if (el.textContent !== want) {
        el.textContent = want;
      }
    }
    // Payment-path selector: BTC escrow is selectable only when the server says live.
    var payEsc = document.querySelector('#fPay option[value="btc"]');
    if (payEsc) {
      payEsc.disabled = !liveCopy;
      var optLabel = liveCopy ? ESCROW_SURFACES["pay-option"].live : ESCROW_SURFACES["pay-option"].notLive;
      if (payEsc.textContent !== optLabel) payEsc.textContent = optLabel;
    }
    if (!liveCopy) {
      // FAIL-CLOSED: no live escrow wording may survive anywhere, and the live
      // escrow panel must stay empty. Also covers cached HTML and re-renders.
      rewriteEscrowTextNodes(LIVE_TO_SAFE);
      var mountOff = document.getElementById("escrowLiveMount");
      if (mountOff) mountOff.innerHTML = "";
      var escBtnOff = document.querySelector('[data-mode="escrow"]');
      if (escBtnOff) escBtnOff.style.display = "none";
      try {
        if (window.render) window.render();
        if (window.applyTerms) window.applyTerms();
        if (window.updateEscrowSummary) window.updateEscrowSummary();
      } catch (e) {}
      return;
    }
    for (var hi = 0; hi < HTML_RULES.length; hi++) {
      var all = document.querySelectorAll("body *");
      for (var k = 0; k < all.length; k++) {
        var el = all[k];
        if (!el.innerHTML || el.innerHTML.indexOf(HTML_RULES[hi][0]) < 0) continue;
        // Rewrite only the INNERMOST element that contains the phrase. Rewriting an
        // ancestor's innerHTML (e.g. <main> or <aside id=escrow>) detaches every node
        // inside it and orphans the one-time listeners attached at startup — including
        // the free-post form's submit handler, so the form fell back to a native GET.
        // Same visible text either way; only the rewrite target changes.
        var nested = false;
        for (var ci = 0; ci < el.children.length; ci++) {
          var ch = el.children[ci];
          if (ch.innerHTML && ch.innerHTML.indexOf(HTML_RULES[hi][0]) >= 0) { nested = true; break; }
        }
        if (nested) continue;
        el.innerHTML = el.innerHTML.split(HTML_RULES[hi][0]).join(HTML_RULES[hi][1]);
        break;
      }
    }
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
    var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    for (var ni = 0; ni < nodes.length; ni++) {
      var n = nodes[ni];
      if (n.parentNode && (n.parentNode.nodeName === "SCRIPT" || n.parentNode.nodeName === "STYLE")) continue;
      var v = n.nodeValue;
      for (var ri = 0; ri < STATIC_RULES.length; ri++) {
        if (v.indexOf(STATIC_RULES[ri][0]) >= 0) v = v.split(STATIC_RULES[ri][0]).join(STATIC_RULES[ri][1]);
      }
      if (v !== n.nodeValue) n.nodeValue = v;
    }
    var dh = document.querySelectorAll("[data-h]");
    for (var di = 0; di < dh.length; di++) {
      for (var dj = 0; dj < DATAH_RULES.length; dj++) {
        if (dh[di].getAttribute("data-h") === DATAH_RULES[dj][0]) dh[di].setAttribute("data-h", DATAH_RULES[dj][1]);
      }
    }
    var escBtn = document.querySelector('[data-mode="escrow"]');
    if (escBtn) escBtn.style.display = "none";
    try {
      if (window.render) window.render();
      if (window.applyTerms) window.applyTerms();
      if (window.updateEscrowSummary) window.updateEscrowSummary();
    } catch (e) {}
  }

  // earlier revision Part C — NEW VISITOR TEXT. Short neutral placeholders only.
  // Every string a visitor can see from this feature is listed here.
  var DEP_TEXT = {
    heading: "Deposit",
    postLabel: "Post",
    choose: "Select post",
    button: "Deposit",
    refresh: "Check deposit",
    initial: "No deposit requested.",
    created: "Deposit invoice created.",
    notPaid: "Deposit invoice not paid.",
    awaiting: "Deposit paid — waiting for on-chain confirmations.",
    paidRule: "A deposit counts as paid at the exact amount due once it has the required on-chain confirmations.",
    refundDue: "Refund due.",
    approved: "Escrow approved.",
    failPrefix: "Not created: ",
    errorPrefix: "Deposit unavailable: "
  };
  function depositPanelHtml() {
    return '<section class="panel" style="margin-top:18px">'
      + '<h2>' + DEP_TEXT.heading + '</h2>'
      + '<div class="row"><div><label for="depositLoad">' + DEP_TEXT.postLabel + '</label>'
      + '<select id="depositLoad"><option value="">' + DEP_TEXT.choose + '</option></select></div></div>'
      + '<div class="cta-row" style="margin:8px 0"><button class="btn btn-btc btn-sm" id="depositCreate" type="button">' + DEP_TEXT.button + '</button>'
      + '<button class="btn btn-ghost btn-sm" id="depositRefresh" type="button">' + DEP_TEXT.refresh + '</button></div>'
      + '<p class="hint">' + DEP_TEXT.paidRule + '</p>'
      + '<p class="hint" id="depositState">' + DEP_TEXT.initial + '</p></section>';
  }
  function fillDepositSelect() {
    var sel = document.getElementById("depositLoad");
    if (!sel) return;
    var keep = sel.value;
    var eligible = (loads || []).filter(function (l) {
      return l.status === "Open" && (!l.depositState || l.depositState === "none" || l.depositState === "refund_due");
    });
    setLoadOptions(sel, DEP_TEXT.choose, eligible);
    sel.value = keep;
  }

  // Live wording exists ONLY in this injected block, and only when the flag is on.
  function mountEscrowLive(cfg) {
    var mount = document.getElementById("escrowLiveMount");
    if (!mount) return;
    if (!cfg.escrowLive) { mount.innerHTML = ""; return; }
    var cb = document.getElementById("fEscrow");
    if (cb) cb.disabled = false;
    var liveCopy = window.__ESCROW_COPY_STATE === "btc_live" && cfg.escrowLive === true && cfg.escrowMock !== true;
    var comingCopy = "BTC escrow is not live on this board.";
    var label = cb ? cb.closest("label") : null;
    if (label) {
      var b = label.querySelector("b");
      if (b) b.textContent = liveCopy ? "⚡ BTC escrow — live (hold invoice)" : comingCopy;
      var sp = label.querySelectorAll("span");
      if (sp.length > 1) sp[sp.length - 1].textContent = liveCopy ? "Funds are held by the LND node and released or refunded only after a named human decision." : comingCopy;
    }
    mount.innerHTML = '<section class="panel" style="margin-top:18px">'
      + '<h2>' + (liveCopy ? "BTC escrow — live" : comingCopy) + '</h2>'
      + '<p class="sub">' + (liveCopy ? "Fund a hold invoice. Funds are held by the LND node, not by the operator; the money is locked, not received. After delivery is confirmed, a named person records a release or refund decision before anything can move." : comingCopy) + '</p>'
      + (cfg.escrowMock ? '<p class="hint" style="background:var(--amber-bg);color:var(--amber-ink);padding:10px 12px;border-radius:10px"><strong>LOCAL MOCK NODE</strong> — no real money, no real node.</p>' : '')
      + '<div class="row"><div><label for="escrowSats">Amount in sats</label><input id="escrowSats" type="number" min="100" step="100" placeholder="e.g. 160000"></div><div><label for="escrowLoad">Load</label><select id="escrowLoad"><option value="">No load selected</option></select></div></div>'
      + '<button class="btn btn-btc" id="escrowCreate" type="button">Create hold invoice</button>'
      + '<div id="escrowResult" style="display:none;margin-top:12px"><p class="hint" id="escrowState">State: —</p><div id="escrowQr"></div><button class="btn btn-ghost btn-sm" id="escrowRefresh" type="button">Check status</button></div>'
      + '<p class="hint" id="escrowAdminMsg"></p></section>'
      + depositPanelHtml();
    fillDepositSelect();
    var sel = document.getElementById("escrowLoad");
    if (sel) {
      var approvedLoads = (loads || []).filter(function (l) { return l.escrowApproved; });
      setLoadOptions(sel, "No approved load selected", approvedLoads);
    }
  }

  async function escrowApi(path, body, useSecret) {
    var payload = { ...(body || {}) };
    if (useSecret) payload.secret = (document.getElementById("escrowSecret") || {}).value || "";
    var r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    return { status: r.status, body: await r.json() };
  }

  async function createEscrow() {
    var out = document.getElementById("escrowAdminMsg");
    var sats = Number(document.getElementById("escrowSats").value);
    var loadId = document.getElementById("escrowLoad").value || null;
    try {
      var r = await escrowApi("/api/escrow/create", { amountSats: sats, loadId: loadId }, false);
      if (!r.body.ok) { out.textContent = "Not created: " + r.body.error; return; }
      window.__escrowId = r.body.id;
      document.getElementById("escrowResult").style.display = "block";
      document.getElementById("escrowState").textContent = "State: " + r.body.state + (r.body.mock ? " (local mock node)" : "");
      document.getElementById("escrowQr").textContent = r.body.bolt11 || "";
      out.textContent = "Hold invoice created: " + r.body.id + ". Do not pay until the board shows the funded state.";
    } catch (e) { out.textContent = "Escrow unavailable: " + e.message; }
  }

  async function refreshEscrow() {
    if (!window.__escrowId) return;
    var r = await fetch("/api/escrow/status/" + encodeURIComponent(window.__escrowId));
    var j = await r.json();
    document.getElementById("escrowState").textContent = "State: " + j.state + (j.lndState ? " · node: " + j.lndState : "") + (j.approver ? " · approver: " + j.approver : "");
  }

  async function loadPrice() {
    // earlier revision bug 3: applyEscrowWording() may replace an ancestor's innerHTML
    // while this fetch is in flight, orphaning a #btcRate reference captured
    // before the await. Re-query at WRITE time so the live node is updated.
    try {
      var r = await fetch("/api/btc/price");
      var j = await r.json();
      if (!j.ok) throw new Error(j.error || "price unavailable");
      priceInfo = j;
      var out = document.getElementById("btcRate");
      if (out) out.textContent = "Rate: $" + j.usdPerBtc.toLocaleString() + " per BTC · as of " +
        new Date(j.asOf).toLocaleString() + " · source: " + j.source;
    } catch (e) {
      priceInfo = null;
      var out = document.getElementById("btcRate");
      if (out) out.textContent = "Rate unavailable (" + e.message + ") — enter the amount in sats instead, or try again.";
    }
  }

  function satsFor(usd) {
    if (!priceInfo || !priceInfo.usdPerBtc) return null;
    return Math.round((Number(usd) / priceInfo.usdPerBtc) * 100000000);
  }

  function statusText(j) {
    if (j.status === "confirmed") return "Confirmed — settlement recorded in the D1 ledger." + (j.txid ? " TX: " + j.txid : "");
    if (j.status === "paid") return "Paid — waiting for the required confirmations." + (j.confirmations ? " (" + j.confirmations + " seen)" : "");
    if (j.seenInMempool) return "Seen in the mempool, not yet confirmed. Nothing is final until the required confirmations land.";
    if (j.status === "expired") return "Expired — no payment was detected before the deadline. Create a new invoice; do not pay the old one.";
    if (j.status === "pending") return "Pending — waiting for payment.";
    return "Status unknown — check again.";
  }

  async function refreshStatus() {
    if (!currentInvoice) return;
    try {
      var r = await fetch("/api/btc/status/" + encodeURIComponent(currentInvoice.id));
      var j = await r.json();
      var el = document.getElementById("btcStatus");
      if (!j.ok) { el.textContent = "Status check failed: " + j.error; return; }
      el.textContent = "Status: " + statusText(j);
      if (j.status === "paid" || j.status === "confirmed" || j.status === "expired") stopTimers();
    } catch (e) {
      document.getElementById("btcStatus").textContent = "Status check failed — " + e.message;
    }
  }

  function stopTimers() {
    if (pollTimer) clearInterval(pollTimer);
    if (tickTimer) clearInterval(tickTimer);
    pollTimer = tickTimer = null;
  }

  function startTimers() {
    stopTimers();
    pollTimer = setInterval(refreshStatus, 5000);
    tickTimer = setInterval(function () {
      if (!currentInvoice || !currentInvoice.expiresAt) return;
      var left = Date.parse(currentInvoice.expiresAt) - Date.now();
      var exp = document.getElementById("btcExpiry");
      if (left <= 0) {
        exp.textContent = "EXPIRED — this invoice is no longer payable. Create a new one.";
        document.getElementById("btcStatus").textContent = "Status: expired — no payment detected.";
        stopTimers();
      } else {
        exp.textContent = "Expires in " + Math.floor(left / 60000) + "m " + Math.floor((left % 60000) / 1000) + "s.";
      }
    }, 1000);
  }

  async function createInvoice() {
    var usd = Number(document.getElementById("btcUsd").value);
    var body = { memo: "TLC Loads payment", loadId: document.getElementById("btcLoad").value || null, rail: selectedRail };
    if (usd > 0) {
      var sats = satsFor(usd);
      if (!sats) { document.getElementById("btcRate").textContent = "Enter an amount in sats, or wait for the rate to load."; return; }
      body.amountSats = sats;
    }
    var btn = document.getElementById("btcCreate");
    btn.disabled = true;
    try {
      var r = await fetch("/api/btc/invoice", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      var j = await r.json();
      if (!j.ok) throw new Error(j.error || "invoice creation failed");
      currentInvoice = j;
      document.getElementById("btcResult").style.display = "block";
      // earlier revision bug 2: a BTCPay invoice returns its CHECKOUT LINK in address,
      // so the old (!!address && !bolt11) heuristic mislabelled it On-chain (L1).
      // The rail is decided by the request, not by which field the provider used.
      var onchain = j.rail === "onchain";
      document.getElementById("btcAmount").textContent = "Amount: " + j.amountSats.toLocaleString() + " sats · rail: " + (onchain ? "On-chain (L1)" : "Lightning") + " · provider: " + j.provider +
        (j.demo ? " · DEMONSTRATION (no money moves)" : "") +
        (j.price ? " · price at creation $" + j.price.usdPerBtc.toLocaleString() + " (" + j.price.asOf + ")" : "");
      var ocNote = document.getElementById("btcOnchainNote");
      if (ocNote) ocNote.style.display = (onchain && j.demo) ? "block" : "none";
      var payable = j.bolt11 || j.uri || j.address || j.hash || "";
      document.getElementById("btcInvoice").value = payable;
      renderQr(payable);
      document.getElementById("btcStatus").textContent = "Status: pending — invoice created, waiting for payment.";
      document.getElementById("btcExpiry").textContent = j.expiresAt ? "Expires " + new Date(j.expiresAt).toLocaleString() : "";
      startTimers();
      if (j.demo) document.getElementById("btcDemoNote").style.display = "block";
    } catch (e) {
      document.getElementById("btcRate").textContent = "Invoice failed: " + e.message;
    } finally { btn.disabled = false; }
  }

  // earlier revision: the deposit invoice is shown through the EXISTING pay panel.
  function showDepositInvoice(j) {
    currentInvoice = j;
    var res = document.getElementById("btcResult");
    if (res) res.style.display = "block";
    // earlier revision bug 2 (deposit panel): rail comes from the request, not address.
    var onchain = j.rail === "onchain";
    document.getElementById("btcAmount").textContent = "Amount: " + j.amountSats.toLocaleString() + " sats · rail: " + (onchain ? "On-chain (L1)" : "Lightning") + " · provider: " + j.provider +
      (j.demo ? " · DEMONSTRATION (no money moves)" : "") +
      (j.price ? " · price at creation $" + j.price.usdPerBtc.toLocaleString() + " (" + j.price.asOf + ")" : "");
    var ocNote = document.getElementById("btcOnchainNote");
    if (ocNote) ocNote.style.display = (onchain && j.demo) ? "block" : "none";
    var payable = j.bolt11 || j.uri || j.address || j.hash || "";
    document.getElementById("btcInvoice").value = payable;
    renderQr(payable);
    document.getElementById("btcStatus").textContent = "Status: pending — invoice created, waiting for payment.";
    document.getElementById("btcExpiry").textContent = j.expiresAt ? "Expires " + new Date(j.expiresAt).toLocaleString() : "";
    startTimers();
  }

  async function createDeposit() {
    var out = document.getElementById("depositState");
    var loadId = (document.getElementById("depositLoad") || {}).value || null;
    if (!loadId) { out.textContent = DEP_TEXT.failPrefix + DEP_TEXT.choose; return; }
    var btn = document.getElementById("depositCreate");
    btn.disabled = true;
    try {
      var r = await fetch("/api/deposit/create", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ loadId: loadId })
      });
      var j = await r.json();
      if (!j.ok) { out.textContent = DEP_TEXT.failPrefix + j.error; return; }
      window.__depositId = j.id;
      out.textContent = DEP_TEXT.created;
      showDepositInvoice(j);
    } catch (e) { out.textContent = DEP_TEXT.errorPrefix + e.message; }
    finally { btn.disabled = false; }
  }

  function depositStateText(s) {
    if (s === "unpaid") return DEP_TEXT.notPaid;
    if (s === "awaiting_review") return DEP_TEXT.awaiting;
    if (s === "refund_due") return DEP_TEXT.refundDue;
    if (s === "approved" || s === "escrow_opened") return DEP_TEXT.approved;
    return DEP_TEXT.initial;
  }

  async function refreshDeposit() {
    if (!window.__depositId) return;
    var out = document.getElementById("depositState");
    try {
      var r = await fetch("/api/deposit/status/" + encodeURIComponent(window.__depositId));
      var j = await r.json();
      out.textContent = j.ok ? depositStateText(j.state) : (DEP_TEXT.errorPrefix + j.error);
    } catch (e) { out.textContent = DEP_TEXT.errorPrefix + e.message; }
  }

  document.addEventListener("click", async function (e) {
    // earlier revision — ad checkout form toggle + submit (email button stays as-is).
    if (e.target.closest("#adPayBtn")) {
      var pb = document.getElementById("adPayBox");
      if (pb) pb.style.display = (pb.style.display === "none") ? "block" : "none";
      return;
    }
    // earlier revision A2: card button opens THIS placement's link in a new tab.
    if (e.target.closest("#usdPayBtn")) {
      var url = (window.__usdPayLinks || {})[currentPlacement()];
      if (url) { e.preventDefault(); window.open(url, "_blank", "noopener"); }
      return;
    }
    if (e.target.closest("#adPaySubmit")) { await submitAdOrder(); return; }
    var rep = e.target.closest("[data-report]");
    if (rep) {
      var reason = window.prompt("Why should this post be reviewed? (optional)") || "";
      try {
        var r = await fetch("/api/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ loadId: rep.getAttribute("data-report"), reason: reason }) });
        var j = await r.json();
        window.alert(j.ok ? "Report queued for review. Thank you." : ("Report failed: " + j.error));
      } catch (err) { window.alert("Report could not be sent: " + err.message); }
      return;
    }
    if (e.target.closest("#railLightning")) { setRail("lightning"); return; }
    if (e.target.closest("#railOnchain")) { setRail("onchain"); return; }
    if (e.target.closest("#btcCreate")) { await createInvoice(); return; }
    if (e.target.closest("#btcRefresh")) { await refreshStatus(); return; }
    if (e.target.closest("#escrowCreate")) { await createEscrow(); return; }
    if (e.target.closest("#escrowRefresh")) { await refreshEscrow(); return; }
    if (e.target.closest("#depositCreate")) { await createDeposit(); return; }
    if (e.target.closest("#depositRefresh")) { await refreshDeposit(); return; }
    if (e.target.closest("#btcCopy")) {
      var ta = document.getElementById("btcInvoice");
      try { await navigator.clipboard.writeText(ta.value); window.alert("Payment text copied."); }
      catch (err) { ta.select(); window.alert("Press Ctrl/Cmd+C to copy the selected text."); }
    }
  });

  window.loadSharedPosts = loadSharedPosts;
  document.addEventListener("DOMContentLoaded", start);
  document.addEventListener("DOMContentLoaded", hookBoardRender);
  if (document.readyState !== "loading") start();
})();
