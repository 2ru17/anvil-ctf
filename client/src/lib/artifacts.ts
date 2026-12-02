import { fetchLocalApi } from './apiClient';

async function artifactUrl(path: string): Promise<string> {
  const response = await fetchLocalApi(path);
  if (!response.ok) throw new Error(`File request failed (${response.status})`);
  return URL.createObjectURL(await response.blob());
}

export async function loadArtifactImage(src: string): Promise<HTMLImageElement> {
  const local = src.startsWith('blob:');
  const url = local ? src : await artifactUrl(src);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    if (!local) URL.revokeObjectURL(url);
  }
}

export async function downloadArtifact(file: { downloadUrl: string; name: string }): Promise<void> {
  const url = await artifactUrl(file.downloadUrl);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
