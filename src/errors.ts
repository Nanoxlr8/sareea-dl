/**
 * Why a download stopped, as a short code. The engine and the main process only ever send codes; the interface owns
 * the sentences (English and Arabic). The raw technical text travels separately and is shown in the details only.
 */

export const ERROR_CODES = [
  /** 410, or 403 on a link that worked before: the link needs renewing. */
  'expired',
  /** 403 on a link that never worked. */
  'forbidden',
  /** 401 or 407-like refusal: the site wants a sign-in. */
  'auth',
  /** The link answered with a web page (often a sign-in page) where a file was expected. */
  'webPage',
  /** 404. */
  'notFound',
  /** Size or version on the server no longer match the partial data. */
  'changed',
  /** No connection to the server (refused, reset, timed out, no network). */
  'network',
  /** The server name could not be looked up. */
  'dns',
  /** The secure connection failed (certificate or handshake). */
  'tls',
  /** The proxy could not be reached or refused. */
  'proxy',
  /** The server answered with an error (5xx, 429, an unusable reply, endless redirects). */
  'server',
  /** Not enough free space, or the disk filled up. */
  'diskFull',
  /** The folder or file cannot be written. */
  'folder',
  /** The progress file or partial file is locked by another program. */
  'fileLocked',
  /** SHA-256 differs from the expected one. */
  'hash',
  'unknown',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Things worth telling the user about a download that did not stop it. */
export type WarningCode =
  /** The server has no resume support: one connection, a pause starts over. */
  | 'single-connection'
  /** The server allows fewer connections than asked for; the engine adapted. */
  | 'fewer-connections'
  /** The saved progress did not fit the partial file: that part was fetched again. */
  | 'part-invalid';
