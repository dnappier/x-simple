// Loaded synchronously in the head so the saved palette applies before paint.
(() => {
  const themes = [
    { id: 'forest', name: 'Forest', description: 'Moss green · the original' },
    { id: 'midnight', name: 'Midnight', description: 'Deep blue · cool cyan' },
    { id: 'mocha', name: 'Catppuccin Mocha', description: 'Soft charcoal · lavender' },
    { id: 'nord', name: 'Nord', description: 'Arctic slate · frost blue' },
    { id: 'oled', name: 'OLED', description: 'True black · soft white' },
  ];
  const storageKey = 'following.theme';
  let selected = 'forest';
  try {
    const saved = localStorage.getItem(storageKey);
    if (themes.some(theme => theme.id === saved)) selected = saved;
  } catch {
    // The picker still works when local storage is unavailable.
  }
  document.documentElement.dataset.theme = selected;

  window.addEventListener('DOMContentLoaded', () => {
    const dialog = document.querySelector('#theme-dialog');
    const button = document.querySelector('#themes');
    const options = document.querySelector('#theme-options');
    const status = document.querySelector('#theme-status');
    function updateButton() {
      const theme = themes.find(theme => theme.id === selected);
      button.title = `Choose a dark theme · ${theme.name}`;
    }
    for (const theme of themes) {
      const label = document.createElement('label');
      label.className = 'theme-option';
      const preview = document.createElement('span');
      preview.className = 'theme-preview';
      preview.dataset.theme = theme.id;
      preview.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 3; i++) preview.append(document.createElement('span'));
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'theme';
      radio.value = theme.id;
      radio.checked = theme.id === selected;
      radio.setAttribute('aria-labelledby', `theme-name-${theme.id}`);
      radio.setAttribute('aria-describedby', `theme-description-${theme.id}`);
      const copy = document.createElement('span');
      const name = document.createElement('strong');
      name.id = `theme-name-${theme.id}`;
      name.textContent = theme.name;
      const description = document.createElement('small');
      description.id = `theme-description-${theme.id}`;
      description.textContent = theme.description;
      copy.append(name, description);
      label.append(preview, radio, copy);
      options.append(label);
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        selected = theme.id;
        document.documentElement.dataset.theme = selected;
        updateButton();
        try {
          localStorage.setItem(storageKey, selected);
          status.textContent = `${theme.name} applied. Saved on this device.`;
        } catch {
          status.textContent = `${theme.name} applied for this session. Could not save the preference.`;
        }
      });
    }
    updateButton();
    button.addEventListener('click', () => {
      dialog.showModal();
      options.querySelector('input:checked').focus();
    });
    document.querySelector('#close-themes').addEventListener('click', () => dialog.close());
  });
})();
