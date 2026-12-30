import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The console's page files live beside this module as plain .html/.css/.js.
 *
 * `nest build` does not copy them, so the compiled server looks in the source
 * tree first and then beside itself — the same cwd/dist fallback
 * `resolvePublicImagesRoot` uses for product photos. The simulator only ever
 * runs from a developer's checkout, so the source tree is always there.
 */
const CANDIDATES = [
  resolve(process.cwd(), 'src', 'simulator', 'public'),
  resolve(__dirname, 'public'),
];

const ALLOWED = new Set(['index.html', 'app.js', 'styles.css']);

export function readSimulatorAsset(name: string): string | null {
  if (!ALLOWED.has(name)) return null;
  for (const dir of CANDIDATES) {
    const file = resolve(dir, name);
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return null;
}
