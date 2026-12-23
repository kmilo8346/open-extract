/**
 * Used by GitHub Actions CI (.github/workflows/deploy.yml) to find which Nx
 * projects changed, read each project's manifest.yaml, and group them by `type`.
 *
 * Writes `by_type=<json>` to $GITHUB_OUTPUT (e.g. {"cron":[...]}).
 * Run locally with:
 *   node tools/get-affected-projects.js --base=main
 *   node tools/get-affected-projects.js --all
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const SUPPORTED_TYPES = new Set(['cron']);

function parseArgs(argv) {
  const args = {
    all: false,
    base: process.env.NX_BASE || '',
    head: process.env.NX_HEAD || '',
  };
  for (const arg of argv) {
    if (arg === '--all') args.all = true;
    else if (arg.startsWith('--base=')) args.base = arg.slice('--base='.length);
    else if (arg.startsWith('--head=')) args.head = arg.slice('--head='.length);
  }
  return args;
}

function runNx(nxArgs) {
  return execFileSync('npx', ['nx', ...nxArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function getAffectedProjects({ all, base, head }) {
  const nxArgs = ['show', 'projects'];
  if (!all) {
    nxArgs.push('--affected');
    if (base) nxArgs.push(`--base=${base}`);
    if (head) nxArgs.push(`--head=${head}`);
  }
  const output = runNx(nxArgs);
  return output ? output.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

function readManifest(project) {
  const projectConfig = JSON.parse(runNx(['show', 'project', project, '--json']));
  const { root } = projectConfig;
  const manifestPath = path.resolve(root, 'manifest.yaml');
  if (!fs.existsSync(manifestPath)) return null;

  const manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`Invalid manifest.yaml in "${root}": expected YAML object`);
  }

  const { name, type, schedule, secrets = [] } = manifest;
  if (!name || typeof name !== 'string') {
    throw new Error(`Invalid manifest.yaml in "${root}": "name" is required`);
  }
  if (!type || !SUPPORTED_TYPES.has(type)) {
    throw new Error(
      `Unsupported type "${type}" in "${manifestPath}". Supported: ${[...SUPPORTED_TYPES].join(', ')}`
    );
  }
  if (type === 'cron' && (!schedule || typeof schedule !== 'string')) {
    throw new Error(`Invalid manifest.yaml in "${root}": "schedule" is required for type "cron"`);
  }
  if (
    !Array.isArray(secrets) ||
    secrets.some((s) => typeof s !== 'string' || !/^[A-Z0-9_]+$/.test(s))
  ) {
    throw new Error(
      `Invalid manifest.yaml in "${root}": "secrets" must be an array of uppercase secret names`
    );
  }

  const has_migrations = Boolean(projectConfig.targets && projectConfig.targets['db-migrate']);
  const secrets_flag = secrets.map((s) => `${s}=${s}:latest`).join(',');

  return {
    project,
    root,
    name,
    type,
    schedule,
    secrets,
    secrets_flag,
    has_migrations,
  };
}

function main() {
  const affected = getAffectedProjects(parseArgs(process.argv.slice(2)));
  const byType = {};

  for (const project of affected) {
    const manifest = readManifest(project);
    if (!manifest) continue;
    byType[manifest.type] ??= [];
    byType[manifest.type].push(manifest);
  }

  const json = JSON.stringify(byType);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `by_type=${json}\n`, 'utf8');
  }

  console.log('Affected projects:', affected.length ? affected.join(', ') : '(none)');
  console.log('Grouped by type:', json);
}

main();
