// The viewer's theme (replay.html, reel.html): its chrome (tile tips, menus, damage boxes, the
// header and controls, a reel's captions) light or dark. The map, sprites and army colours stay.
//   ?theme=light|dark|auto   auto (the default) follows the system's prefers-color-scheme; with
//                            capture=1 the default is dark, so recorded videos keep their look
// A host page switches it without a reload: iframe.contentWindow.postMessage({type: 'libaw-theme', theme}, '*').
// A classic script (not a module), loaded in <head> so the first paint is already in the theme.
(() => {
  const set = (t) => {
    const root = document.documentElement;
    if (t === 'light' || t === 'dark') root.dataset.theme = t;
    else if (t === 'auto') delete root.dataset.theme;
  };
  const q = new URLSearchParams(location.search);
  set(q.get('theme') || (q.get('capture') ? 'dark' : 'auto'));
  addEventListener('message', (e) => { if (e.data?.type === 'libaw-theme') set(e.data.theme); });
  // Embedded in a host page (replay.html):
  //   ?embed=1   only the board, filling the frame: no header, controls, timeline or Fit (style.css's
  //              html.embed), set here before the body is parsed so none of them ever shows
  //   &bg=COLOR  the frame's background, any CSS color (#0b0d11, rgb(...), a name); a host switches
  //              it in place with postMessage({type: 'libaw-bg', bg})
  //   &power=0   no CO power banner over the board
  const root = document.documentElement;
  if (q.get('embed') === '1') root.classList.add('embed');
  if (q.get('power') === '0') root.classList.add('no-power');
  const bg = (c) => { if (typeof c === 'string' && c.length < 64 && globalThis.CSS?.supports?.('color', c)) root.style.setProperty('--embed-bg', c); };
  bg(q.get('bg'));
  addEventListener('message', (e) => { if (e.data?.type === 'libaw-bg') bg(e.data.bg); });
})();
