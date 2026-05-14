// Minimal service worker — required for PWA install prompt
// NO caching — all requests go straight to network
self.addEventListener('fetch', () => {
  // Let the browser handle all requests normally (no cache)
});
