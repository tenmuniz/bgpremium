const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  // allow client to read filename/content-type
  'Access-Control-Expose-Headers': 'Content-Disposition, Content-Type',
};

interface BGCredentials {
  username: string;
  password: string;
}

const getDefaultCredentials = (): BGCredentials | null => {
  const username = Deno.env.get('BG_DEFAULT_USERNAME') ?? '';
  const password = Deno.env.get('BG_DEFAULT_PASSWORD') ?? '';
  if (!username.trim() || !password) return null;
  return { username: username.trim(), password };
};

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';

const looksLikeLoginPage = (html: string) =>
  /name=["']password["']|option\s*=\s*com_users|task\s*=\s*user\.login/i.test(html);

const getSetCookie = (res: Response): string[] => {
  // Deno may expose getSetCookie(); fallback to single header.
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  const multi = anyHeaders.getSetCookie?.();
  if (multi?.length) return multi;
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
};

const mergeCookies = (cookieJar: Map<string, string>, setCookieHeaders: string[]) => {
  for (const raw of setCookieHeaders) {
    const first = raw.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name) continue;
    cookieJar.set(name, value);
  }
};

const cookieHeader = (cookieJar: Map<string, string>) =>
  Array.from(cookieJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

const fetchWithCookies = async (
  input: string,
  init: RequestInit & { cookieJar: Map<string, string> }
): Promise<Response> => {
  const { cookieJar, ...rest } = init;
  const headers = new Headers(rest.headers ?? undefined);
  const cookie = cookieHeader(cookieJar);
  if (cookie) headers.set('Cookie', cookie);

  const res = await fetch(input, { ...rest, headers });
  mergeCookies(cookieJar, getSetCookie(res));
  return res;
};

const followRedirects = async (
  res: Response,
  cookieJar: Map<string, string>,
  origin: string,
  max = 6
): Promise<Response> => {
  let current = res;
  let i = 0;
  while (i < max && [301, 302, 303, 307, 308].includes(current.status)) {
    const location = current.headers.get('location');
    if (!location) break;
    const nextUrl = new URL(location, origin).toString();
    current = await fetchWithCookies(nextUrl, {
      method: 'GET',
      redirect: 'manual',
      cookieJar,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
    });
    i++;
  }
  return current;
};

const attemptJoomlaLogin = async (origin: string, cookieJar: Map<string, string>, credentials: BGCredentials) => {
  const loginUrl = `${origin}/component/users/?view=login&Itemid=437`;

  const loginPageRes = await fetchWithCookies(loginUrl, {
    method: 'GET',
    redirect: 'manual',
    cookieJar,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
    },
  });
  const loginPageHtml = await loginPageRes.text();

  const tokenMatch = loginPageHtml.match(
    /<input[^>]+type=["']hidden["'][^>]+name=["']([a-f0-9]{32})["'][^>]+value=["']1["'][^>]*>/i
  );
  const csrfTokenName = tokenMatch?.[1];

  const returnMatch = loginPageHtml.match(/<input[^>]+name=["']return["'][^>]+value=["']([^"']+)["'][^>]*>/i);
  const returnValue = returnMatch?.[1];

  const formActionMatch = loginPageHtml.match(/<form[^>]+action=["']([^"']+)["'][^>]*>/i);
  const formAction = formActionMatch?.[1]
    ? new URL(formActionMatch[1], origin).toString()
    : `${origin}/index.php?option=com_users&task=user.login`;

  const params = new URLSearchParams();
  params.set('username', credentials.username);
  params.set('password', credentials.password);
  params.set('option', 'com_users');
  params.set('task', 'user.login');
  if (returnValue) params.set('return', returnValue);
  if (csrfTokenName) params.set(csrfTokenName, '1');

  const loginRes = await fetchWithCookies(formAction, {
    method: 'POST',
    redirect: 'manual',
    cookieJar,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: origin,
      Referer: loginUrl,
    },
    body: params.toString(),
  });

  await followRedirects(loginRes, cookieJar, origin);
};

const extractDownloadForm = (html: string, origin: string, pageUrl: string) => {
  // Find a form that likely triggers a download.
  const forms = [...html.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/gi)];
  const pick = forms
    .map((m) => m[0])
    .find((f) => /download|baixar|jdownloads|task|FormData/i.test(f));

  const formHtml = pick ?? null;
  if (!formHtml) return null;

  const actionMatch = formHtml.match(/action=["']([^"']+)["']/i);
  const methodMatch = formHtml.match(/method=["']([^"']+)["']/i);
  const actionRaw = actionMatch?.[1] ?? pageUrl;
  const action = new URL(actionRaw, origin).toString();
  const method = (methodMatch?.[1] ?? 'POST').toUpperCase();

  const inputs = [...formHtml.matchAll(/<input[^>]+>/gi)];
  const params = new URLSearchParams();

  for (const input of inputs) {
    const tag = input[0];
    const name = tag.match(/name=["']([^"']+)["']/i)?.[1];
    if (!name) continue;
    const value = tag.match(/value=["']([^"']*)["']/i)?.[1] ?? '';
    params.set(name, value);
  }

  return { action, method, params };
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const startedAt = Date.now();
    const { url, credentials } = (await req.json()) as {
      url?: string;
      credentials?: BGCredentials;
    };

    if (!url) {
      return new Response(JSON.stringify({ error: 'URL é obrigatória' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const targetUrl = new URL(url);
    const origin = `${targetUrl.protocol}//${targetUrl.host}`;
    const cookieJar = new Map<string, string>();

    const fallbackCredentials = getDefaultCredentials();
    const resolvedCredentials =
      credentials?.username && credentials?.password ? credentials : fallbackCredentials ?? undefined;

    if (resolvedCredentials?.username && resolvedCredentials?.password) {
      await attemptJoomlaLogin(origin, cookieJar, resolvedCredentials);
      console.log('download-bg: login concluído', { elapsedMs: Date.now() - startedAt });
    }

    // Load the file-page HTML (with cookies) – may require login.
    const pageRes = await fetchWithCookies(url, {
      method: 'GET',
      redirect: 'manual',
      cookieJar,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
    });

    const finalPageRes = await followRedirects(pageRes, cookieJar, origin);
    console.log('download-bg: página carregada', { elapsedMs: Date.now() - startedAt, status: finalPageRes.status });
    if (!finalPageRes.ok) {
      return new Response(JSON.stringify({ error: `Erro ao acessar página: ${finalPageRes.status}` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const html = await finalPageRes.text();
    if (looksLikeLoginPage(html)) {
      return new Response(
        JSON.stringify({
          error: resolvedCredentials?.username
            ? 'Não foi possível autenticar (verifique usuário/senha).'
            : 'A página exige login. Credenciais não configuradas.',
        }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const downloadForm = extractDownloadForm(html, origin, url);
    if (!downloadForm) {
      return new Response(JSON.stringify({ error: 'Formulário de download não encontrado.' }), {
        status: 422,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Perform the POST that actually returns the file.
    const downloadRes = await fetchWithCookies(downloadForm.action, {
      method: downloadForm.method,
      redirect: 'manual',
      cookieJar,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/pdf,application/octet-stream,*/*',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: origin,
        Referer: url,
      },
      body: downloadForm.params.toString(),
    });

    const finalDownloadRes = await followRedirects(downloadRes, cookieJar, origin);
    console.log('download-bg: resposta do PDF recebida', {
      elapsedMs: Date.now() - startedAt,
      status: finalDownloadRes.status,
      contentLength: finalDownloadRes.headers.get('content-length'),
    });
    if (!finalDownloadRes.ok) {
      const txt = await finalDownloadRes.text();
      return new Response(JSON.stringify({ error: `Erro ao baixar arquivo: ${finalDownloadRes.status}`, details: txt }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const contentType = finalDownloadRes.headers.get('content-type') ?? 'application/octet-stream';
    const contentDisposition = finalDownloadRes.headers.get('content-disposition') ?? 'attachment';

    return new Response(finalDownloadRes.body, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Erro desconhecido';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
