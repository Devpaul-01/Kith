/** A failure whose message is written for the person uploading. */
export class UploadError extends Error {
  name = 'UploadError';
}

/**
 * PUTs a file to a signed Storage URL.
 *
 * The bytes are read into memory first: Android pickers can hand over a file
 * (often a cloud-backed gallery photo) that fails only once the browser streams
 * it, which looks like a network error and never reaches Storage.
 */
export async function putToSignedUrl(uploadUrl: string, file: File): Promise<void> {
  let body: ArrayBuffer;
  try {
    body = await file.arrayBuffer();
  } catch {
    throw new UploadError('Your device could not open that file. Download it to your phone, then choose it again.');
  }

  const send = () => fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body });
  let res: Response;
  let retried = false;
  try {
    res = await send();
  } catch {
    retried = true;
    try {
      res = await send();
    } catch {
      throw new UploadError('Upload failed. Check your connection and try again.');
    }
  }

  if (res.ok) return;
  // The first attempt can reach Storage even though its response was lost.
  if (retried && /already exists|duplicate/i.test(await res.text())) return;
  throw new UploadError('Storage upload failed. Please try again.');
}
