import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { decodeBody, headerValue, sendHttp } from './http';
import { importValues } from './importer';
import { ApiModel, Operation } from './model';
import { AuthConfig, BuildInput, FormValues, buildRequest, toCurl } from './request';
import { readResponse } from './response';
import { loadSpec } from './spec';

const PANEL_VIEW_TYPE = 'visualApiClient';
const PANEL_TITLE = 'Visual API Client';
const RECENT_KEY = 'visualApiClient.recent';

let panel: vscode.WebviewPanel | undefined;
let extensionContext: vscode.ExtensionContext;
let model: ApiModel | undefined;
const inFlight = new Map<number, AbortController>();

export function activate(context: vscode.ExtensionContext) {
  extensionContext = context;
  context.subscriptions.push(
    vscode.commands.registerCommand('visualApiClient.open', () => {
      openPanel();
    }),
    vscode.commands.registerCommand('visualApiClient.openFile', async () => {
      const uri = await pickSpecFile();
      if (uri) openPanel({ location: uri.toString(true) });
    }),
    vscode.commands.registerCommand('visualApiClient.openActiveEditor', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showWarningMessage('Open an OpenAPI or WSDL document in the editor first.');
        return;
      }
      openPanel({ location: editor.document.uri.toString(true), text: editor.document.getText() });
    }),
    vscode.commands.registerCommand('visualApiClient.openResource', (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) return;
      const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === target.toString());
      openPanel({ location: target.toString(true), text: open?.getText() });
    })
  );
}

export function deactivate() {
  inFlight.forEach(controller => controller.abort());
  inFlight.clear();
  panel?.dispose();
  panel = undefined;
}

interface SpecRequest {
  location: string;
  text?: string;
}

function openPanel(spec?: SpecRequest): void {
  if (!panel) {
    panel = createPanel();
  } else {
    panel.reveal(vscode.ViewColumn.Active);
  }
  if (spec) {
    void loadAndPost(spec);
  }
}

function createPanel(): vscode.WebviewPanel {
  const created = vscode.window.createWebviewPanel(PANEL_VIEW_TYPE, PANEL_TITLE, vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
    localResourceRoots: []
  });
  created.iconPath = vscode.Uri.file(mediaPath('icon.png'));
  created.webview.html = getHtml();
  created.webview.onDidReceiveMessage(message => {
    handleMessage(message).catch(err => post({ type: 'toast', level: 'error', message: errorText(err) }));
  });
  created.onDidDispose(() => {
    inFlight.forEach(controller => controller.abort());
    inFlight.clear();
    panel = undefined;
    model = undefined;
  });
  return created;
}

function post(message: unknown): void {
  void panel?.webview.postMessage(message);
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code && !err.message.includes(code) ? err.message + ' (' + code + ')' : err.message;
  }
  return String(err);
}

function settings() {
  const config = vscode.workspace.getConfiguration('visualApiClient');
  return {
    timeoutMs: Math.max(1, config.get<number>('timeoutSeconds', 30)) * 1000,
    followRedirects: config.get<boolean>('followRedirects', true),
    allowInsecureTls: config.get<boolean>('allowInsecureTls', false),
    recentLimit: Math.max(0, config.get<number>('recentSpecifications', 10))
  };
}

function recentSpecs(): string[] {
  return extensionContext.globalState.get<string[]>(RECENT_KEY, []);
}

async function rememberSpec(location: string): Promise<void> {
  const limit = settings().recentLimit;
  const list = [location, ...recentSpecs().filter(l => l !== location)].slice(0, limit);
  await extensionContext.globalState.update(RECENT_KEY, list);
  post({ type: 'recent', list });
}

async function loadAndPost(spec: SpecRequest, headers: Array<[string, string]> = []): Promise<void> {
  post({ type: 'specLoading', location: spec.location });
  const { timeoutMs, allowInsecureTls } = settings();
  try {
    model = await loadSpec(spec.location, spec.text, { headers, timeoutMs, allowInsecureTls });
    post({ type: 'specLoaded', model, location: spec.location });
    if (spec.location && !spec.location.startsWith('untitled:')) {
      await rememberSpec(spec.location);
    }
  } catch (err) {
    post({ type: 'specError', message: errorText(err), location: spec.location });
  }
}

async function pickSpecFile(): Promise<vscode.Uri | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Open specification',
    filters: { 'OpenAPI / WSDL': ['json', 'yaml', 'yml', 'wsdl', 'xml'], 'All files': ['*'] }
  });
  return picked?.[0];
}

function findOperation(id: unknown): Operation {
  const op = model?.operations.find(o => o.id === id);
  if (!op || !model) {
    throw new Error('Load a specification and choose an operation first.');
  }
  return op;
}

function asHeaderList(value: unknown): Array<[string, string]> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((h): h is [string, string] => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string')
    .filter(([name]) => name.trim() !== '')
    .map(([name, v]) => [name.trim(), v]);
}

function buildInput(m: Record<string, unknown>): BuildInput {
  const operation = findOperation(m.opId);
  return {
    operation,
    defs: model!.defs,
    baseUrl: typeof m.baseUrl === 'string' ? m.baseUrl.trim() : '',
    values: (m.values ?? {}) as FormValues,
    contentType: typeof m.contentType === 'string' ? m.contentType : undefined,
    auth: (m.auth ?? { type: 'none' }) as AuthConfig,
    headers: asHeaderList(m.headers)
  };
}

const readFile = (file: string) => fs.promises.readFile(file);

async function handleMessage(message: unknown): Promise<void> {
  if (!message || typeof message !== 'object') return;
  const m = message as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
      post({ type: 'recent', list: recentSpecs() });
      if (model) post({ type: 'specLoaded', model, location: model.source });
      break;

    case 'loadSpec':
      if (typeof m.location === 'string' && m.location.trim()) {
        await loadAndPost({ location: m.location.trim() }, asHeaderList(m.headers));
      }
      break;

    case 'loadSpecText':
      if (typeof m.text === 'string' && m.text.trim()) {
        await loadAndPost({ location: 'untitled:pasted', text: m.text });
      }
      break;

    case 'pickSpecFile': {
      const uri = await pickSpecFile();
      if (uri) await loadAndPost({ location: uri.toString(true) });
      break;
    }

    case 'forgetRecent':
      await extensionContext.globalState.update(RECENT_KEY, []);
      post({ type: 'recent', list: [] });
      break;

    case 'preview': {
      try {
        const built = await buildRequest(buildInput(m), readFile);
        post({ type: 'preview', requestId: m.requestId, request: { ...built, body: undefined }, curl: toCurl(built) });
      } catch (err) {
        post({ type: 'preview', requestId: m.requestId, error: errorText(err) });
      }
      break;
    }

    case 'send':
      await send(m);
      break;

    case 'cancel':
      inFlight.get(Number(m.requestId))?.abort();
      break;

    case 'import': {
      const op = findOperation(m.opId);
      try {
        const values = importValues(String(m.text ?? ''), op, model!.defs);
        post({ type: 'imported', opId: op.id, values });
      } catch (err) {
        post({ type: 'importError', message: errorText(err) });
      }
      break;
    }

    case 'importFile': {
      const op = findOperation(m.opId);
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Import',
        filters: { 'JSON / XML': ['json', 'xml'], 'All files': ['*'] }
      });
      if (!picked?.[0]) break;
      try {
        const text = Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8');
        post({ type: 'imported', opId: op.id, values: importValues(text, op, model!.defs) });
      } catch (err) {
        post({ type: 'importError', message: errorText(err) });
      }
      break;
    }

    case 'exportValues': {
      const op = findOperation(m.opId);
      const target = await vscode.window.showSaveDialog({
        saveLabel: 'Save form',
        defaultUri: vscode.Uri.file(op.id.replace(/[^\w.-]+/g, '_') + '.json'),
        filters: { JSON: ['json'] }
      });
      if (!target) break;
      await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(m.values ?? {}, null, 2), 'utf8'));
      post({ type: 'toast', level: 'info', message: 'Saved to ' + target.fsPath });
      break;
    }

    case 'pickFile': {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: m.purpose === 'saml' ? 'Load assertion' : 'Attach' });
      if (!picked?.[0]) break;
      if (m.purpose === 'saml') {
        const text = Buffer.from(await vscode.workspace.fs.readFile(picked[0])).toString('utf8');
        post({ type: 'filePicked', fieldId: m.fieldId, text });
      } else {
        post({ type: 'filePicked', fieldId: m.fieldId, path: picked[0].fsPath, name: path.basename(picked[0].fsPath) });
      }
      break;
    }

    case 'copy':
      if (typeof m.text === 'string') {
        await vscode.env.clipboard.writeText(m.text);
        post({ type: 'toast', level: 'info', message: 'Copied to the clipboard' });
      }
      break;

    case 'openInEditor':
      if (typeof m.text === 'string') {
        const doc = await vscode.workspace.openTextDocument({ content: m.text, language: typeof m.language === 'string' ? m.language : 'plaintext' });
        await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
      }
      break;
  }
}

async function send(m: Record<string, unknown>): Promise<void> {
  const requestId = Number(m.requestId);
  const controller = new AbortController();
  inFlight.set(requestId, controller);
  try {
    const input = buildInput(m);
    const built = await buildRequest(input, readFile);
    const { timeoutMs, followRedirects, allowInsecureTls } = settings();
    post({ type: 'sending', requestId, request: { ...built, body: undefined } });
    const response = await sendHttp({
      method: built.method,
      url: built.url,
      headers: built.headers,
      body: built.body,
      timeoutMs,
      followRedirects,
      allowInsecureTls,
      signal: controller.signal
    });
    const contentType = headerValue(response.headers, 'content-type') ?? '';
    const text = decodeBody(response.body, contentType);
    const readable = readResponse(input.operation, input.defs, response.status, contentType, text, response.body);
    post({
      type: 'response',
      requestId,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      timeMs: response.timeMs,
      size: response.body.length,
      url: response.url,
      contentType,
      readable,
      request: { ...built, body: undefined }
    });
  } catch (err) {
    post({ type: 'responseError', requestId, message: errorText(err) });
  } finally {
    inFlight.delete(requestId);
  }
}

function mediaPath(name: string): string {
  return path.join(__dirname, '..', 'media', name);
}

const mediaCache = new Map<string, string>();

function readMediaFile(name: string): string {
  let content = mediaCache.get(name);
  if (content === undefined) {
    content = fs.readFileSync(mediaPath(name), 'utf8');
    mediaCache.set(name, content);
  }
  return content;
}

function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');
}

export function getHtml(): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const csp = [
    `default-src 'none'`,
    `connect-src 'none'`,
    `img-src 'none'`,
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`
  ].join('; ');
  return renderTemplate(readMediaFile('webview.html'), {
    csp,
    nonce,
    styles: readMediaFile('webview.css'),
    script: readMediaFile('webview.js')
  });
}
