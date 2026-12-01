export function ggufFixture(architecture = 'llama', pooling = false): Buffer {
  const u32 = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value);
    return bytes;
  };
  const u64 = (value: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
  };
  const text = (value: string) => {
    const bytes = Buffer.from(value);
    return Buffer.concat([u64(bytes.length), bytes]);
  };
  const entries = [
    Buffer.concat([text('general.architecture'), u32(8), text(architecture)])
  ];
  if (pooling) entries.push(Buffer.concat([text(`${architecture}.pooling_type`), u32(4), u32(1)]));
  return Buffer.concat([Buffer.from('GGUF'), u32(3), u64(0), u64(entries.length), ...entries]);
}
