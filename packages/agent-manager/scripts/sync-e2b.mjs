import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { satisfies } from 'compare-versions';

// Keep the SDK next to the compiled code. npm must only resolve its runtime
// dependencies through the application's manifest, including on upgrades.
const source = new URL('../node_modules/e2b/', import.meta.url);
const target = new URL('../dist/node_modules/e2b/', import.meta.url);
const app = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const sdk = JSON.parse(readFileSync(new URL('package.json', source), 'utf8'));

for (const [name, range] of Object.entries(sdk.dependencies)) {
  const pin = app.dependencies[name];
  if (!pin || (app.overrides.e2b[name] !== `$${name}` && !satisfies(pin, range))) {
    throw new Error(`Review the Agent Manager dependency for e2b's ${name}@${range}`);
  }
  sdk.dependencies[name] = pin;
}

mkdirSync(target, { recursive: true });
for (const entry of ['dist', 'LICENSE']) {
  cpSync(new URL(entry, source), new URL(entry, target), { recursive: true });
}
writeFileSync(new URL('package.json', target), `${JSON.stringify(sdk, null, 2)}\n`);
