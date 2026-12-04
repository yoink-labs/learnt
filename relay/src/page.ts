export const accountPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>learnt · Relay account</title>
<style>
:root{color-scheme:light;--paper:#f5f2e9;--ink:#202922;--muted:#4d5c51;--line:#cbcfc3;--green:#214b39}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
main{width:min(100% - 44px,700px);margin:clamp(48px,10vh,128px) auto}
header{padding-bottom:24px;border-bottom:1px solid var(--line);font:bold 23px Georgia,serif}
h1{font:normal clamp(42px,8vw,66px)/1.05 Georgia,serif;letter-spacing:-.04em;margin:34px 0 13px}
h2{font:normal 28px Georgia,serif;margin:4px 0 12px}p{color:var(--muted);margin:0 0 22px;max-width:54ch}
section{background:#fffdf7;border:1px solid var(--line);padding:clamp(20px,5vw,34px);margin-top:27px;border-radius:12px}
.actions,form,li{display:flex;gap:12px;flex-wrap:wrap;align-items:center}
button,input{font:inherit;min-height:42px;padding:9px 14px;border:1px solid var(--green);border-radius:6px}
input{min-width:0;flex:1;background:#fffdf7;color:var(--ink)}button{cursor:pointer;background:var(--green);color:white}
button:disabled{opacity:.55;cursor:wait}button.secondary{background:transparent;color:var(--green)}
button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #57846c;outline-offset:3px}
ul{padding:0;margin:16px 0 18px;list-style:none}li{border-top:1px solid var(--line);padding:11px 0;justify-content:space-between}
small{color:var(--muted)}[role=status]{min-height:1.55em;margin:16px 0;color:var(--green)}
details{margin-top:20px;color:var(--muted)}summary{cursor:pointer}details p{margin:8px 0}
[hidden]{display:none!important}
</style>
</head>
<body>
<main>
<header>learnt</header>
<h1>Relay account</h1>
<p>Use a passkey to register and manage devices. Your lessons stay in the library on your Mac.</p>
<section id="signin" hidden aria-labelledby="signin-title">
  <h2 id="signin-title">Sign in with a passkey</h2>
  <p>Use a passkey you already created or create one for a new relay account.</p>
  <div class="actions">
    <button id="login" type="button">Sign in</button>
    <button id="register" class="secondary" type="button">Create a passkey</button>
  </div>
</section>
<section id="registry" hidden aria-labelledby="registry-title">
  <h2 id="registry-title">Registered devices</h2>
  <form id="device-form">
    <input id="device-name" aria-label="Device name" placeholder="Device name" maxlength="60" required>
    <button type="submit">Register this browser</button>
  </form>
  <ul id="devices"></ul>
  <details>
    <summary>Connect a Mac or iPhone</summary>
    <p>Generate a single-use setup code for the device. The code expires in five minutes.</p>
    <div class="actions">
      <button id="enroll-host" type="button">Mac setup code</button>
      <button id="enroll-client" type="button">iPhone setup code</button>
    </div>
    <input id="enrollment-code" aria-label="Setup code" readonly hidden>
  </details>
  <button id="logout" class="secondary" type="button">Sign out</button>
  <details>
    <summary>Delete relay account</summary>
    <p>Remove the passkey and device records for this account. Your Mac library stays on your Mac.</p>
    <button id="delete-account" class="secondary" type="button">Delete this account</button>
  </details>
</section>
<p id="status" role="status">Checking relay account…</p>
</main>
<script type="module" src="/account.js"></script>
</body>
</html>`;
