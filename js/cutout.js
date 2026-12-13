/**
 * Client-side studio background detector & edge flood-fill cutout engine.
 * Turns white/uniform studio product photos into transparent floating cutouts
 * without damaging white details inside the product silhouette.
 */

function colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function sampleCornerBg(data, width, height) {
  const points = [
    [2, 2],
    [width - 3, 2],
    [2, height - 3],
    [width - 3, height - 3],
    [Math.floor(width / 2), 2],
    [2, Math.floor(height / 2)],
    [width - 3, Math.floor(height / 2)],
  ];

  const samples = [];
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const idx = (y * width + x) * 4;
    if (data[idx + 3] < 200) {
      return { alreadyTransparent: true };
    }
    samples.push([data[idx], data[idx + 1], data[idx + 2]]);
  }

  if (samples.length < 4) return { isUniformStudio: false };

  const avg = samples.reduce(
    (acc, c) => [acc[0] + c[0] / samples.length, acc[1] + c[1] / samples.length, acc[2] + c[2] / samples.length],
    [0, 0, 0]
  );

  // Check if border samples agree closely (uniform studio background)
  let matching = 0;
  for (const [r, g, b] of samples) {
    if (colorDist(r, g, b, avg[0], avg[1], avg[2]) < 26) {
      matching += 1;
    }
  }

  const lum = 0.299 * avg[0] + 0.587 * avg[1] + 0.114 * avg[2];
  const sat = Math.max(...avg) - Math.min(...avg);

  // Uniform light studio background or clean flat studio color
  const isUniformStudio = matching >= 5 && (lum > 205 || sat < 24);
  return {
    alreadyTransparent: false,
    isUniformStudio,
    bg: avg,
    isLightStudio: lum > 210 && sat < 30,
  };
}

function trimTransparentBounds(canvas) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, width, height);
  const { data } = imgData;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = data[(y * width + x) * 4 + 3];
      if (a > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) return canvas;

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const pad = Math.round(Math.max(cropW, cropH) * 0.04);

  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, cropW + pad * 2);
  const sh = Math.min(height - sy, cropH + pad * 2);

  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

export function removeStudioBackgroundFromImage(img, maxDim = 1100) {
  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;
  if (!width || !height) return { cutoutDone: false, reason: 'invalid' };

  if (width > maxDim || height > maxDim) {
    const ratio = Math.min(maxDim / width, maxDim / height);
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);

  let imgData;
  try {
    imgData = ctx.getImageData(0, 0, width, height);
  } catch {
    return { cutoutDone: false, reason: 'cors-tainted' };
  }

  const { data } = imgData;
  const probe = sampleCornerBg(data, width, height);

  if (probe.alreadyTransparent) {
    return { cutoutDone: true, alreadyTransparent: true, canvas: trimTransparentBounds(canvas) };
  }
  if (!probe.isUniformStudio) {
    return { cutoutDone: false, reason: 'complex-bg' };
  }

  const [bgR, bgG, bgB] = probe.bg;
  const hardThresh = probe.isLightStudio ? 30 : 24;
  const softThresh = probe.isLightStudio ? 52 : 40;
  const total = width * height;
  const visited = new Uint8Array(total);
  const isBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (idx) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p = idx * 4;
    const dist = colorDist(data[p], data[p + 1], data[p + 2], bgR, bgG, bgB);
    if (dist <= hardThresh) {
      isBg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    tryPush(x);
    tryPush((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    tryPush(y * width);
    tryPush(y * width + (width - 1));
  }

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % width;
    const y = (cur - x) / width;

    if (x > 0) tryPush(cur - 1);
    if (x < width - 1) tryPush(cur + 1);
    if (y > 0) tryPush(cur - width);
    if (y < height - 1) tryPush(cur + width);
  }

  // Require enough removed pixels (5%..95%) to avoid false cuts
  if (tail < total * 0.04 || tail > total * 0.96) {
    return { cutoutDone: false, reason: 'threshold-mismatch' };
  }

  // Apply transparent alpha + 1px anti-aliased edge feathering
  for (let i = 0; i < total; i += 1) {
    if (isBg[i]) {
      data[i * 4 + 3] = 0;
      continue;
    }
    const x = i % width;
    const y = (i - x) / width;
    const touchesBg =
      (x > 0 && isBg[i - 1]) ||
      (x < width - 1 && isBg[i + 1]) ||
      (y > 0 && isBg[i - width]) ||
      (y < height - 1 && isBg[i + width]);

    if (touchesBg) {
      const p = i * 4;
      const dist = colorDist(data[p], data[p + 1], data[p + 2], bgR, bgG, bgB);
      if (dist < softThresh) {
        const factor = Math.max(0, Math.min(1, (dist - hardThresh) / (softThresh - hardThresh)));
        data[p + 3] = Math.round(data[p + 3] * factor * 0.85);
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return {
    cutoutDone: true,
    alreadyTransparent: false,
    canvas: trimTransparentBounds(canvas),
  };
}

export async function canvasToWebpOrPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve({ blob, ext: 'webp' });
          return;
        }
        canvas.toBlob((pngBlob) => {
          if (pngBlob) resolve({ blob: pngBlob, ext: 'png' });
          else reject(new Error('Failed to encode cutout image'));
        }, 'image/png');
      },
      'image/webp',
      0.9
    );
  });
}

function loadImageWithCors(url, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => {
      img.src = '';
      reject(new Error('timeout'));
    }, timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('load-error'));
    };
    img.src = url;
  });
}

export async function processBlobForCutout(fileOrBlob) {
  const objectUrl = URL.createObjectURL(fileOrBlob);
  try {
    const img = await loadImageWithCors(objectUrl, 5000);
    const cut = removeStudioBackgroundFromImage(img);
    if (!cut.cutoutDone) {
      return { cutoutDone: false, blob: fileOrBlob, isCutout: false };
    }
    const encoded = await canvasToWebpOrPngBlob(cut.canvas);
    return {
      cutoutDone: true,
      alreadyTransparent: cut.alreadyTransparent,
      blob: encoded.blob,
      ext: encoded.ext,
      isCutout: true,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function fetchImageViaExtension(imageUrl, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || document.documentElement?.dataset?.wishlistExt !== '1') {
      resolve(null);
      return;
    }
    const requestId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let done = false;
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      resolve(null);
    }, timeoutMs);
    const onMsg = (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (
        !msg ||
        msg.source !== 'wishlist-ext' ||
        msg.type !== 'WISHLIST_FETCH_IMAGE_RESULT' ||
        msg.requestId !== requestId
      ) {
        return;
      }
      if (done) return;
      done = true;
      cleanup();
      resolve(msg.result?.ok ? msg.result.dataUrl : null);
    };
    window.addEventListener('message', onMsg);
    window.postMessage(
      { source: 'wishlist-page', type: 'WISHLIST_FETCH_IMAGE', requestId, url: imageUrl },
      window.location.origin
    );
  });
}

export async function tryCutoutRemoteImageUrl(imageUrl) {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
    return { ok: false, reason: 'not-http' };
  }

  const candidates = [];
  const extDataUrl = await fetchImageViaExtension(imageUrl);
  if (extDataUrl) {
    candidates.push(extDataUrl);
  }
  candidates.push(`https://wsrv.nl/?url=${encodeURIComponent(imageUrl)}&output=png`);

  for (const candidateUrl of candidates) {
    try {
      const img = await loadImageWithCors(candidateUrl, 5000);
      const cut = removeStudioBackgroundFromImage(img);
      if (!cut.cutoutDone) {
        return { ok: false, reason: cut.reason || 'complex-bg' };
      }
      const encoded = await canvasToWebpOrPngBlob(cut.canvas);
      return {
        ok: true,
        blob: encoded.blob,
        ext: encoded.ext,
        alreadyTransparent: cut.alreadyTransparent,
      };
    } catch {
      // Try next candidate
    }
  }
  return { ok: false, reason: 'cors-blocked' };
}
