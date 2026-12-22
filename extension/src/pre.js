// Runs in the WhatsApp Web page (MAIN world) just before wa-js, which reads this config on load.
// wa-js reports usage and errors to its authors' Google Analytics by default: keep it off.
// Do not wrap console here: every WhatsApp log would then be listed as an error of this extension.
window.WPPConfig = { ...window.WPPConfig, disableGoogleAnalytics: true };
