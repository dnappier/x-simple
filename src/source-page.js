// Retry one failed native request only when the reader's user asks to refresh.
// Reloading X can repeat its aborted startup requests without recovering them.
export function retryTimelineScript(path) {
  return `(${retryTimeline.toString()})(${JSON.stringify(path)})`;
}

function retryTimeline(expectedPath) {
  if (
    !['x.com', 'twitter.com'].includes(location.hostname) ||
    location.pathname.toLowerCase().replace(/\/$/, '') !== expectedPath.toLowerCase()
  )
    return false;
  if (expectedPath === '/home') {
    const tab = document.querySelector('[role="tab"][aria-selected="true"]');
    if (tab?.textContent.trim().toLowerCase() !== 'following') return false;
  }
  const column = document.querySelector('[data-testid="primaryColumn"]');
  const buttons = [...(column?.querySelectorAll('button, [role="button"]') ?? [])].filter(
    button =>
      button.textContent.trim() === 'Retry' &&
      !button.disabled &&
      button.getAttribute('aria-disabled') !== 'true' &&
      button.getClientRects().length,
  );
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return true;
}
