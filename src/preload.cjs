const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('following', {
  state: () => ipcRenderer.invoke('reader:state'),
  refresh: () => ipcRenderer.invoke('reader:refresh'),
  older: () => ipcRenderer.invoke('reader:older'),
  profile: handle => ipcRenderer.invoke('reader:profile', handle),
  home: () => ipcRenderer.invoke('reader:home'),
  setFollowing: (id, wanted) => ipcRenderer.invoke('reader:set-following', id, wanted),
  signIn: () => ipcRenderer.invoke('reader:sign-in'),
  signOut: () => ipcRenderer.invoke('reader:sign-out'),
  open: url => ipcRenderer.invoke('reader:open', url),
  subscribe: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('reader:update', listener);
    return () => ipcRenderer.removeListener('reader:update', listener);
  },
});
