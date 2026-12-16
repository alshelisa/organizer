// Stage 4: a working production HTTPS origin is intentionally unset until free hosting is approved and verified.
// For isolated local tests only, the API shares the same loopback origin.
window.OrganizerAccountConfig = Object.freeze({
  serverOrigin: "https://my-organizer-private-sync.firebaseapp.com",
  deviceName: location.pathname.startsWith('/desktop/') || location.pathname.includes('/desktop/') ? 'ПК' : 'iPhone'
});
