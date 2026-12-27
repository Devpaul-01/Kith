/** A failure whose message is written for the person uploading. */
export class UploadError extends Error {
  name = 'UploadError';
}

function readWithFileReader(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Copies a picked file into memory. Call it as soon as the file is chosen: Android
 * can stop a page reading a picked file if it waits until the Upload button.
 */
export async function loadIntoMemory(file: File): Promise<File> {
  let cause = 'Error';
  for (const read of [() => file.arrayBuffer(), () => readWithFileReader(file)]) {
    try {
      return new File([await read()], file.name, { type: file.type, lastModified: file.lastModified });
    } catch (err) {
      cause = (err as Error)?.name || cause;
    }
  }
  throw new UploadError(`Your phone would not let Kith read that file (${cause}). Pick it from your Gallery app, or screenshot the photo and upload that.`);
}

/** PUTs a file to a signed Storage URL, retrying once if the connection drops. */
export async function putToSignedUrl(uploadUrl: string, file: File): Promise<void> {
  const body = await file.arrayBuffer();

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
