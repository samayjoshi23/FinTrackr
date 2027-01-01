/**
 * The OCR and PDF libraries are large, so they are not part of the app bundle: they are copied to
 * `assets/quick-add` at build time (angular.json) and fetched from our own site on first use.
 * The service worker then keeps them for offline use (ngsw-config.json).
 */
export const libraryUrl = (file: string) => new URL(`assets/quick-add/${file}`, document.baseURI).href;

export async function loadLibrary<T>(file: string): Promise<T> {
  const url = libraryUrl(file);
  return (await import(/* @vite-ignore */ url)) as T;
}
