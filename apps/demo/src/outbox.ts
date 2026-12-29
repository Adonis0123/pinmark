import type { ImageAsset, OutputPayload } from '@ua/core';

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function createOutbox(body: HTMLElement) {
  let urls: string[] = [];
  const picture = (blob: Blob) => {
    const img = make('img');
    img.alt = '发送的图片';
    img.src = URL.createObjectURL(blob);
    urls.push(img.src);
    return img;
  };
  const references = (files: Array<{ blob: Blob; filename: string }>) => {
    const list = make('div');
    list.className = 'references';
    for (const { blob, filename } of files) {
      const figure = make('figure');
      figure.append(picture(blob), make('figcaption', filename));
      list.append(figure);
    }
    return [make('h4', '参考图'), list];
  };
  const asset = (image: ImageAsset) =>
    image.kind === 'blob' ? picture(image.blob) : make('p', `图片以链接发送：${image.url}`);

  function clear(): void {
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls = [];
    body.replaceChildren(make('p', '还没有发送过内容。添加标注后点标注工具栏里的蓝色按钮，这里会显示实际发出的内容。'));
  }

  function show(label: string, payload: OutputPayload): void {
    clear();
    const parts: HTMLElement[] = [make('h3', label)];
    if (payload.kind === 'image') parts.push(asset(payload.image));
    if (payload.kind === 'bundle') {
      if (payload.annotatedPng) parts.push(picture(payload.annotatedPng));
      if (payload.cleanAsset) parts.push(asset(payload.cleanAsset));
    }
    if (payload.kind === 'bundle' && payload.attachments?.length) {
      parts.push(...references(payload.attachments));
    }
    if (payload.kind === 'text' || payload.kind === 'bundle') parts.push(make('pre', payload.text));
    if (payload.kind === 'json') parts.push(make('pre', JSON.stringify(payload.data, null, 2)));
    if (payload.kind === 'multipart') {
      const attached = payload.files.filter((file) => file.assetId !== undefined);
      const own = payload.files.filter((file) => file.assetId === undefined);
      parts.push(...own.map((file) => picture(file.blob)));
      if (attached.length > 0) parts.push(...references(attached));
      parts.push(make('pre', JSON.stringify(payload.metadata, null, 2)));
    }
    body.replaceChildren(...parts);
  }

  clear();
  return { show };
}
