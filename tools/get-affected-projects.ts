/**
 * Used by GitHub Actions CI (.github/workflows/deploy.yml) to find which Nx
 * projects changed, read each project's manifest.yaml, and group them by `type`.
 *
 * Writes `by_type=<json>` to $GITHUB_OUTPUT (e.g. {"cron":[...]}).
 * Requires Node.js 24+ (native TypeScript execution).
 * Run locally with:
 *   node tools/get-affected-projects.ts --base=main
 *   node tools/get-affected-projects.ts --all
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import {
  projectManifestSchema,
  type AffectedByType,
  type ResolvedProject,
} from './manifest.schema.ts';

interface CliArgs {
  all: boolean;
  base: string;
  head: string;
}

interface NxProjectConfig {
  root: string;
  targets?: Record<string, unknown>;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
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

function runNx(nxArgs: string[]): string {
  return execFileSync('npx', ['nx', ...nxArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function getAffectedProjects({ all, base, head }: CliArgs): string[] {
  const nxArgs = ['show', 'projects'];
  if (!all) {
    nxArgs.push('--affected');
    if (base) nxArgs.push(`--base=${base}`);
    if (head) nxArgs.push(`--head=${head}`);
  }
  const output = runNx(nxArgs);
  return output
    ? output
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    : [];
}

function readManifest(project: string): ResolvedProject | null {
  const projectConfig = JSON.parse(
    runNx(['show', 'project', project, '--json'])
  ) as NxProjectConfig;
  const { root } = projectConfig;
  const manifestPath = path.resolve(root, 'manifest.yaml');
  if (!fs.existsSync(manifestPath)) return null;

  const rawManifest: unknown = YAML.parse(fs.readFileSync(manifestPath, 'utf8'));
  const parsed = projectManifestSchema.safeParse(rawManifest);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid manifest.yaml in "${manifestPath}": ${details}`);
  }

  const manifest = parsed.data;
  const has_migrations = Boolean(projectConfig.targets && projectConfig.targets['db-migrate']);
  const secrets_flag = manifest.secrets.map((s) => `${s}=${s}:latest`).join(',');

  return {
    ...manifest,
    project,
    root,
    secrets_flag,
    has_migrations,
  };
}

function addToByType(byType: AffectedByType, resolved: ResolvedProject): void {
  switch (resolved.type) {
    case 'cron':
      byType.cron ??= [];
      byType.cron.push(resolved);
      break;
  }
}

function main(): void {
  const affected = getAffectedProjects(parseArgs(process.argv.slice(2)));
  const byType: AffectedByType = {};

  for (const project of affected) {
    const manifest = readManifest(project);
    if (!manifest) continue;
    addToByType(byType, manifest);
  }

  const json = JSON.stringify(byType);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `by_type=${json}\n`, 'utf8');
  }

  console.log('Affected projects:', affected.length ? affected.join(', ') : '(none)');
  console.log('Grouped by type:', json);
}

main();
