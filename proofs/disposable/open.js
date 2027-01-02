// Scrub before any stylesheet, app code or unrelated request.
window.ponyFragment = location.hash || (location.href.endsWith('#') ? '#' : '')
history.replaceState(null, '', location.pathname)
