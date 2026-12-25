import { accountEntry, safeAccountReturn } from "./account-navigation";

/** Private browser routes only. Unload session data without replaying the request. */
export async function sessionFetch(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  if (response.status === 401 && !init?.signal?.aborted) {
    window.location.replace(accountEntry("/login", safeAccountReturn(window.location.pathname)));
  }
  return response;
}
