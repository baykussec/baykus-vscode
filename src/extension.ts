import * as path from 'node:path';
import * as vscode from 'vscode';
import { apiBase, cleanRemote, Dependency, dependencyLine, dependencyMessage, manifestNames, Findings, Finding, get, level, lines, Project, safePath, scanDetail, scanLabel } from './core';
import type { GitApi, GitExtension, GitRepository } from './git';

const TOKEN_KEY = 'baykus.token';

/** One line of the overview, with what it opens or says below. */
class Node extends vscode.TreeItem {
  constructor(label: string, readonly children: Node[] = [], detail?: string, link?: string) {
    super(label, children.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    this.description = detail;
    if (link) this.command = { command: 'vscode.open', title: 'Open in Baykus', arguments: [vscode.Uri.parse(link)] };
  }
}

class Overview implements vscode.TreeDataProvider<Node> {
  private nodes: Node[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  show(nodes: Node[]) {
    this.nodes = nodes;
    this.changed.fire();
  }

  getTreeItem(node: Node) {
    return node;
  }

  getChildren(node?: Node) {
    return node ? node.children : this.nodes;
  }
}

export async function activate(context: vscode.ExtensionContext) {
  const overview = new Overview();
  const diagnostics = vscode.languages.createDiagnosticCollection('baykus');
  const git = (await vscode.extensions.getExtension<GitExtension>('vscode.git')!.activate()).getAPI(1);
  let latest = 0; // only the newest refresh may draw

  const server = () => apiBase(vscode.workspace.getConfiguration('baykus').get<string>('serverUrl', ''));

  async function refresh() {
    const run = ++latest;
    const base = server();
    const token = await context.secrets.get(TOKEN_KEY);
    if (!base || !token) {
      diagnostics.clear();
      overview.show([]);
      return;
    }
    const nodes: Node[] = [];
    const found = new Map<string, vscode.Diagnostic[]>();
    for (const repository of git.repositories) {
      nodes.push(await load(git, repository, base, token, found));
    }
    if (run !== latest) return;
    diagnostics.clear();
    for (const [file, list] of found) diagnostics.set(vscode.Uri.parse(file), list);
    overview.show(nodes.length ? nodes : [new Node('No git repository in this workspace')]);
  }

  async function signIn() {
    const config = vscode.workspace.getConfiguration('baykus');
    const address = await vscode.window.showInputBox({
      title: 'Baykus server address', value: config.get<string>('serverUrl', ''), ignoreFocusOut: true,
      validateInput: (value) => (apiBase(value) ? undefined : 'Enter an https:// address'),
    });
    if (!address) return;
    const token = await vscode.window.showInputBox({
      title: 'Baykus token', prompt: 'Create one in Baykus under Settings, Plugin tokens', password: true, ignoreFocusOut: true,
    });
    if (!token) return;
    try {
      const session = await get<{ email: string }>(apiBase(address)!, token.trim(), '/plugin/v1/session');
      await config.update('serverUrl', address.trim(), vscode.ConfigurationTarget.Global);
      await context.secrets.store(TOKEN_KEY, token.trim());
      void vscode.window.showInformationMessage(`Signed in to Baykus as ${session.email}`);
      await refresh();
    } catch (error) {
      void vscode.window.showErrorMessage((error as Error).message);
    }
  }

  context.subscriptions.push(
    diagnostics,
    vscode.window.registerTreeDataProvider('baykus.overview', overview),
    vscode.commands.registerCommand('baykus.signIn', signIn),
    vscode.commands.registerCommand('baykus.signOut', async () => {
      await context.secrets.delete(TOKEN_KEY);
      await refresh();
    }),
    vscode.commands.registerCommand('baykus.refresh', refresh),
    git.onDidOpenRepository(() => setTimeout(() => void refresh(), 1000)),
  );
  void refresh();
}

/** The overview of one repository; its findings are added to `found`. A failure is said, never shown as "no findings". */
async function load(git: GitApi, repository: GitRepository, base: string, token: string,
                    found: Map<string, vscode.Diagnostic[]>): Promise<Node> {
  const folder = path.basename(repository.rootUri.fsPath);
  const remotes = repository.state.remotes;
  const remote = remotes.find((r) => r.name === 'origin') ?? remotes[0];
  const url = cleanRemote(remote?.fetchUrl ?? remote?.pushUrl ?? '');
  if (!url) return new Node(folder, [new Node('This folder has no git remote')]);
  try {
    const project = await get<Project>(base, token, `/plugin/v1/project?remoteUrl=${encodeURIComponent(url)}`);
    if (project.scans.length === 0) {
      return new Node(project.name, [new Node('Not scanned yet', [], undefined, project.panelUrl)]);
    }
    const { findings, truncated, dependencies = [], dependenciesTruncated } = await get<Findings>(base, token,
      `/plugin/v1/repositories/${encodeURIComponent(project.repositoryId)}/findings`);
    const moved = new Map<string, Promise<boolean>>();
    let missing = 0;
    for (const finding of findings) {
      const parts = safePath(finding.path);
      const file = parts && vscode.Uri.joinPath(repository.rootUri, ...parts);
      if (!file || !(await exists(file))) {
        missing++;
        continue;
      }
      const key = `${finding.commitSha}:${file.fsPath}`;
      if (!moved.has(key)) moved.set(key, changedSince(repository, finding.commitSha, file.fsPath));
      const list = found.get(file.toString()) ?? [];
      list.push(diagnostic(finding, await moved.get(key)!));
      found.set(file.toString(), list);
    }
    const indirect: Node[] = [];
    const manifests = new Map<string, Promise<Manifest | undefined>>();
    for (const dependency of dependencies) {
      if (!dependency.direct) {
        indirect.push(new Node(`${dependency.packageName} ${dependency.version ?? ''}`, [],
          [dependency.severity.toLowerCase(), dependency.advisory, dependency.projectPath].filter(Boolean).join(' · '),
          dependency.panelUrl));
        continue;
      }
      const placed = await place(repository, dependency, manifests);
      if (!placed) {
        missing++;
        continue;
      }
      const list = found.get(placed.file.toString()) ?? [];
      list.push(dependencyDiagnostic(dependency, placed.line));
      found.set(placed.file.toString(), list);
    }
    const nodes = project.scans.map((scan) => new Node(scanLabel(scan), [], scanDetail(scan), project.panelUrl));
    if (indirect.length) {
      const group = new Node(`Indirect dependencies (${indirect.length})`, indirect);
      group.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
      nodes.push(group);
    }
    if (missing) nodes.push(new Node(`${missing} findings are in files you do not have`, [], undefined, project.panelUrl));
    if (truncated || dependenciesTruncated) nodes.push(new Node('Only the most severe findings are listed', [], undefined, project.panelUrl));
    return new Node(project.name, nodes);
  } catch (error) {
    return new Node(folder, [new Node((error as Error).message)]);
  }
}

interface Manifest {
  file: vscode.Uri;
  text: string;
}

/** The manifest line of a direct dependency; the top of the first manifest when its name is not written in any. */
async function place(repository: GitRepository, dependency: Dependency, cache: Map<string, Promise<Manifest | undefined>>) {
  const folder = dependency.projectPath ? safePath(dependency.projectPath) : [];
  if (!folder) return undefined;
  let first: vscode.Uri | undefined;
  for (const name of manifestNames(dependency.ecosystem)) {
    const file = vscode.Uri.joinPath(repository.rootUri, ...folder, name);
    const key = file.toString();
    if (!cache.has(key)) cache.set(key, read(file));
    const manifest = await cache.get(key)!;
    if (!manifest) continue;
    first ??= file;
    const line = dependencyLine(manifest.text, dependency.packageName, dependency.ecosystem);
    if (line !== undefined) return { file, line };
  }
  return first && { file: first, line: 0 };
}

async function read(file: vscode.Uri): Promise<Manifest | undefined> {
  try {
    return { file, text: new TextDecoder().decode(await vscode.workspace.fs.readFile(file)) };
  } catch {
    return undefined;
  }
}

function dependencyDiagnostic(dependency: Dependency, line: number): vscode.Diagnostic {
  const result = new vscode.Diagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
    dependencyMessage(dependency), severityOf(dependency.severity));
  result.source = 'Baykus';
  result.code = { value: dependency.advisory || dependency.packageName, target: vscode.Uri.parse(dependency.panelUrl) };
  return result;
}

function severityOf(severity: string): vscode.DiagnosticSeverity {
  return { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information }[level(severity)];
}

async function exists(file: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(file);
    return true;
  } catch {
    return false;
  }
}

async function changedSince(repository: GitRepository, commit: string | null, file: string): Promise<boolean> {
  if (!commit) return true;
  try {
    return (await repository.diffWith(commit, file)) !== '';
  } catch {
    return true; // the scanned commit is not here
  }
}

function diagnostic(finding: Finding, moved: boolean): vscode.Diagnostic {
  const [start, end] = lines(finding);
  const note = moved ? ' (the file changed since the scan; the line may have moved)' : '';
  const result = new vscode.Diagnostic(new vscode.Range(start, 0, end, Number.MAX_SAFE_INTEGER), finding.title + note, severityOf(finding.severity));
  result.source = 'Baykus';
  result.code = { value: finding.ruleId, target: vscode.Uri.parse(finding.panelUrl) };
  return result;
}
