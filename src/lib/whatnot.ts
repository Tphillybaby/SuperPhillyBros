// The seller action supplies the server-side key. Return only fixed messages,
// never vendor responses, product data, or fetch errors containing credentials.
export async function checkWhatnotInventory(
  token: string | undefined,
  request: typeof fetch = fetch,
) {
  const key = token?.trim();
  if (!key) {
    return {
      ok: false,
      message:
        "Add WHATNOT_API_KEY as a Production secret in Vercel, then redeploy the store.",
    };
  }
  if (!/^wn_pat_tk_\S+$/.test(key)) {
    return {
      ok: false,
      message:
        "Check the Whatnot personal access token. Save just the token without quotes or the word Bearer.",
    };
  }

  try {
    const response = await request(
      "https://api.whatnot.com/seller-api/rest/v2/products",
      {
        method: "GET",
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      },
    );
    if (
      response.status === 200 &&
      response.headers.get("content-type")?.includes("application/json")
    ) {
      const data: unknown = await response.json();
      if (
        data &&
        typeof data === "object" &&
        !("error" in data && data.error) &&
        !("errors" in data && Array.isArray(data.errors) && data.errors.length)
      ) {
        return {
          ok: true,
          message: "Connected. Whatnot confirmed read access to your products.",
        };
      }
    }
    if (!response.bodyUsed) await response.body?.cancel();
    if (response.status === 401) {
      return {
        ok: false,
        message:
          "Whatnot rejected this token. Check whether it expired or was replaced.",
      };
    }
    if (response.status === 403) {
      return {
        ok: false,
        message:
          "Whatnot denied access. Check the token’s Read inventory permission.",
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        message: "Whatnot is limiting requests. Wait a minute and try again.",
      };
    }
    return {
      ok: false,
      message: "Whatnot did not confirm product access. Try again later.",
    };
  } catch {
    return {
      ok: false,
      message: "Couldn’t verify the Whatnot connection. Try again in a moment.",
    };
  }
}
