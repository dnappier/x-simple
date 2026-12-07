const { ipcRenderer } = require('electron');

// Runs in an isolated, sandboxed world. No bridge or credentials are exposed.
let scheduled = false;
let lastState = '';
let attemptedTab = null;
function report(state) {
  if (state !== lastState) {
    lastState = state;
    ipcRenderer.send('source:state', state);
  }
}
function inspect() {
  scheduled = false;
  if (!['x.com', 'twitter.com'].includes(location.hostname)) return;
  if (location.pathname === '/home') {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const following = tabs.find(tab => tab.textContent.trim().toLowerCase() === 'following');
    if (following) {
      if (following.getAttribute('aria-selected') !== 'true') {
        if (attemptedTab !== following) {
          attemptedTab = following;
          following.click();
        }
      } else {
        attemptedTab = null;
        report('following');
      }
    }
  } else if (location.pathname.startsWith('/account/access')) {
    report('verification');
  } else if (
    location.pathname.startsWith('/i/flow/') ||
    document.querySelector('input[autocomplete="username"]') ||
    (location.pathname === '/' &&
      !document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]'))
  ) {
    report('login');
  }
}
window.addEventListener('DOMContentLoaded', () => {
  new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      setTimeout(inspect, 150);
    }
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-selected'],
  });
  inspect();
});
