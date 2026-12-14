/**
 * GitHub REST API client for reading/updating data/wishes.json
 * and uploading gift photos directly to the repository.
 */

import { validCatalog } from './catalog.js';

const GH_API = 'https://api.github.com';
const DATA_PATH = 'data/wishes.json';
const CONFIG_STORAGE_KEY = 'wishlist_gh_config_v1';
const TOKEN_LOCAL_KEY = 'wishlist_gh_token_local_v1';
const TOKEN_SESSION_KEY = 'wishlist_gh_token_session_v1';

export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUtf8(b64) {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function detectDefaultRepoConfig() {
  const saved = loadSavedRepoConfig();
  const { hostname, pathname } = window.location;

  if (hostname.endsWith('.github.io')) {
    const owner = hostname.split('.')[0];
    const segments = pathname.split('/').filter(Boolean);
    const repo = segments[0] || `${owner}.github.io`;
    return {
      owner: saved?.owner || owner,
      repo: saved?.repo || repo,
      branch: saved?.branch || 'main',
    };
  }

  return {
    owner: saved?.owner || 'Mkdaniilla',
    repo: saved?.repo || 'wishlist',
    branch: saved?.branch || 'main',
  };
}

export function loadSavedRepoConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveRepoConfig(config) {
  try {
    localStorage.setItem(
      CONFIG_STORAGE_KEY,
      JSON.stringify({
        owner: config.owner?.trim() || '',
        repo: config.repo?.trim() || '',
        branch: config.branch?.trim() || 'main',
      })
    );
  } catch {
    // Ignore storage errors in private browsing
  }
}

export function loadSavedToken() {
  try {
    return (
      sessionStorage.getItem(TOKEN_SESSION_KEY) ||
      localStorage.getItem(TOKEN_LOCAL_KEY) ||
      ''
    );
  } catch {
    return '';
  }
}

export function saveToken(token, rememberInBrowser) {
  try {
    sessionStorage.setItem(TOKEN_SESSION_KEY, token);
    if (rememberInBrowser) {
      localStorage.setItem(TOKEN_LOCAL_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_LOCAL_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearSavedToken() {
  try {
    sessionStorage.removeItem(TOKEN_SESSION_KEY);
    localStorage.removeItem(TOKEN_LOCAL_KEY);
  } catch {
    // Ignore storage errors
  }
}

function authHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
  };
}

function encodeRepoPath(path) {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export async function verifyGitHubAccess({ token, owner, repo, branch }) {
  if (!token?.trim() || !owner?.trim() || !repo?.trim()) {
    return { ok: false, error: 'Укажите логин владельца, репозиторий и GitHub-токен.' };
  }

  try {
    const res = await fetch(`${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: authHeaders(token),
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });

    if (res.status === 401) {
      return { ok: false, error: 'Неверный или истекший токен GitHub.' };
    }
    if (res.status === 404) {
      return { ok: false, error: `Репозиторий ${owner}/${repo} не найден или токену не выдан доступ к нему.` };
    }
    if (!res.ok) {
      return { ok: false, error: `Ошибка GitHub API (${res.status}).` };
    }

    const repoData = await res.json();
    const targetBranch = branch?.trim() || repoData.default_branch || 'main';
    if (repoData.permissions && repoData.permissions.push === false) {
      return {
        ok: false,
        error: 'У токена только права на чтение. Нужны права Contents: Read and write.',
      };
    }

    return {
      ok: true,
      owner,
      repo,
      branch: targetBranch,
      fullName: repoData.full_name,
    };
  } catch {
    return { ok: false, error: 'Не удалось подключиться к GitHub API. Проверьте сеть.' };
  }
}

export async function fetchWishesFromGitHub(config) {
  try {
    return await readCatalog(config);
  } catch {
    return { ok: false, error: 'Не удалось прочитать список на GitHub. Проверьте соединение и файл wishes.json.' };
  }
}

async function readCatalog({ token, owner, repo, branch }) {
  const url = `${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(
    DATA_PATH
  )}?ref=${encodeURIComponent(branch)}`;

  const res = await fetch(url, {
    headers: authHeaders(token),
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });

  if (res.status === 404) {
    return { ok: true, data: null, sha: null };
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: body.message || `Не удалось прочитать ${DATA_PATH} (${res.status})`,
    };
  }

  const file = await res.json();
  const parsed = JSON.parse(base64ToUtf8(file.content || ''));
  if (!file.sha || !validCatalog(parsed)) {
    return { ok: false, error: 'Неверный формат списка. Запись остановлена.' };
  }
  return { ok: true, data: parsed, sha: file.sha };
}

export async function saveWishesToGitHub(config, wishlistData, message = 'Update wishlist items', knownSha = null) {
  const { token, owner, repo, branch } = config;
  // null is allowed only for creation. Never borrow a newer SHA for an older payload.
  const sha = knownSha;
  if (!validCatalog(wishlistData)) return { ok: false, error: 'Проверьте данные подарков.' };

  const jsonContent = JSON.stringify(wishlistData, null, 2) + '\n';
  const payload = {
    message,
    content: utf8ToBase64(jsonContent),
    branch,
    ...(sha ? { sha } : {}),
  };

  const url = `${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(
    DATA_PATH
  )}`;

  const putFile = async (bodyPayload) => {
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(18000),
    });
    return res;
  };

  const res = await putFile(payload);
  if (res.status === 409) {
    return { ok: false, conflict: true, error: 'Список успел измениться. Повторите сохранение.' };
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return {
      ok: false,
      error:
        res.status === 403
          ? 'Недостаточно прав у токена (нужно Contents: Read and write).'
          : errBody.message || `Ошибка сохранения в GitHub (${res.status}).`,
    };
  }

  const saved = await res.json();
  return {
    ok: true,
    sha: saved.content?.sha || null,
    commitUrl: saved.commit?.html_url || '',
  };
}

async function compressImageBlob(fileOrBlob, maxDim = 1200) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(fileOrBlob);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve({ blob, ext: 'webp' });
            return;
          }
          canvas.toBlob(
            (pngBlob) => {
              if (pngBlob) resolve({ blob: pngBlob, ext: 'png' });
              else reject(new Error('Canvas compression failed'));
            },
            'image/png'
          );
        },
        'image/webp',
        0.86
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Не удалось прочитать изображение'));
    };
    img.src = objectUrl;
  });
}

export async function uploadImageToGitHub(config, fileOrBlob, baseName = 'wish') {
  const { token, owner, repo, branch } = config;
  try {
    const { blob, ext } = await compressImageBlob(fileOrBlob);
    const buffer = await blob.arrayBuffer();
    const safeSlug = String(baseName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'wish';

    const filePath = `assets/uploads/${safeSlug}-${Date.now()}.${ext}`;
    const url = `${GH_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(
      filePath
    )}`;

    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `Upload gift image ${filePath}`,
        content: arrayBufferToBase64(buffer),
        branch,
      }),
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return {
        ok: false,
        error: errBody.message || `Не удалось загрузить картинку (${res.status})`,
      };
    }

    return {
      ok: true,
      path: filePath,
      rawUrl: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(
        repo
      )}/${encodeURIComponent(branch)}/${filePath}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Ошибка обработки изображения',
    };
  }
}

export function buildRawAssetFallback(relativePath, config) {
  if (!relativePath || !relativePath.startsWith('assets/')) return '';
  if (!config?.owner || !config?.repo) return '';
  const branch = config.branch || 'main';
  return `https://raw.githubusercontent.com/${encodeURIComponent(config.owner)}/${encodeURIComponent(
    config.repo
  )}/${encodeURIComponent(branch)}/${relativePath}`;
}
