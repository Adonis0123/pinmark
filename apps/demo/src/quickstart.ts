// In your own project this import reads '@adonis0123/pinmark'. The workspace builds that package
// from this one.
import type { SendResult } from '@ua/sdk';
import { annotate } from '@ua/sdk';

const photo = document.querySelector<HTMLImageElement>('#photo')!;
const received = document.querySelector<HTMLElement>('#received')!;
const copied = document.querySelector<HTMLElement>('#copied')!;

document.querySelector('#send')!.addEventListener('click', async () => {
  let shown = false;
  await annotate(photo, {
    onSend: (result) => {
      show(result);
      shown = true;
    },
  });
  // 'sent' alone does not say so: the preview offers other outputs too, and `onSend` is not called
  // for them.
  if (shown) received.scrollIntoView();
});

document.querySelector('#copy')!.addEventListener('click', async () => {
  const reason = await annotate(photo);
  // The picture follows the text as a second copy or as a download, and 'sent' covers both.
  copied.textContent =
    reason === 'sent'
      ? 'Done. The text was copied, and the picture was copied after it or downloaded. Put both into your AI chat.'
      : 'Closed before the text and the picture had both left.';
});

function show({ text, image, attachments }: SendResult): void {
  const pictures = [image, ...attachments.map(({ blob }) => blob)].flatMap((blob) => {
    if (!blob) return [];
    const picture = new Image();
    picture.src = URL.createObjectURL(blob);
    picture.onload = () => URL.revokeObjectURL(picture.src);
    return [picture];
  });
  const markdown = document.createElement('pre');
  markdown.textContent = text;
  received.replaceChildren(
    ...(image ? [] : ['No image: its site does not allow reading the pixels.']),
    ...pictures,
    markdown,
  );
}
