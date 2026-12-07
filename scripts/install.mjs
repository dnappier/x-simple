import { mkdir, writeFile, readFile, access, chmod, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = homedir();
const data = process.env.XDG_DATA_HOME ?? path.join(home, '.local/share');
const bin = path.join(home, '.local/bin');
const electron = path.join(root, 'node_modules/electron/dist/electron');
await access(electron);
await mkdir(bin, { recursive: true });
await mkdir(path.join(data, 'applications'), { recursive: true });
await mkdir(path.join(data, 'icons/hicolor/scalable/apps'), { recursive: true });
const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
const launcher = path.join(bin, 'x-simple');
const desktop = path.join(data, 'applications/x-simple.desktop');
const icon = path.join(data, 'icons/hicolor/scalable/apps/x-simple.svg');

async function installOwned(file, contents, mode) {
  let existing;
  try {
    existing = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (
    existing &&
    !existing.includes('Installed by X-simple') &&
    !existing.includes('Installed by Following') &&
    existing !== contents
  ) {
    throw new Error(`Refusing to replace an existing unrelated file: ${file}`);
  }
  await writeFile(file, contents, { mode });
  if (mode) await chmod(file, mode);
}

await installOwned(
  launcher,
  `#!/bin/sh\n# Installed by X-simple\nexec ${shellQuote(electron)} ${shellQuote(root)} "$@"\n`,
  0o755,
);
// Desktop Exec has different escaping rules from a shell.
const desktopQuote = value => `"${value.replace(/([\\\`"$])/g, '\\$1').replaceAll('%', '%%')}"`;
await installOwned(
  desktop,
  `[Desktop Entry]
# Installed by X-simple
Type=Application
Name=X-simple
Comment=Your X Following feed, newest first
Exec=${desktopQuote(launcher)}
Icon=x-simple
Terminal=false
Categories=Network;News;
Keywords=X;Twitter;Following;Reader;X-simple;
StartupNotify=true
StartupWMClass=x-simple
`,
  0o644,
);
await installOwned(icon, await readFile(path.join(root, 'assets/following.svg'), 'utf8'), 0o644);

// Migrate only desktop entries installed by this app, without leaving duplicates.
const legacyDesktop = path.join(data, 'applications/following.desktop');
const legacyLauncher = path.join(bin, 'following');
try {
  const legacy = await readFile(legacyDesktop, 'utf8');
  if (
    legacy.includes('# Installed by Following') &&
    legacy.includes(`Exec=${desktopQuote(legacyLauncher)}`)
  ) {
    await unlink(legacyDesktop);
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
// Preserve existing terminal shortcuts when the old command belongs to this app.
try {
  const legacy = await readFile(legacyLauncher, 'utf8');
  if (legacy.includes('# Installed by Following')) {
    await installOwned(
      legacyLauncher,
      `#!/bin/sh\n# Installed by X-simple\nexec ${shellQuote(launcher)} "$@"\n`,
      0o755,
    );
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
console.log(`Installed ${desktop}\nLaunch from Omarchy’s app menu, or run ${launcher}`);
