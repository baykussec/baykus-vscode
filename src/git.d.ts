/** The part of the built-in git extension's API (version 1) used here. */
import type { Event, Uri } from 'vscode';

export interface GitRepository {
  rootUri: Uri;
  state: { remotes: { name: string; fetchUrl?: string; pushUrl?: string }[] };
  diffWith(ref: string, path: string): Promise<string>;
}

export interface GitApi {
  repositories: GitRepository[];
  onDidOpenRepository: Event<GitRepository>;
}

export interface GitExtension {
  getAPI(version: 1): GitApi;
}
