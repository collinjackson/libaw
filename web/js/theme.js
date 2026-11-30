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
})();
