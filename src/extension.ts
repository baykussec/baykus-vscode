import * as path from 'node:path';
import * as vscode from 'vscode';
import { apiBase, cleanRemote, Findings, Finding, get, level, lines, Project, safePath, scanDetail, scanLabel } from './core';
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
    const { findings, truncated } = await get<Findings>(base, token,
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
    const nodes = project.scans.map((scan) => new Node(scanLabel(scan), [], scanDetail(scan), project.panelUrl));
    if (missing) nodes.push(new Node(`${missing} findings are in files you do not have`, [], undefined, project.panelUrl));
    if (truncated) nodes.push(new Node('Only the most severe findings are listed', [], undefined, project.panelUrl));
    return new Node(project.name, nodes);
  } catch (error) {
    return new Node(folder, [new Node((error as Error).message)]);
  }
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
  const severity = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information }[level(finding.severity)];
  const note = moved ? ' (the file changed since the scan; the line may have moved)' : '';
  const result = new vscode.Diagnostic(new vscode.Range(start, 0, end, Number.MAX_SAFE_INTEGER), finding.title + note, severity);
  result.source = 'Baykus';
  result.code = { value: finding.ruleId, target: vscode.Uri.parse(finding.panelUrl) };
  return result;
}
