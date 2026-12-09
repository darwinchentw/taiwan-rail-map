// Extra CSS for the airspace parts. Uses the rail map's own variables (--panel, --ink, --mute,
// --line, --chip, --acc) so it follows its light/dark theme automatically.

const CSS = `
:root{--air:light-dark(#5b4fc4,#a89cff)}
.tabs button.s-air{color:var(--air)}
.air-route{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto minmax(0,1fr);gap:2px 8px;align-items:baseline;padding:10px 16px;border-bottom:1px solid var(--line)}
.air-route b{font-size:18px;letter-spacing:.04em}
.air-route span{color:var(--mute);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.air-route i{font-style:normal;color:var(--air);font-weight:700}
.air-route.muted{display:block;color:var(--mute);font-size:13px}
.air-leg{display:flex;flex-wrap:wrap;gap:4px 10px;padding:8px 16px;font-size:11px;color:var(--mute);border-bottom:1px solid var(--line)}
.air-leg span{display:inline-flex;align-items:center;gap:4px}
.air-leg i{width:14px;height:3px;border-radius:2px;display:inline-block}
.air-demo{margin:0;padding:8px 16px;font-size:12px;color:var(--mute)}
.air-warn{color:light-dark(#b45309,#ff9f0a);font-size:12px;margin-left:4px}
.air-tabs{display:flex;gap:4px;background:var(--chip);padding:3px;border-radius:10px}
.air-tabs button{border:0;background:none;border-radius:8px;min-height:32px;padding:0 14px;color:var(--mute);font-weight:500}
.air-tabs button[aria-pressed=true]{background:var(--panel);color:var(--ink);box-shadow:0 1px 3px rgba(0,0,0,.12)}
.air-fids li{cursor:pointer}
.air-fids li time small{display:block;text-align:right}
.air-st{display:block;font-size:11px;font-weight:400;color:var(--mute)}
.air-st.good{color:light-dark(#15803d,#30d158)}.air-st.warn{color:light-dark(#b45309,#ff9f0a)}.air-st.bad{color:light-dark(#b91c1c,#ff453a)}
.air-search{right:68px;top:12px;width:320px;max-width:calc(100% - 92px);max-height:60vh;display:flex;flex-direction:column;overflow:hidden;z-index:5}
.air-search[hidden]{display:none}
.air-search input{margin:10px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--chip);color:var(--ink);font:inherit;font-size:14px}
.air-search .list{padding-top:0}
.air-search .list li{cursor:pointer}
`;

export function injectStyles(): void {
  if (document.getElementById('airspace-css')) return;
  const el = document.createElement('style');
  el.id = 'airspace-css';
  el.textContent = CSS;
  document.head.appendChild(el);
}
