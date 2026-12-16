const CSS = `
:root{--air:light-dark(#5b4fc4,#a89cff)}
.air-route{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto minmax(0,1fr);gap:2px 8px;align-items:baseline;padding:4px 10px}
.air-route b{font-size:18px;letter-spacing:.04em}
.air-route span{color:var(--mute);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.air-route i{font-style:normal;color:var(--mute);font-weight:700}
.air-route.muted{display:block;color:var(--mute);font-size:13px}
.air-leg{display:flex;flex-wrap:wrap;gap:4px 10px;padding:2px 10px;font-size:11px;color:var(--mute)}
.air-leg span{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.air-leg i{width:14px;height:3px;border-radius:2px;display:inline-block}
.air-demo{margin:0;padding:2px 10px;font-size:12px;color:var(--amber,#ff9f0a)}
.air-warn{color:var(--amber,#ff9f0a);font-size:12px;margin-left:4px}
.air-tabs{display:flex;gap:2px;background:var(--panel);padding:2px;border-radius:6px;box-shadow:0 0 0 1px var(--line)}
.air-tabs button{border:0;background:none;border-radius:4px;min-height:28px;padding:0 12px;color:var(--mute);font-weight:500;font-size:13px;white-space:nowrap}
.air-tabs button[aria-pressed=true]{background:var(--acc);color:var(--on,#fff)}
.air-fids li{cursor:pointer}
.air-fids li:hover{background:var(--chip)}
.air-fids li time small{display:block;text-align:right}
.air-st{display:block;font-size:11px;font-weight:400;color:var(--mute)}
.air-st.good{color:var(--green,#30d158)}.air-st.warn{color:var(--amber,#ff9f0a)}.air-st.bad{color:var(--red,#ff453a)}
.air-search{right:68px;top:12px;width:320px;max-width:calc(100% - 92px);max-height:60vh;display:flex;flex-direction:column;overflow:hidden;z-index:5;padding:6px;gap:6px}
.air-search[hidden]{display:none}
.air-search input{margin:0;padding:0 12px;min-height:36px;border:0;border-radius:10px;background:var(--chip);color:var(--ink);font:inherit;font-size:14px}
.air-search .list li{cursor:pointer}
.air-search .list li:hover{background:var(--chip)}
`;

export function injectStyles(): void {
  if (document.getElementById('airspace-css')) return;
  const el = document.createElement('style');
  el.id = 'airspace-css';
  el.textContent = CSS;
  document.head.appendChild(el);
}
