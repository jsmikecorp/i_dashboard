from pathlib import Path
import sys
ROOT = Path(sys.argv[1])
old = """  updateCountdown();
  setInterval(updateCountdown, 1000);
  loadData();
})();
"""
new = r"""  const GATE_KEY = "evdash_gate_ok";
  const GATE_HASH = "c54fa977f03a4bac80f18a0eea8ebe0faa4931fe9eb59fc69edad6621bed5398";

  async function sha256(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function startDash() {
    document.body.classList.remove("gate-on");
    $("gate").hidden = true;
    updateCountdown();
    setInterval(updateCountdown, 1000);
    loadData();
  }

  async function tryGate() {
    const pw = $("gate-pw").value.trim();
    const msg = $("gate-msg");
    if (!pw) { msg.textContent = "비밀번호를 입력하세요."; return; }
    if (await sha256(pw) !== GATE_HASH) {
      msg.textContent = "비밀번호가 맞지 않습니다.";
      $("gate-pw").select();
      return;
    }
    localStorage.setItem(GATE_KEY, "1");
    $("gate-pw").value = "";
    msg.textContent = "";
    startDash();
  }

  $("gate-go").addEventListener("click", tryGate);
  $("gate-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") tryGate(); });
  $("btn-lock").addEventListener("click", () => {
    localStorage.removeItem(GATE_KEY);
    location.reload();
  });

  if (localStorage.getItem(GATE_KEY) === "1") startDash();
  else {
    document.body.classList.add("gate-on");
    $("gate").hidden = false;
    $("gate-pw").focus();
  }
})();
"""
style = """  <style>
    body.gate-on > :not(#gate) { display: none !important; }
    #gate[hidden] { display: none !important; }
    #gate { min-height: 100vh; background: #f2f4f7; color: #1d2433; font-family: -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif; }
    .gate-bar { background: #1f3a5f; color: #fff; padding: 12px 14px; font-size: 17px; }
    .gate-main { max-width: 480px; margin: 0 auto; padding: 16px 12px; }
    .gate-card { background: #fff; border-radius: 12px; padding: 16px; box-shadow: 0 1px 3px #0001; }
    .gate-card h2 { font-size: 18px; margin: 0 0 10px; }
    #gate-pw { width: 100%; font-size: 17px; padding: 12px; border: 1px solid #c9d0db; border-radius: 8px; min-height: 48px; }
    #gate-pw:focus { outline: 2px solid #2f6fdf; border-color: #2f6fdf; }
    .gate-actions { margin-top: 12px; }
    .gate-primary { width: 100%; min-height: 52px; border: 0; border-radius: 10px; background: #2f6fdf; color: #fff; font-size: 17px; font-weight: 700; cursor: pointer; }
    .gate-warn { color: #b3261e; font-size: 13px; margin-top: 8px; min-height: 18px; }
  </style>
"""
gate = """<div id="gate" class="gate" hidden>
  <header class="gate-bar"><b>\u26a1 \uc804\uae30\ucc28\ucda9\uc804\uae30 \ud604\uc7a5\uc870\uc0ac</b></header>
  <main class="gate-main">
    <section class="gate-card">
      <h2>\ube44\ubc00\ubc88\ud638</h2>
      <input id="gate-pw" type="password" autocomplete="current-password" enterkeyhint="go" placeholder="\uacf5\uc6a9 \ube44\ubc00\ubc88\ud638">
      <div class="gate-actions"><button type="button" id="gate-go" class="gate-primary">\ub4e4\uc5b4\uac00\uae30</button></div>
      <div id="gate-msg" class="gate-warn"></div>
    </section>
  </main>
</div>
"""
app = ROOT / "app.js"
text = app.read_text(encoding="utf-8")
if "GATE_HASH" not in text:
    if old not in text:
        raise SystemExit("app.js tail not found")
    app.write_text(text.replace(old, new, 1), encoding="utf-8")
html_path = ROOT / "index.html"
html = html_path.read_text(encoding="utf-8")
if 'id="gate"' not in html:
    needle = '  <link rel="stylesheet" href="styles.css" />\n'
    if needle not in html:
        raise SystemExit("css link missing")
    html = html.replace(needle, needle + style, 1)
    html = html.replace("<body>\n", "<body>\n" + gate, 1)
    btn = '          <button type="button" id="btn-csv" class="chip chip-sm">CSV \uc800\uc7a5</button>\n'
    if btn not in html:
        raise SystemExit("csv button missing")
    html = html.replace(btn, '          <button type="button" id="btn-lock" class="chip chip-sm">\uc7a0\uae08</button>\n' + btn, 1)
    html_path.write_text(html, encoding="utf-8")
print("gate ready", ROOT)
