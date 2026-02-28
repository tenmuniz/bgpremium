

## Plan: Share PDF via WhatsApp after download

After downloading the PDF blob, use the **Web Share API** (`navigator.share`) to trigger the native share sheet on mobile. This lets the user share the file directly to WhatsApp (or any other app).

### Implementation (single file: `src/components/BGChecker.tsx`)

**Modify `handleDirectDownload`** (lines 220-229):

1. After obtaining the blob and filename, create a `File` object from the blob.
2. Check if `navigator.canShare({ files: [file] })` is supported (mobile browsers).
3. If supported, call `navigator.share({ files: [file], title: filename })` to open the native share sheet.
4. If share is not supported (desktop), fall back to the current download-via-anchor behavior.
5. Update the success toast accordingly ("Download e compartilhamento" vs "Download iniciado").

```typescript
const file = new File([blob], filename, { type: 'application/pdf' });

if (navigator.canShare && navigator.canShare({ files: [file] })) {
  // Mobile: share (includes download option + WhatsApp)
  await navigator.share({ files: [file], title: filename });
  toast.success('PDF compartilhado!');
} else {
  // Desktop fallback: direct download
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);
  toast.success('Download iniciado');
}
```

This is a single-file change, ~10 lines modified. No backend changes needed.

