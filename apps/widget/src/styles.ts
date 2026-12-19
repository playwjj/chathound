export const css = `
:host{all:initial}
*{box-sizing:border-box}
.r{--b:#2563eb;--bt:#fff;--bg:#fff;--fg:#1f2328;--mu:#6b7280;--sf:#f1f3f5;--bd:#e3e6ea;--er:#d93036;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;color:var(--fg);-webkit-font-smoothing:antialiased}
@media (prefers-color-scheme:dark){.r{--bg:#1b1e23;--fg:#e8eaed;--mu:#9aa0a6;--sf:#2a2f36;--bd:#373c44;--er:#ff6b6b}}
.ic{display:inline-flex}
.ic svg{width:100%;height:100%}
button{font:inherit;color:inherit}
.l{position:fixed;bottom:20px;right:20px;width:56px;height:56px;border-radius:50%;border:0;padding:16px;background:var(--b);color:var(--bt);cursor:pointer;box-shadow:0 4px 18px rgba(0,0,0,.22);z-index:2147483000;transition:transform .15s}
.l:hover{transform:scale(1.06)}
.l .ic{width:24px;height:24px}
.left .l,.left .p{right:auto;left:20px}
.bd{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--er);color:#fff;font-size:12px;font-weight:600;line-height:20px;text-align:center}
[hidden]{display:none!important}
.p{position:fixed;bottom:88px;right:20px;width:376px;height:min(620px,calc(100vh - 108px));background:var(--bg);border-radius:16px;box-shadow:0 10px 40px rgba(0,0,0,.25);display:flex;flex-direction:column;overflow:hidden;z-index:2147483000}
.hd{background:var(--b);color:var(--bt);padding:14px 12px 14px 18px;display:flex;align-items:center;gap:10px}
.ti{flex:1;min-width:0}
.hd h2{margin:0;font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.st{font-size:12px;opacity:.9;display:flex;align-items:center;gap:6px;margin-top:2px}
.dt{width:8px;height:8px;border-radius:50%;background:#a1a7b0;flex:none}
.on .dt{background:#34c46e}
.x{background:none;border:0;cursor:pointer;width:34px;height:34px;padding:7px;border-radius:8px}
.x:hover{background:rgba(127,127,127,.22)}
.x:focus-visible{outline:2px solid currentColor}
.ls{flex:1;overflow-y:auto;padding:16px 14px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain}
.m{max-width:82%;display:flex;flex-direction:column;align-items:flex-start}
.m.v{align-self:flex-end;align-items:flex-end}
.who{font-size:11px;color:var(--mu);margin:0 6px 2px}
.bu{padding:8px 12px;border-radius:16px;border-bottom-left-radius:4px;background:var(--sf);white-space:pre-wrap;overflow-wrap:anywhere}
.v .bu{background:var(--b);color:var(--bt);border-radius:16px;border-bottom-right-radius:4px}
.bu a{color:inherit;text-decoration:underline}
.at{display:block;font-size:12px;opacity:.85;margin-top:4px}
.pe .bu{opacity:.6}
.thumb{display:block;max-width:180px;max-height:180px;border-radius:10px;margin-top:6px}
.fl{display:block;margin-top:4px;color:inherit;text-decoration:underline;overflow-wrap:anywhere}
.chips{display:flex;flex-wrap:wrap;gap:4px;padding:0 10px}
.chip{font-size:12px;background:var(--sf);border-radius:10px;padding:3px 8px;display:inline-flex;gap:6px;align-items:center;max-width:100%}
.chip button{border:0;background:none;cursor:pointer;padding:0;font-size:14px;line-height:1}
.ab{background:none;border:0;cursor:pointer;color:var(--mu);width:34px;height:34px;padding:7px;flex-shrink:0}
.rate{align-self:stretch;margin:4px 0;padding:10px;border-radius:12px;background:var(--sf);display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center}
.rate .faces{display:flex;gap:6px}
.rate .faces button{font-size:24px;line-height:1;background:none;border:2px solid transparent;border-radius:10px;padding:2px 4px;cursor:pointer;filter:grayscale(.5)}
.rate .faces button:hover,.rate .faces button.on{border-color:var(--b);filter:none}
.rate textarea{width:100%;box-sizing:border-box;min-height:44px;font:inherit;border-radius:8px;border:1px solid var(--bd,#ddd);padding:6px;background:transparent;color:inherit}
.mt{font-size:11px;color:var(--mu);margin:3px 6px 0}
.mt.e{color:var(--er)}
.lk{background:none;border:0;padding:0;cursor:pointer;text-decoration:underline;color:inherit;font-size:inherit}
.f{border-top:1px solid var(--bd);padding:8px 14px}
.f .lk{color:var(--mu);font-size:12px;text-align:left}
.fs{display:grid;gap:6px;margin-top:8px}
.fs select{font:inherit;color:var(--fg);background:var(--sf);border:1px solid var(--bd);border-radius:10px;padding:8px 10px;width:100%}
.fs .cb{display:flex;gap:8px;align-items:center;font-size:13px}
.fs .cb input{width:auto;margin:0}
.rf{flex:1;overflow:auto;padding:14px;display:grid;gap:8px;align-content:start}
.rf h3{margin:0;font-size:15px}
.rf label{display:grid;gap:4px;font-size:12px;color:var(--mu)}
.rf select{font:inherit;color:var(--fg);background:var(--sf);border:1px solid var(--bd);border-radius:10px;padding:8px 10px;width:100%}
.rf textarea{height:64px;resize:vertical}
.rf .row{display:flex;gap:8px;justify-content:flex-end}
.btn.sec{background:var(--sf);color:var(--fg)}
.f .ret{margin-left:12px}
.nt{font-size:12px;color:var(--mu);margin:0}
.nt.e{color:var(--er)}
input,textarea{font:inherit;color:var(--fg);background:var(--sf);border:1px solid var(--bd);border-radius:10px;padding:8px 10px;width:100%;outline:none;margin:0}
input:focus,textarea:focus{border-color:var(--b)}
.btn{background:var(--b);color:var(--bt);border:0;border-radius:10px;padding:8px 12px;font-weight:600;cursor:pointer}
.c{display:flex;gap:8px;align-items:flex-end;padding:10px 14px 12px;border-top:1px solid var(--bd)}
textarea{resize:none;height:40px;max-height:120px;display:block}
.sd{width:40px;height:40px;flex:none;border-radius:50%;padding:10px}
.btn:focus-visible,.l:focus-visible,.lk:focus-visible{outline:2px solid var(--b);outline-offset:2px}
.hp{border-top:1px solid var(--bd);padding:10px 14px;display:grid;gap:6px;max-height:45%;overflow:auto}
.hp h3{margin:0;font-size:13px;color:var(--mu);font-weight:600}
.hp ul{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.hp li button{display:block;width:100%;overflow:hidden;text-align:left;background:none;border:0;border-radius:8px;padding:6px 8px;cursor:pointer}
.hp li button:hover,.hp li button:focus-visible{background:var(--sf);outline:none}
.hp li small{display:block;color:var(--mu);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ar{flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:10px}
.ar h3{margin:0;font-size:16px}
.ar .bd2{overflow-wrap:anywhere}
.ar .bd2 h2,.ar .bd2 h3,.ar .bd2 h4{font-size:14px;margin:12px 0 4px}
.ar .bd2 p{margin:0 0 8px}
.ar .bd2 img{max-width:100%;border-radius:8px}
.ar .bd2 pre{background:var(--sf);padding:8px;border-radius:8px;overflow:auto}
.ar .bd2 a{color:var(--b)}
.ar>.lk{align-self:flex-start}
.ar .ask{display:grid;gap:8px;border-top:1px solid var(--bd);padding-top:10px}
.ar .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
@media (max-width:480px){.p,.left .p{inset:0;width:100%;height:100%;border-radius:0}.open .l{display:none}input,textarea{font-size:16px}}
@media (prefers-reduced-motion:reduce){.l{transition:none}}
`;
