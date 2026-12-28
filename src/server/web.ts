// Small helpers for the HTTP side of the server, without any state.

/** The requested path and query; undefined for a request line that is no valid path (`//`, `/\`) */
export function requestUrl(raw: string | undefined): URL | undefined {
  try {
    const url = new URL(raw ?? "/", "http://localhost");
    // "//host/path" would silently become another host with a different path
    return url.host === "localhost" ? url : undefined;
  } catch {
    return undefined;
  }
}
