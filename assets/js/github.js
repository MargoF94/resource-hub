// GitHub REST API backend. Talks directly to api.github.com from the browser
// (the API allows CORS). Each write is one atomic commit made through the Git Data API.

export const MANIFEST = 'manifest.json';
export const SEARCH_INDEX = 'search-index.json';
export const PAGES_DIR = 'pages/';

const API = 'https://api.github.com';

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

export class GitHubBackend {
  constructor({ repo, branch, token }) {
    const [owner, name] = String(repo).trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').split('/');
    this.kind = 'github';
    this.owner = owner; this.repo = name; this.branch = branch || 'main'; this.token = token;
    this.head = null;
    this.label = `${owner}/${name}`;
  }

  async req(path, { method = 'GET', body, raw = false, blob = false } = {}) {
    let res;
    try {
      res = await fetch(API + path, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: raw || blob ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new ApiError('Could not reach api.github.com. Check your network connection.', 0);
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch { /* ignore */ }
      const msg = {
        401: 'The token is invalid or has expired.',
        403: detail.includes('rate limit') ? 'GitHub API rate limit reached. Try again later.' : `Permission denied: ${detail || 'the token cannot do this.'}`,
        404: 'Not found. Check the repository name and that the token has access to it.',
        409: 'The repository is empty.',
        422: detail.includes('fast forward') ? 'The repository changed somewhere else. Reload the page and try again.' : `GitHub rejected the change: ${detail}`,
      }[res.status] || `GitHub error ${res.status}: ${detail}`;
      throw new ApiError(msg, res.status);
    }
    if (res.status === 204) return null;
    return blob ? res.blob() : raw ? res.text() : res.json();
  }

  repoPath(p = '') { return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${p}`; }

  /** Verifies token + repository. */
  async connect() {
    const user = await this.req('/user');
    const repo = await this.req(this.repoPath());
    return {
      login: user.login,
      name: user.name || user.login,
      avatar: user.avatar_url,
      isPrivate: repo.private,
      canWrite: !!repo.permissions?.push,
    };
  }

  /** Returns the current head commit SHA of the branch, or null if the repo/branch is empty. */
  async getHead() {
    try {
      const ref = await this.req(this.repoPath(`/git/ref/heads/${encPath(this.branch)}`));
      return ref.object.sha;
    } catch (e) {
      if (e.status === 404 || e.status === 409) return null;
      throw e;
    }
  }

  /** Reads a text file. Returns null when it doesn't exist. */
  async readFile(path, ref) {
    try {
      return await this.req(this.repoPath(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref || this.head || this.branch)}`), { raw: true });
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  /** Reads a binary file (e.g. an image) as a Blob, or null when it doesn't exist. */
  async readBlob(path, ref) {
    try {
      return await this.req(this.repoPath(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref || this.head || this.branch)}`), { blob: true });
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  /** Loads manifest.json at the branch head. Returns null when not initialized. */
  async loadManifest() {
    this.head = await this.getHead();
    if (!this.head) return null;
    const text = await this.readFile(MANIFEST, this.head);
    return text ? JSON.parse(text) : null;
  }

  /** Creates the initial files. Works on a completely empty repository. */
  async init(files, message) {
    this.head = await this.getHead();
    if (this.head) return this.commit(files, message);
    // Empty repo: the Git Data API doesn't work until there is a first commit, so the Contents API is used for the first file.
    const [first, ...rest] = files;
    await this.req(this.repoPath(`/contents/${encPath(first.path)}`), {
      method: 'PUT', body: { message, content: b64utf8(first.content), branch: this.branch },
    });
    this.head = await this.getHead();
    if (rest.length) await this.commit(rest, message);
    return this.head;
  }

  /**
   * Atomic multi-file commit.
   * changes: [{ path, content }] for text, [{ path, base64 }] for binary; content === null deletes the file.
   */
  async commit(changes, message) {
    const parent = this.head || await this.getHead();
    if (!parent) throw new ApiError('The repository is empty. Initialize it first.', 409);
    const parentCommit = await this.req(this.repoPath(`/git/commits/${parent}`));
    const tree = await Promise.all(changes.map(async (c) => {
      // { content: string } text file · { base64: string } binary file · content null and no base64 = delete
      if (c.content == null && c.base64 == null) return { path: c.path, mode: '100644', type: 'blob', sha: null };
      const body = c.base64 != null ? { content: c.base64, encoding: 'base64' } : { content: c.content, encoding: 'utf-8' };
      const blob = await this.req(this.repoPath('/git/blobs'), { method: 'POST', body });
      return { path: c.path, mode: '100644', type: 'blob', sha: blob.sha };
    }));
    const newTree = await this.req(this.repoPath('/git/trees'), { method: 'POST', body: { base_tree: parentCommit.tree.sha, tree } });
    const commit = await this.req(this.repoPath('/git/commits'), { method: 'POST', body: { message, tree: newTree.sha, parents: [parent] } });
    await this.req(this.repoPath(`/git/refs/heads/${encPath(this.branch)}`), { method: 'PATCH', body: { sha: commit.sha } });
    this.head = commit.sha;
    return commit.sha;
  }

  /** Commit history of one file, newest first. */
  async history(path) {
    const list = await this.req(this.repoPath(`/commits?sha=${encodeURIComponent(this.branch)}&path=${encodeURIComponent(path)}&per_page=30`));
    return list.map((c) => ({
      sha: c.sha,
      message: c.commit.message.split('\n')[0],
      author: c.author?.login || c.commit.author?.name || 'unknown',
      date: c.commit.author?.date,
      url: c.html_url,
    }));
  }

  fileUrl(path) {
    return `https://github.com/${this.owner}/${this.repo}/blob/${encodeURIComponent(this.branch)}/${encPath(path)}`;
  }
}
