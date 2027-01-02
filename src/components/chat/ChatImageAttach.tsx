import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { VISION_DEFAULTS } from '../../data/runtimeDefaults';
import { chatImageUrl, type ChatImageAttachment } from '../../utils/chatImages';

export interface ChatImageAttachHandle {
  attachFile: (file: File | undefined) => Promise<void>;
}

interface ChatImageAttachProps {
  images: ChatImageAttachment[];
  disabled?: boolean;
  onChange: (images: ChatImageAttachment[]) => void;
  onError: (message: string) => void;
  ref?: Ref<ChatImageAttachHandle>;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 8192;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    for (let i = 0; i < chunk.length; i++) binary += String.fromCharCode(chunk[i]);
  }
  return btoa(binary);
}

export function isChatImageFile(file: File | null | undefined): file is File {
  if (!file) return false;
  const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
  if (type.startsWith('image/')) return true;
  const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
  return name.endsWith('.jpg')
    || name.endsWith('.jpeg')
    || name.endsWith('.png')
    || name.endsWith('.webp')
    || name.endsWith('.gif');
}

function firstImageFromFileList(files: FileList | null | undefined): File | undefined {
  if (!files) return undefined;
  for (let i = 0; i < files.length; i++) {
    const file = files.item(i);
    if (isChatImageFile(file)) return file;
  }
  return undefined;
}

export function firstChatImageFile(data: DataTransfer | null | undefined): File | undefined {
  if (!data) return undefined;
  const fromFiles = firstImageFromFileList(data.files);
  if (fromFiles) return fromFiles;
  const items = data.items;
  if (!items) return undefined;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (isChatImageFile(file)) return file;
  }
  return undefined;
}

export function dataTransferMayContainFiles(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (data.files && data.files.length > 0) return true;
  const types = data.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

function chatImageMimeType(file: File): string {
  const type = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/png' || type === 'image/webp' || type === 'image/gif') {
    return type;
  }
  const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.gif')) return 'image/gif';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  return type || 'image/jpeg';
}

export async function attachChatImageFile(
  file: File,
  onChange: (images: ChatImageAttachment[]) => void,
  onError: (message: string) => void
): Promise<void> {
  try {
    const response = await fetch('/api/chat/images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: chatImageMimeType(file),
        dataBase64: await fileToBase64(file)
      })
    });
    const payload: unknown = await response.json();
    const record = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload as { error?: string; image?: ChatImageAttachment }
      : {};
    if (!response.ok || !record.image) {
      throw new Error(record.error || 'The image could not be attached.');
    }
    onChange([record.image].slice(0, VISION_DEFAULTS.maxImagesPerTurn));
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : 'The image could not be attached.');
  }
}

export function ChatImageAttach({ images, disabled = false, onChange, onError, ref }: ChatImageAttachProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const attachLock = useRef(false);

  const attachFile = async (file: File | undefined) => {
    if (!file || disabled || attachLock.current) return;
    attachLock.current = true;
    setBusy(true);
    try {
      await attachChatImageFile(file, onChange, onError);
    } finally {
      attachLock.current = false;
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  useImperativeHandle(ref, () => ({ attachFile }));

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="hidden"
        onChange={(event) => void attachFile(event.target.files?.[0])}
      />
      <button
        type="button"
        data-testid="attach-chat-image"
        disabled={disabled || busy}
        onClick={() => inputRef.current?.click()}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-accent cursor-pointer disabled:opacity-40"
      >
        <ImagePlus className="w-3.5 h-3.5" />
        {busy ? 'Attaching...' : 'Image'}
      </button>
      {images.map((image) => (
        <span key={image.id} className="inline-flex items-center gap-1 rounded-md border border-zinc-300 dark:border-zinc-700 overflow-hidden">
          <img src={chatImageUrl(image.id)} alt={image.fileName} className="h-8 w-8 object-cover" />
          <button
            type="button"
            aria-label={`Remove ${image.fileName}`}
            onClick={() => onChange(images.filter((item) => item.id !== image.id))}
            className="p-1 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
    </div>
  );
}
