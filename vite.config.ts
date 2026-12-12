import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const configDir = dirname(fileURLToPath(import.meta.url));

function readAppVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve(configDir, 'package.json'), 'utf8')) as {
      version?: unknown;
    };
    return typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function readGitDate(): string | null {
  try {
    const out = execSync('git log -1 --format=%cs', {
      cwd: configDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
    __APP_GIT_DATE__: JSON.stringify(readGitDate()),
  },
  build: {
    target: 'esnext',
  },
});
