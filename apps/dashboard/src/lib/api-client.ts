export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";
export const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/, "");
export const SESSION_REFRESH_EVENT = "novachat:session-refreshed";
let refreshPromise: Promise<unknown> | null = null;

type ApiSuccess<T> = {
  success: true;
  data: T;
};

type ApiFailure = {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

type ApiRequestOptions = {
  tenantId?: string;
  signal?: AbortSignal;
  anonymous?: boolean;
};

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, failure: ApiFailure) {
    super(failure.error.message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = failure.error.code;
    this.details = failure.error.details;
  }
}

function isApiSuccess<T>(payload: unknown): payload is ApiSuccess<T> {
  return Boolean(
    payload &&
    typeof payload === "object" &&
    "success" in payload &&
    payload.success === true &&
    "data" in payload
  );
}

function isApiFailure(payload: unknown): payload is ApiFailure {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("success" in payload) ||
    payload.success !== false ||
    !("error" in payload)
  )
    return false;
  const error = payload.error;
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim()
  );
}

function responseError(status: number) {
  const messages: Record<number, string> = {
    400: "Some information is invalid. Please check the form and try again.",
    401: "Your session has expired. Please sign in again.",
    403: "You do not have permission to perform this action.",
    404: "The requested item could not be found.",
    409: "This conflicts with an existing record. Please check your details.",
    429: "Too many requests. Please wait a moment and try again."
  };
  return new ApiClientError(status, {
    success: false,
    error: {
      code: "HTTP_ERROR",
      message:
        messages[status] ??
        `The server could not complete your request (HTTP ${status}). Please try again.`
    }
  });
}

function parseResponseBody(body: string) {
  if (!body) {
    return null;
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

function createHeaders(initHeaders: HeadersInit | undefined, options: ApiRequestOptions) {
  const headers = new Headers(initHeaders);

  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  if (options.tenantId) {
    headers.set("x-tenant-id", options.tenantId);
  }

  headers.set("x-novachat-csrf", "same-origin");

  return headers;
}

const refreshExemptPaths = new Set([
  "/auth/login",
  "/auth/register",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/verify-email",
  "/auth/resend-verification",
  "/auth/refresh"
]);

async function request<T>(
  path: string,
  init: RequestInit = {},
  retry = true,
  options: ApiRequestOptions = {}
): Promise<T> {
  const url = `${API_URL}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      ...(options.signal ? { signal: options.signal } : {}),
      credentials: options.anonymous ? "omit" : "include",
      headers: createHeaders(init.headers, options)
    });
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError"))
      throw error;
    throw new ApiClientError(0, {
      success: false,
      error: {
        code: "NETWORK_ERROR",
        message:
          "Cannot reach the server. Check your connection and that the API is running, then try again."
      }
    });
  }

  if (response.status === 401 && retry && !options.anonymous && !refreshExemptPaths.has(path)) {
    // Parallel expired requests must share one refresh-token rotation.
    refreshPromise ??= request("/auth/refresh", { method: "POST" }, false).finally(() => {
      refreshPromise = null;
    });
    await refreshPromise;
    options.signal?.throwIfAborted();
    return request<T>(path, init, false, options);
  }

  const responseBody = parseResponseBody(await response.text());

  if (!response.ok) {
    if (isApiFailure(responseBody)) {
      throw new ApiClientError(response.status, responseBody);
    }

    throw responseError(response.status);
  }

  if (isApiFailure(responseBody)) {
    throw new ApiClientError(response.status, responseBody);
  }

  if (!isApiSuccess<T>(responseBody)) {
    throw new ApiClientError(response.status, {
      success: false,
      error: {
        code: "INVALID_RESPONSE",
        message: "The server returned an unexpected response. Please try again."
      }
    });
  }

  if (path === "/auth/refresh" && typeof window !== "undefined") {
    window.dispatchEvent(new Event(SESSION_REFRESH_EVENT));
  }
  return responseBody.data;
}

export const apiClient = {
  put: <T>(path: string, body: unknown, options: ApiRequestOptions = {}) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }, true, options),
  get: <T>(path: string, options: ApiRequestOptions = {}) => request<T>(path, {}, true, options),
  post: <T>(path: string, body?: unknown, options: ApiRequestOptions = {}) =>
    request<T>(
      path,
      body
        ? {
            method: "POST",
            body: JSON.stringify(body)
          }
        : { method: "POST" },
      true,
      options
    ),
  patch: <T>(path: string, body?: unknown, options: ApiRequestOptions = {}) =>
    request<T>(
      path,
      body
        ? {
            method: "PATCH",
            body: JSON.stringify(body)
          }
        : { method: "PATCH" },
      true,
      options
    ),
  delete: <T>(path: string, options: ApiRequestOptions = {}) =>
    request<T>(path, { method: "DELETE" }, true, options)
};
