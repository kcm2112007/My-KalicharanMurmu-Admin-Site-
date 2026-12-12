const SAFE_DATA_FILES = new Set([
  'profile.json',
  'settings.json',
  'skills.json',
  'education.json',
  'achievements.json',
  'experience.json',
  'digitalPresence.json',
  'projects.json',
  'memories.json',
  'journal.json',
]);

const SAFE_IMAGE_PATH_REGEX =
  /^assets\/images\/(uploads|profile|memories|platforms|journal)\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}\.(jpg|jpeg|png|webp)$/i;

export function isAllowedRepoContentPath(repoPath) {
  if (typeof repoPath !== 'string') return false;
  const trimmed = repoPath.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }
  if (trimmed.startsWith('data/')) {
    const file = trimmed.slice('data/'.length);
    return SAFE_DATA_FILES.has(file);
  }
  return SAFE_IMAGE_PATH_REGEX.test(trimmed);
}

export function isAllowedDataFilename(filename) {
  return typeof filename === 'string' && SAFE_DATA_FILES.has(filename.trim());
}

export function createGitHubContentClient(getConfig, fetchImpl = fetch) {
  function requireConfig() {
    const cfg = typeof getConfig === 'function' ? getConfig() : getConfig;
    const token = String(cfg?.token || '').trim();
    const owner = String(cfg?.owner || '').trim();
    const repo = String(cfg?.repo || '').trim();
    const branch = String(cfg?.branch || 'main').trim() || 'main';

    if (!token || !owner || !repo) {
      const missing = [];
      if (!token) missing.push('GITHUB_TOKEN');
      if (!owner) missing.push('GITHUB_OWNER');
      if (!repo) missing.push('GITHUB_REPO');
      const err = new Error(
        `GitHub content sync is not configured on the backend (${missing.join(', ')} missing).`
      );
      err.status = 503;
      throw err;
    }

    if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      const err = new Error('Invalid GitHub repository owner or name configured on backend.');
      err.status = 500;
      throw err;
    }

    return { token, owner, repo, branch };
  }

  function buildContentsUrl(owner, repo, repoPath, branch, includeRef = true) {
    if (!isAllowedRepoContentPath(repoPath)) {
      const err = new Error('Disallowed repository file path.');
      err.status = 400;
      throw err;
    }
    const encodedPath = repoPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`;
    return includeRef ? `${base}?ref=${encodeURIComponent(branch)}` : base;
  }

  function buildHeaders(token) {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Portfolio-Cloud-Functions-Admin/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  function mapGitHubError(status, fallbackPrefix, detailMessage = '') {
    if (status === 401 || status === 403) {
      const err = new Error(
        'GitHub API rejected credentials or repository permissions. Verify GITHUB_TOKEN has Contents write access.'
      );
      err.status = 502;
      return err;
    }
    if (status === 404) {
      const err = new Error(
        'GitHub repository or target branch was not found. Verify GITHUB_OWNER, GITHUB_REPO, and GITHUB_BRANCH.'
      );
      err.status = 502;
      return err;
    }
    if (status === 409) {
      const err = new Error('GitHub file conflict while updating repository content. Please retry.');
      err.status = 409;
      return err;
    }
    if (status === 422) {
      const err = new Error(
        detailMessage
          ? `GitHub rejected the file commit (${detailMessage.slice(0, 120)}).`
          : 'GitHub rejected the file commit payload.'
      );
      err.status = 422;
      return err;
    }
    if (status === 429) {
      const err = new Error('GitHub API rate limit reached. Please wait a moment and retry.');
      err.status = 503;
      return err;
    }
    const err = new Error(
      `${fallbackPrefix}${detailMessage ? `: ${detailMessage.slice(0, 120)}` : ` (HTTP ${status}).`}`
    );
    err.status = 502;
    return err;
  }

  async function getFile(repoPath) {
    const { token, owner, repo, branch } = requireConfig();
    const url = buildContentsUrl(owner, repo, repoPath, branch, true);
    const resp = await fetchImpl(url, {
      method: 'GET',
      headers: buildHeaders(token),
    });

    if (resp.status === 404) {
      return { exists: false, sha: null, contentText: '' };
    }

    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      const msg = errBody?.message ? String(errBody.message) : '';
      throw mapGitHubError(resp.status, 'GitHub read failed', msg);
    }

    const payload = await resp.json();
    const rawBase64 = String(payload?.content || '').replace(/\n/g, '');
    const contentText = rawBase64 ? Buffer.from(rawBase64, 'base64').toString('utf8') : '';
    return {
      exists: true,
      sha: payload?.sha || null,
      contentText,
    };
  }

  async function putFileBase64(
    repoPath,
    base64Content,
    commitMessage,
    { allowOverwrite = true } = {}
  ) {
    const { token, owner, repo, branch } = requireConfig();
    const current = await getFile(repoPath);
    if (current.exists && !allowOverwrite) {
      const err = new Error('Target filename already exists in repository. Refusing to overwrite.');
      err.status = 409;
      throw err;
    }

    const url = buildContentsUrl(owner, repo, repoPath, branch, false);

    const body = {
      message: String(commitMessage || `Update ${repoPath} via Portfolio Admin`).slice(0, 140),
      content: String(base64Content || '').replace(/\s+/g, ''),
      branch,
    };
    if (current.exists && current.sha) {
      body.sha = current.sha;
    }

    const resp = await fetchImpl(url, {
      method: 'PUT',
      headers: {
        ...buildHeaders(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      const msg = errBody?.message ? String(errBody.message) : '';
      throw mapGitHubError(resp.status, 'GitHub write failed', msg);
    }

    const result = await resp.json().catch(() => ({}));
    const encodedPath = repoPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`;
    return {
      ok: true,
      path: repoPath,
      rawUrl,
      sha: result?.content?.sha || null,
      commitSha: result?.commit?.sha || null,
      updatedExisting: Boolean(current.exists),
    };
  }

  async function deleteFile(repoPath, commitMessage) {
    const { token, owner, repo, branch } = requireConfig();
    const current = await getFile(repoPath);
    if (!current.exists || !current.sha) {
      const err = new Error('Target file does not exist in GitHub repository.');
      err.status = 404;
      throw err;
    }

    const url = buildContentsUrl(owner, repo, repoPath, branch, false);
    const resp = await fetchImpl(url, {
      method: 'DELETE',
      headers: {
        ...buildHeaders(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: String(commitMessage || `Remove ${repoPath} via Portfolio Admin`).slice(0, 140),
        sha: current.sha,
        branch,
      }),
    });

    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}));
      const msg = errBody?.message ? String(errBody.message) : `HTTP ${resp.status}`;
      const err = new Error(`GitHub delete failed: ${msg}`);
      err.status = 502;
      throw err;
    }

    const result = await resp.json().catch(() => ({}));
    return {
      ok: true,
      path: repoPath,
      commitSha: result?.commit?.sha || null,
    };
  }

  function getTargetSummary() {
    const cfg = typeof getConfig === 'function' ? getConfig() : getConfig;
    const owner = String(cfg?.owner || '').trim();
    const repo = String(cfg?.repo || '').trim();
    const branch = String(cfg?.branch || 'main').trim() || 'main';
    const hasToken = Boolean(String(cfg?.token || '').trim());
    return {
      configured: Boolean(hasToken && owner && repo),
      repoSlug: owner && repo ? `${owner}/${repo}` : '',
      branch,
    };
  }

  return {
    getFile,
    putFileBase64,
    deleteFile,
    getTargetSummary,
  };
}
