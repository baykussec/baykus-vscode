# Baykus for VS Code

See your project's Baykus findings next to the code, in VS Code and Cursor.

## What it shows
- When the project was last scanned (branch, commit, time) and its open findings by severity.
- Code, infrastructure and secret findings on their file and line, and in the Problems panel.
- Vulnerable direct dependencies on their manifest line (`package.json`, `pom.xml`, `requirements.txt` and others);
  indirect ones are listed in the Baykus view.

The extension scans nothing on your machine and never sends your source code. It sends the address of your git remote
(without any user name or password) to your Baykus server to find the project. Secret values are never shown.

## Get started
1. In Baykus, open **Settings**, then **General**, find **Plugin tokens** and create a token.
2. Install [Baykus from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=baykus.baykus). Editors that use Open VSX can install
   [Baykus from Open VSX](https://open-vsx.org/extension/baykus/baykus). Otherwise download the
   `.vsix` from [releases](https://github.com/baykussec/baykus-vscode/releases) and run **Extensions: Install from VSIX**.
3. Run **Baykus: Sign In** and enter your server address and the token.

Use **Baykus: Refresh** after a new scan and **Baykus: Sign Out** to remove the token.

## How to read the results
- **Explorer → Baykus:** the project's last scans and counts. Click a line to open it in Baykus.
- **Problems panel:** every finding with its file and line. Click the rule name to open the finding in Baykus.

## How to build from source
You need git and Node.js 22 or newer.

```bash
git clone https://github.com/baykussec/baykus-vscode.git
cd baykus-vscode
npm ci
npm test
npm run package
```

The last command writes `baykus-<version>.vsix` in the repository root. Install it with:

```bash
code --install-extension baykus-0.2.0.vsix
```

## Troubleshooting
| Message | What to do |
| --- | --- |
| This project is not in Baykus | Add the repository in Baykus, or sign in with a token of the workspace that has it |
| Not scanned yet | Run a scan in Baykus, then refresh |
| The token is not valid any more | Create a new token and sign in again |

## Good to know
Findings belong to the last scanned commit. If a file changed since, its findings say that the line may have moved.
