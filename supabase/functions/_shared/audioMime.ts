// #4847 calls: the audio type from the file's own first bytes. PressOne sends WAV, and a WAV
// labelled audio/mpeg is misread by the transcribe model and by browsers on Play.
export function audioMimeType(bytes: Uint8Array): string {
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") {
    return "audio/wav";
  }
  if (bytes.length >= 4 && ascii(0, 4) === "OggS") return "audio/ogg";
  if (bytes.length >= 4 && ascii(0, 4) === "fLaC") return "audio/flac";
  return "audio/mpeg";
}
