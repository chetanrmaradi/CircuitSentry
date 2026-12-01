const rawApiBaseUrl = (import.meta.env.VITE_API_URL ?? "")
  .trim()
  .replace(/\/+$/, "")
  .replace(/\/api$/i, "");

export const API_BASE_URL = rawApiBaseUrl;

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export async function parseJsonResponse<T>(
  response: Response,
  endpoint: string
): Promise<T> {
  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");

  if (!response.ok) {
    let serverError = "";
    if (isJson) {
      try {
        const body = (await response.json()) as { error?: string };
        if (typeof body.error === "string" && body.error.trim().length > 0) {
          serverError = body.error.trim();
        }
      } catch {
        // Ignore malformed error body and fall back to status text.
      }
    }

    if (response.status === 404 && import.meta.env.PROD && !API_BASE_URL) {
      throw new Error(
        `VITE_API_URL is not configured for production (${endpoint} returned 404).`
      );
    }

    throw new Error(
      serverError || `${endpoint} failed with HTTP ${response.status}.`
    );
  }

  if (!isJson) {
    throw new Error(
      `Expected JSON from ${endpoint}, received "${contentType || "unknown"}". Check VITE_API_URL.`
    );
  }

  return (await response.json()) as T;
}
