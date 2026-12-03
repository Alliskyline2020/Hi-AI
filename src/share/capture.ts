import { domToBlob } from "modern-screenshot";

const SITE = "https://hi-ai-iota.vercel.app";

export function shareUrl(path: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${SITE}${clean}`;
}

export function shareFilename(name: string): string {
  const safe = name.replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `Als-Blog-${safe || "page"}.png`;
}

export async function captureCard(node: HTMLElement): Promise<Blob> {
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const height = Math.max(node.scrollHeight, node.offsetHeight);
  let scale = 2;
  if (height * scale > 14000) scale = 1.5;
  if (height * scale > 14000) scale = 1;
  const paper = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() || "#faf8f4";
  const blob = await domToBlob(node, {
    width: 750,
    height,
    scale,
    backgroundColor: paper,
    maximumCanvasSize: 16384,
  });
  if (!blob || blob.size < 800) throw new Error("empty image");
  return blob;
}
