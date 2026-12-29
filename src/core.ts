/** Everything that does not need the editor: addresses, the server API and the shapes it answers with. */

export interface Scan {
  type: string;
  branch: string | null;
  commitSha: string | null;
  completedAt: string | null;
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface Project {
  repositoryId: string;
  name: string;
  panelUrl: string;
  scans: Scan[];
}

export interface Finding {
  id: string;
  type: string;
  severity: string;
  ruleId: string;
  title: string;
  path: string;
  startLine: number | null;
  endLine: number | null;
  commitSha: string | null;
  panelUrl: string;
}

export interface Dependency {
  id: string;
  severity: string;
  advisory: string;
  summary: string;
  ecosystem: string;
  packageName: string;
  version: string | null;
  fixedVersions: string[];
  direct: boolean;
  projectPath: string;
  panelUrl: string;
}

export interface Findings {
  findings: Finding[];
  truncated: boolean;
  dependencies?: Dependency[]; // absent on servers before dependency support
  dependenciesTruncated?: boolean;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The API base of what the user typed, or undefined when the token must not be sent there. */
export function apiBase(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
  if (!secure || url.username || url.password) return undefined;
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  return `${url.origin}${path}/api/v1`;
}

/** A git remote without the user name, password or query it may carry. */
export function cleanRemote(remote: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) return remote; // scp form: git@host:org/repo
  try {
    const url = new URL(remote);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '';
  }
}

export async function get<T>(base: string, token: string, path: string, fetcher: typeof fetch = fetch): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(base + path, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error', // never carry the token to another address
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ApiError('Could not reach the Baykus server', 0);
  }
  if (!response.ok) {
    const message = response.status === 401 ? 'The token is not valid any more; sign in again'
      : response.status === 404 ? 'This project is not in Baykus'
      : `The Baykus server answered ${response.status}`;
    throw new ApiError(message, response.status);
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError('That address did not answer like a Baykus server', response.status);
  }
}

/** The path inside the repository, or undefined when it would leave it. */
export function safePath(path: string): string[] | undefined {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  return parts.length === 0 || parts.includes('..') || /^([a-z]:|[\\/])/i.test(path) ? undefined : parts;
}

/** Zero-based first and last line of a finding. */
export function lines(finding: Finding): [number, number] {
  const start = Math.max((finding.startLine ?? 1) - 1, 0);
  return [start, Math.max((finding.endLine ?? 0) - 1, start)];
}

export function level(severity: string): 'error' | 'warning' | 'info' {
  return severity === 'CRITICAL' || severity === 'HIGH' ? 'error' : severity === 'MEDIUM' ? 'warning' : 'info';
}

const TYPES: Record<string, string> = { CODE: 'Code', IAC: 'Infrastructure', SECRET: 'Secrets', DEPENDENCY: 'Dependencies' };

export function scanLabel(scan: Scan): string {
  return `${TYPES[scan.type] ?? scan.type}: ${scan.critical} critical, ${scan.high} high, ${scan.medium} medium, ${scan.low} low`;
}

export function scanDetail(scan: Scan): string {
  return [scan.branch, scan.commitSha?.slice(0, 8), scan.completedAt?.replace('T', ' ').slice(0, 16)].filter(Boolean).join(' · ');
}

const MANIFESTS: Record<string, string[]> = {
  npm: ['package.json'],
  maven: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
  pypi: ['requirements.txt', 'Pipfile', 'pyproject.toml'],
  rust: ['Cargo.toml'],
  go: ['go.mod'],
  packagist: ['composer.json'],
};

export function manifestNames(ecosystem: string): string[] {
  return MANIFESTS[ecosystem] ?? [];
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The zero-based line of a manifest that declares the package, or undefined when its name is not written there. */
export function dependencyLine(text: string, packageName: string, ecosystem: string): number | undefined {
  const name = escape(packageName);
  let pattern: RegExp;
  if (ecosystem === 'npm' || ecosystem === 'packagist') {
    pattern = new RegExp(`"${name}"\\s*:`);
  } else if (ecosystem === 'maven') {
    const artifact = escape(packageName.slice(packageName.indexOf(':') + 1));
    pattern = new RegExp(`<artifactId>\\s*${artifact}\\s*</artifactId>|["']${name}(?=[:"'])`);
  } else if (ecosystem === 'pypi') {
    const loose = packageName.split(/[-_.]+/).map(escape).join('[-_.]+');
    pattern = new RegExp(`(^\\s*|["'])${loose}(?![A-Za-z0-9_.-])`, 'i');
  } else if (ecosystem === 'rust') {
    pattern = new RegExp(`^\\s*${name}\\s*[=.]|dependencies\\.${name}\\]`);
  } else {
    pattern = new RegExp(`(^|\\s)${name}\\s+v`);
  }
  const found = text.split('\n').findIndex((line) => !/^\s*(#|\/\/)/.test(line) && pattern.test(line));
  return found < 0 ? undefined : found;
}

export function dependencyMessage(d: Dependency): string {
  const fix = d.fixedVersions.length ? `fixed in ${d.fixedVersions.join(', ')}` : 'no fix available';
  return `${[d.packageName, d.version].filter(Boolean).join(' ')}: ${[d.advisory, fix].filter(Boolean).join(', ')}. ${d.summary}`;
}
