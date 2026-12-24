const MB = 1024 * 1024;

/**
 * What is wrong with a chosen file, or null. Only saves people a pointless wait:
 * the server checks the file itself again.
 */
export function uploadProblem(
  file: { name: string; size: number; type: string },
  maxBytes: number,
): string | null {
  if (/^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    return 'HEIC photos are not supported. Save the photo as a JPEG and choose that.';
  }
  if (file.size > maxBytes) {
    // Rounded up, so a file just over the limit does not read as exactly the limit.
    const size = Math.ceil((file.size / MB) * 10) / 10;
    return `This file is ${size} MB. The limit is ${Math.round(maxBytes / MB)} MB.`;
  }
  return null;
}
