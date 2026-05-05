const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface BGItem {
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
}

interface BGResponse {
  success: boolean;
  items: BGItem[];
  todayBG: BGItem | null;
  lastBG: BGItem | null;
  auth?: {
    attempted: boolean;
    success: boolean;
  };
  error?: string;
}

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

// Mapa de meses em português (aceita 3 ou 4+ letras: MAI/MAIO, ABR/ABRIL, etc.)
const MONTHS_PT: Record<string, number> = {
  'JAN': 0, 'JANEIRO': 0,
  'FEV': 1, 'FEVEREIRO': 1,
  'MAR': 2, 'MARCO': 2, 'MARÇO': 2,
  'ABR': 3, 'ABRIL': 3,
  'MAI': 4, 'MAIO': 4,
  'JUN': 5, 'JUNHO': 5,
  'JUL': 6, 'JULHO': 6,
  'AGO': 7, 'AGOSTO': 7,
  'SET': 8, 'SETEMBRO': 8,
  'OUT': 9, 'OUTUBRO': 9,
  'NOV': 10, 'NOVEMBRO': 10,
  'DEZ': 11, 'DEZEMBRO': 11,
};

function parseDate(dateStr: string): Date | null {
  // Formato esperado: "20 JAN 2026" ou "4 MAIO 2026"
  const match = dateStr.match(/(\d{1,2})\s+([A-ZÇ]{3,9})\s+(\d{4})/i);
  if (!match) return null;

  const day = parseInt(match[1], 10);
  const month = MONTHS_PT[match[2].toUpperCase()];
  const year = parseInt(match[3], 10);

  if (month === undefined) return null;

  return new Date(year, month, day);
}

function extractBGItems(html: string, baseUrl: string): BGItem[] {
  const items: BGItem[] = [];

  const decodeHtml = (s: string) =>
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#039;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();

  const hasBGWord = (t: string) =>
    // Evita falsos positivos como "GABGOV" (contém "BG" no meio)
    /(?:^|\b)(?:ADIT\.?\s*)?BG\b/i.test(t);

  const hasBGNumber = (t: string) =>
    // Aceita variações comuns: "N.º", "Nº", "N°", "N 2", "BG N 2", etc.
    /\b(?:BG\s*)?(?:N\s*\.?\s*(?:º|°)?|Nº|N°)\s*(\d+)\b/i.test(t) ||
    /\bbg\s*[-_]?\s*n\s*[-_]?\s*(\d+)\b/i.test(t);

  const isLikelyBGTitle = (t: string) => hasBGWord(t) && hasBGNumber(t);

  const deriveTitleFromLink = (rawLink: string) => {
    try {
      const u = new URL(rawLink, baseUrl);
      const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
      const slug = last.replace(/\.html?$/i, '');
      const decoded = decodeURIComponent(slug);
      return decoded.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    } catch {
      const cleaned = rawLink.split('#')[0]?.split('?')[0] ?? rawLink;
      const last = cleaned.split('/').filter(Boolean).pop() ?? cleaned;
      const slug = last.replace(/\.html?$/i, '');
      try {
        return decodeURIComponent(slug).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      } catch {
        return slug.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
      }
    }
  };

  const looksLikeBGSlug = (rawLink: string) => {
    // Ex.: .../file/41101-bg-n-2-de-6-jan-2026.html
    // Ex.: .../file/41134-adit-bg-n-12-i-de-20-jan-2026-ordens-de-servico.html
    return /\/bg-e-adit\/file\//i.test(rawLink) && /(?:^|[\/-])(?:adit-)?bg-n-?\d+/i.test(rawLink);
  };

  const MONTHS_SLUG: Record<string, string> = {
    jan: 'JAN',
    fev: 'FEV',
    mar: 'MAR',
    abr: 'ABR',
    mai: 'MAI',
    jun: 'JUN',
    jul: 'JUL',
    ago: 'AGO',
    set: 'SET',
    out: 'OUT',
    nov: 'NOV',
    dez: 'DEZ',
  };

  const normalizeLink = (rawLink: string) => {
    let link = rawLink;
    if (!link.startsWith('http')) {
      const urlObj = new URL(baseUrl);
      if (link.startsWith('/')) {
        link = `${urlObj.protocol}//${urlObj.host}${link}`;
      } else {
        const basePath = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
        link = `${basePath}${link}`;
      }
    }
    return link;
  };

  const seen = new Set<string>();

  const pushItem = (titleRaw: string, rawLink: string) => {
    let title = decodeHtml(titleRaw);

    // Alguns links de BG no template podem vir com texto genérico (ex.: "Download")
    // Nesse caso, tentamos derivar um título a partir do slug do link.
    if (!isLikelyBGTitle(title)) {
      if (!looksLikeBGSlug(rawLink)) return;
      const derived = deriveTitleFromLink(rawLink);
      // Monta um título "melhor" para exibição e para extrações (data/número/isAdit)
      // mantendo a info do slug.
      title = derived;
    }

    const isAdit = /ADIT\.?\s*BG\b/i.test(title) || /(?:^|[\/-])adit[-_]/i.test(rawLink);

    // Extrai número do BG
    const numberMatch =
      title.match(/\b(?:BG\s*)?(?:N\s*\.?\s*(?:º|°)?|Nº|N°)\s*(\d+)\b/i) ||
      title.match(/\bbg\s*[-_]?\s*n\s*[-_]?\s*(\d+)\b/i) ||
      rawLink.match(/\bbg-n-?(\d+)\b/i);
    const number = numberMatch ? numberMatch[1] : null;

    // Extrai data (primeiro pelo título, depois tenta pelo slug do link)
    // Aceita mês em 3 letras (MAI) ou nome completo (MAIO, ABRIL, etc.)
    const MONTH_NORMALIZE: Record<string, string> = {
      JAN: 'JAN', JANEIRO: 'JAN',
      FEV: 'FEV', FEVEREIRO: 'FEV',
      MAR: 'MAR', MARCO: 'MAR', 'MARÇO': 'MAR',
      ABR: 'ABR', ABRIL: 'ABR',
      MAI: 'MAI', MAIO: 'MAI',
      JUN: 'JUN', JUNHO: 'JUN',
      JUL: 'JUL', JULHO: 'JUL',
      AGO: 'AGO', AGOSTO: 'AGO',
      SET: 'SET', SETEMBRO: 'SET',
      OUT: 'OUT', OUTUBRO: 'OUT',
      NOV: 'NOV', NOVEMBRO: 'NOV',
      DEZ: 'DEZ', DEZEMBRO: 'DEZ',
    };
    let dateStr: string | null = null;
    const dateMatch = title.match(/(\d{1,2})\s+([A-ZÇ]{3,9})\s+(\d{4})/i);
    if (dateMatch) {
      const monAbbr = MONTH_NORMALIZE[dateMatch[2].toUpperCase()];
      if (monAbbr) dateStr = `${dateMatch[1].padStart(2, '0')} ${monAbbr} ${dateMatch[3]}`;
    }
    if (!dateStr) {
      const slugMatch = rawLink.match(/-de-(\d{1,2})-([a-z]{3,9})-(\d{4})/i);
      if (slugMatch) {
        const m = MONTH_NORMALIZE[slugMatch[2].toUpperCase()] ?? MONTHS_SLUG[slugMatch[2].toLowerCase()];
        if (m) dateStr = `${slugMatch[1].padStart(2, '0')} ${m} ${slugMatch[3]}`;
      }
    }

    const link = normalizeLink(rawLink);
    if (seen.has(link)) return;
    seen.add(link);

    items.push({
      title,
      link,
      date: dateStr,
      isAdit,
      number,
    });
  };

  // 1) Prioriza links de arquivo (onde realmente ficam os BGs)
  const fileLinkRegex = /<a[^>]+href=["']([^"']*\/bg-e-adit\/file\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = fileLinkRegex.exec(html)) !== null) {
    pushItem(match[2], match[1]);
  }

  // 2) Fallback: alguns templates podem listar BGs sem cair no padrão acima
  const anyLinkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((match = anyLinkRegex.exec(html)) !== null) {
    const href = match[1];
    // evita capturar navegação de categorias/âncoras quando não há BG real
    if (!/\/bg-e-adit\//i.test(href)) continue;
    pushItem(match[2], href);
  }

  return items;
}

function findBGForDate(items: BGItem[], targetDate: Date, includeAdit: boolean): BGItem | null {
  const target = new Date(targetDate);
  target.setHours(0, 0, 0, 0);
  
  for (const item of items) {
    if (!item.date) continue;
    if (!includeAdit && item.isAdit) continue;
    
    const itemDate = parseDate(item.date);
    if (!itemDate) continue;
    
    if (itemDate.getTime() === target.getTime()) {
      return item;
    }
  }
  
  return null;
}

function findLastBG(items: BGItem[], includeAdit: boolean): BGItem | null {
  let lastItem: BGItem | null = null;
  let lastDate: Date | null = null;
  
  for (const item of items) {
    if (!item.date) continue;
    if (!includeAdit && item.isAdit) continue;
    
    const itemDate = parseDate(item.date);
    if (!itemDate) continue;
    
    if (!lastDate || itemDate > lastDate) {
      lastDate = itemDate;
      lastItem = item;
    }
  }
  
  return lastItem;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { url, includeAdit = false, credentials, targetDate } = await req.json() as {
      url?: string;
      includeAdit?: boolean;
      credentials?: BGCredentials;
      targetDate?: string;
    };

    if (!url) {
      return new Response(
        JSON.stringify({ success: false, error: 'URL é obrigatória' } as BGResponse),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Tenta HTTPS primeiro; se falhar, tenta HTTP como fallback
    console.log('Buscando BGs de:', url);

    const targetUrl = new URL(url);
    const origin = `${targetUrl.protocol}//${targetUrl.host}`;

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
        // take only first "name=value" before ';'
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
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(input, { ...rest, headers, signal: controller.signal });
        mergeCookies(cookieJar, getSetCookie(res));
        return res;
      } finally {
        clearTimeout(timeout);
      }
    };

    const followRedirects = async (
      res: Response,
      cookieJar: Map<string, string>,
      max = 6
    ): Promise<Response> => {
      let current = res;
      let i = 0;
      while (
        i < max &&
        [301, 302, 303, 307, 308].includes(current.status)
      ) {
        const location = current.headers.get('location');
        if (!location) break;
        const nextUrl = new URL(location, origin).toString();
        current = await fetchWithCookies(nextUrl, {
          method: 'GET',
          redirect: 'manual',
          cookieJar,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          },
        });
        i++;
      }
      return current;
    };

    const looksLikeLoginPage = (html: string) =>
      /name=["']password["']|option\s*=\s*com_users|task\s*=\s*user\.login/i.test(html);

    const cookieJar = new Map<string, string>();

    const fallbackCredentials = getDefaultCredentials();
    const resolvedCredentials =
      credentials?.username && credentials?.password ? credentials : fallbackCredentials ?? undefined;

    const attemptedAuth = Boolean(resolvedCredentials?.username && resolvedCredentials?.password);
    let authSuccess = false;

    // If credentials provided, attempt Joomla login first.
    if (resolvedCredentials?.username && resolvedCredentials?.password) {
      try {
        // O site usa Itemid específico para a tela de login
        const loginUrl = `${origin}/component/users/?view=login&Itemid=437`;
        const loginPageRes = await fetchWithCookies(loginUrl, {
          method: 'GET',
          redirect: 'manual',
          cookieJar,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
          },
        });
        const loginPageHtml = await loginPageRes.text();

        const tokenMatch = loginPageHtml.match(
          /<input[^>]+type=["']hidden["'][^>]+name=["']([a-f0-9]{32})["'][^>]+value=["']1["'][^>]*>/i
        );
        const csrfTokenName = tokenMatch?.[1];

        const returnMatch = loginPageHtml.match(
          /<input[^>]+name=["']return["'][^>]+value=["']([^"']+)["'][^>]*>/i
        );
        const returnValue = returnMatch?.[1];

        const formActionMatch = loginPageHtml.match(/<form[^>]+action=["']([^"']+)["'][^>]*>/i);
        const formAction = formActionMatch?.[1]
          ? new URL(formActionMatch[1], origin).toString()
          : `${origin}/index.php?option=com_users&task=user.login`;

        if (!csrfTokenName) {
          console.warn('Token CSRF não encontrado na página de login.');
        }

        const params = new URLSearchParams();
        params.set('username', resolvedCredentials.username);
        params.set('password', resolvedCredentials.password);
        params.set('option', 'com_users');
        params.set('task', 'user.login');
        if (returnValue) params.set('return', returnValue);
        if (csrfTokenName) params.set(csrfTokenName, '1');

        const loginRes = await fetchWithCookies(formAction, {
          method: 'POST',
          redirect: 'manual',
          cookieJar,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
            'Content-Type': 'application/x-www-form-urlencoded',
            'Origin': origin,
            'Referer': loginUrl,
          },
          body: params.toString(),
        });

        await followRedirects(loginRes, cookieJar);
      } catch (loginErr) {
        console.warn('Login falhou (cert/timeout), continuando sem autenticação:', loginErr instanceof Error ? loginErr.message : loginErr);
        // Continua sem autenticação – melhor retornar dados públicos do que falhar completamente
      }
    }

    // Tenta buscar a página – HTTPS primeiro, HTTP como fallback
    const fetchPage = async (pageUrl: string): Promise<Response> => {
      const res = await fetchWithCookies(pageUrl, {
        method: 'GET',
        redirect: 'manual',
        cookieJar,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
        },
      });
      return followRedirects(res, cookieJar);
    };

    let finalResponse: Response;
    try {
      finalResponse = await fetchPage(url);
    } catch (firstErr) {
      console.warn('HTTPS falhou, tentando HTTP:', firstErr instanceof Error ? firstErr.message : firstErr);
      const httpUrl = url.replace(/^https:/i, 'http:');
      finalResponse = await fetchPage(httpUrl);
    }

    if (!finalResponse.ok) {
      console.error('Erro ao buscar página:', finalResponse.status);
      return new Response(
        JSON.stringify({ 
          success: false, 
          error: `Erro ao acessar a página: ${finalResponse.status}` 
        } as BGResponse),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const html = await finalResponse.text();

    // If login was attempted and we can access a non-login page now, treat as auth success.
    if (attemptedAuth && !looksLikeLoginPage(html)) {
      authSuccess = true;
    }

    // If we got redirected to /component/users login or the HTML looks like a login page, signal auth issue.
    if (looksLikeLoginPage(html)) {
      return new Response(
        JSON.stringify({
          success: false,
          items: [],
          todayBG: null,
          lastBG: null,
          auth: { attempted: attemptedAuth, success: false },
          error: attemptedAuth
            ? 'Não foi possível autenticar (verifique usuário/senha).'
            : 'A página exige login. Credenciais não configuradas.'
        } as BGResponse),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const items = extractBGItems(html, url);
    
    console.log(`Encontrados ${items.length} itens de BG`);

    const resolvedTarget = (() => {
      if (typeof targetDate === 'string' && targetDate.trim()) {
        const parsed = parseDate(targetDate.trim());
        if (parsed) {
          parsed.setHours(0, 0, 0, 0);
          return parsed;
        }
      }
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      return d;
    })();

    const todayBG = findBGForDate(items, resolvedTarget, includeAdit);
    const lastBG = findLastBG(items, includeAdit);

    const result: BGResponse = {
      success: true,
      items,
      todayBG,
      lastBG,
      auth: { attempted: attemptedAuth, success: authSuccess }
    };

    return new Response(
      JSON.stringify(result),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Erro ao processar requisição:', error);
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';
    
    // Detect timeout/connection errors and return a friendlier response
    const isTimeout = errorMessage.includes('aborted') || errorMessage.includes('AbortError');
    const isCertError = errorMessage.includes('certificate') || errorMessage.includes('ssl') || errorMessage.includes('tls');
    const isConnectionError = isTimeout || isCertError || errorMessage.includes('ECONNREFUSED') || errorMessage.includes('ENOTFOUND');
    
    if (isConnectionError) {
      return new Response(
        JSON.stringify({ 
          success: false, 
          siteOffline: true,
          error: 'Site da PMPA temporariamente indisponível. Tente novamente mais tarde.' 
        } as BGResponse & { siteOffline: boolean }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    
    return new Response(
      JSON.stringify({ success: false, error: errorMessage } as BGResponse),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
